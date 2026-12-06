// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stream sockets behind `Andromeda.connect`/`listen`/`connectTls`/`startTls` and `andromeda:sockets`.
//!
//! TCP, Unix and TLS connections share one resource type, held as separate read and write
//! halves so a pending read never blocks a write. Errors reject with `"<Kind>: <message>"`.

use std::{
    future::Future,
    io::{self, BufReader},
    net::{SocketAddr, ToSocketAddrs},
    sync::Arc,
};

use andromeda_core::{
    Extension, ExtensionOp, HostData, MacroTask, ModuleLoader, ModuleResult, OpsStorage, Rid,
    RuntimeError, SyncResourceTable,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, ExceptionType, JsResult, PromiseCapability, Value,
        uint8_array_copy_to_vec,
    },
    engine::{Bindable, GcScope, Global, NoGcScope},
};
use rustls_pki_types::ServerName;
use serde::Deserialize;
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream, unix};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, ReadHalf, WriteHalf},
    net::{TcpListener, TcpStream, tcp},
    sync::{Mutex, watch},
};
use tokio_rustls::{TlsConnector, client::TlsStream};

use super::io_error::{error_kind_name, io_error_message};
use crate::RuntimeMacroTask;

enum Reader {
    Tcp(tcp::OwnedReadHalf),
    #[cfg(unix)]
    Unix(unix::OwnedReadHalf),
    Tls(ReadHalf<TlsStream<TcpStream>>),
}

enum Writer {
    Tcp(tcp::OwnedWriteHalf),
    #[cfg(unix)]
    Unix(unix::OwnedWriteHalf),
    Tls(WriteHalf<TlsStream<TcpStream>>),
}

impl Reader {
    async fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Reader::Tcp(r) => r.read(buf).await,
            #[cfg(unix)]
            Reader::Unix(r) => r.read(buf).await,
            Reader::Tls(r) => r.read(buf).await,
        }
    }
}

impl Writer {
    async fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        match self {
            Writer::Tcp(w) => w.write_all(data).await,
            #[cfg(unix)]
            Writer::Unix(w) => w.write_all(data).await,
            Writer::Tls(w) => {
                // TLS buffers records; without a flush the data sits there.
                w.write_all(data).await?;
                w.flush().await
            }
        }
    }

    async fn shutdown(&mut self) -> io::Result<()> {
        match self {
            Writer::Tcp(w) => w.shutdown().await,
            #[cfg(unix)]
            Writer::Unix(w) => w.shutdown().await,
            Writer::Tls(w) => w.shutdown().await,
        }
    }
}

#[derive(Clone)]
struct SocketResource {
    reader: Arc<Mutex<Option<Reader>>>,
    writer: Arc<Mutex<Option<Writer>>>,
    /// Set when the socket is closed or handed to TLS. A waiting read then ends as EOF.
    detached: Arc<watch::Sender<bool>>,
}

impl SocketResource {
    fn new(reader: Reader, writer: Writer) -> Self {
        Self {
            reader: Arc::new(Mutex::new(Some(reader))),
            writer: Arc::new(Mutex::new(Some(writer))),
            detached: Arc::new(watch::channel(false).0),
        }
    }
}

enum ListenerKind {
    Tcp(TcpListener),
    #[cfg(unix)]
    Unix(UnixListener),
}

#[derive(Clone)]
struct ListenerResource {
    listener: Arc<Mutex<ListenerKind>>,
    /// Set by close, so a pending accept ends instead of waiting forever.
    closed: Arc<watch::Sender<bool>>,
    /// A Unix listener's socket file, removed on close.
    path: Option<String>,
}

#[derive(Clone, Default)]
struct SocketsResources {
    sockets: SyncResourceTable<SocketResource>,
    listeners: SyncResourceTable<ListenerResource>,
}

/// What an async op resolves its promise with.
enum Outcome {
    Text(String),
    Bytes(Vec<u8>),
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TlsOptions {
    /// Name to verify the certificate against and send as SNI.
    server_name: Option<String>,
    #[serde(default)]
    alpn: Vec<String>,
    /// Extra trusted roots, PEM, on top of the bundled Mozilla roots.
    #[serde(default)]
    ca_certs: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectOptions {
    transport: String,
    hostname: Option<String>,
    port: Option<u16>,
    #[cfg_attr(not(unix), allow(dead_code))]
    path: Option<String>,
    #[serde(default)]
    tls: bool,
    #[serde(flatten)]
    tls_options: TlsOptions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListenOptions {
    transport: String,
    hostname: Option<String>,
    port: Option<u16>,
    #[cfg_attr(not(unix), allow(dead_code))]
    path: Option<String>,
    #[serde(default)]
    reuse_port: bool,
}

fn json_string(value: &str) -> String {
    serde_json::Value::String(value.to_string()).to_string()
}

fn socket_json(rid: Rid, local: &str, remote: &str, alpn: Option<&str>) -> String {
    format!(
        "{{\"rid\":{},\"localAddr\":{},\"remoteAddr\":{},\"alpn\":{}}}",
        rid.index(),
        json_string(local),
        json_string(remote),
        alpn.map_or("null".to_string(), json_string),
    )
}

fn addr_string(addr: io::Result<SocketAddr>) -> String {
    addr.map(|a| a.to_string()).unwrap_or_default()
}

#[cfg(unix)]
fn unix_addr_string(addr: io::Result<tokio::net::unix::SocketAddr>) -> String {
    addr.ok()
        .and_then(|a| a.as_pathname().map(|p| p.to_string_lossy().to_string()))
        .unwrap_or_default()
}

fn tls_connector(options: &TlsOptions) -> Result<TlsConnector, String> {
    let mut roots =
        rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    for pem in &options.ca_certs {
        for cert in rustls_pemfile::certs(&mut BufReader::new(pem.as_bytes())) {
            let cert = cert.map_err(|e| format!("InvalidData: invalid CA certificate: {e}"))?;
            roots
                .add(cert)
                .map_err(|e| format!("InvalidData: invalid CA certificate: {e}"))?;
        }
    }
    let mut config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    config.alpn_protocols = options.alpn.iter().map(|p| p.as_bytes().to_vec()).collect();
    Ok(TlsConnector::from(Arc::new(config)))
}

/// Run the TLS handshake over `tcp` and store the result as a socket.
async fn tls_handshake(
    sockets: &SyncResourceTable<SocketResource>,
    tcp: TcpStream,
    hostname: &str,
    options: &TlsOptions,
) -> Result<String, String> {
    let name = options
        .server_name
        .as_deref()
        .unwrap_or(hostname)
        .to_string();
    let server_name = ServerName::try_from(name.clone())
        .map_err(|_| format!("TypeError: invalid TLS server name '{name}'"))?;
    let local = addr_string(tcp.local_addr());
    let remote = addr_string(tcp.peer_addr());
    let stream = tls_connector(options)?
        .connect(server_name, tcp)
        .await
        .map_err(|e| format!("{}: TLS handshake failed: {e}", error_kind_name(&e)))?;
    let alpn = stream
        .get_ref()
        .1
        .alpn_protocol()
        .map(|p| String::from_utf8_lossy(p).to_string());
    let (reader, writer) = tokio::io::split(stream);
    let rid = sockets.push(SocketResource::new(
        Reader::Tls(reader),
        Writer::Tls(writer),
    ));
    Ok(socket_json(rid, &local, &remote, alpn.as_deref()))
}

#[derive(Default)]
pub struct SocketsExt;

impl ModuleLoader for SocketsExt {
    fn load_module(&self, specifier: &str) -> ModuleResult<String> {
        self.resolve_specifier(specifier, None)?;
        Ok(include_str!("../../../../namespace/sockets.ts").to_owned())
    }

    fn resolve_specifier(&self, specifier: &str, _base: Option<&str>) -> ModuleResult<String> {
        if self.module_exists(specifier) {
            Ok(specifier.to_owned())
        } else {
            Err(RuntimeError::module_not_found(specifier).boxed())
        }
    }

    fn module_exists(&self, specifier: &str) -> bool {
        specifier == "andromeda:sockets"
    }

    fn supported_extensions(&self) -> Vec<&'static str> {
        Vec::new()
    }
}

impl SocketsExt {
    pub fn new_extension() -> Extension {
        Extension {
            name: "sockets",
            ops: vec![
                ExtensionOp::new("socket_connect", Self::connect, 1, false),
                ExtensionOp::new("socket_listen", Self::listen, 1, false),
                ExtensionOp::new("socket_accept", Self::accept, 1, false),
                ExtensionOp::new("socket_read", Self::read, 2, false),
                ExtensionOp::new("socket_write", Self::write, 2, false),
                ExtensionOp::new("socket_close_write", Self::close_write, 1, false),
                ExtensionOp::new("socket_close", Self::close, 1, false),
                ExtensionOp::new("socket_start_tls", Self::start_tls, 3, false),
                ExtensionOp::new("socket_set_nodelay", Self::set_nodelay, 2, false),
                ExtensionOp::new("socket_listener_close", Self::listener_close, 1, false),
            ],
            storage: Some(Box::new(|storage: &mut OpsStorage| {
                storage.insert(SocketsResources::default());
            })),
            files: vec![],
        }
    }

    fn resources(agent: &Agent) -> SocketsResources {
        let host_data: &HostData<RuntimeMacroTask> = agent.get_host_data().downcast_ref().unwrap();
        host_data
            .storage
            .borrow()
            .get::<SocketsResources>()
            .expect("sockets extension storage")
            .clone()
    }

    fn string_arg(
        agent: &mut Agent,
        args: &ArgumentsList,
        index: usize,
        gc: GcScope,
    ) -> JsResult<'static, String> {
        let value = args.get(index);
        let text = value.to_string(agent, gc).unbind()?;
        Ok(text.as_str(agent).unwrap_or("").to_string())
    }

    fn rid_arg(
        agent: &mut Agent,
        args: &ArgumentsList,
        index: usize,
        gc: GcScope,
    ) -> JsResult<'static, Rid> {
        let text = Self::string_arg(agent, args, index, gc)?;
        Ok(Rid::from_index(text.parse::<u32>().unwrap_or(u32::MAX)))
    }

    fn type_error<'gc>(
        agent: &mut Agent,
        message: String,
        gc: NoGcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        Err(agent.throw_exception(ExceptionType::TypeError, message, gc))
    }

    /// Return a promise settled from the event loop with `future`'s result.
    fn spawn_promise(
        agent: &mut Agent,
        gc: NoGcScope,
        future: impl Future<Output = Result<Outcome, String>> + Send + 'static,
    ) -> Value<'static> {
        let capability = PromiseCapability::new(agent, gc);
        let root = Global::new(agent, Value::from(capability.promise()).unbind());
        let host_data: &HostData<RuntimeMacroTask> = agent.get_host_data().downcast_ref().unwrap();
        let tx = host_data.macro_task_tx();
        host_data.spawn_macro_task(async move {
            let task = match future.await {
                Ok(Outcome::Text(text)) => RuntimeMacroTask::ResolvePromiseWithString(root, text),
                Ok(Outcome::Bytes(bytes)) => {
                    RuntimeMacroTask::ResolvePromiseWithUint8Array(root, bytes)
                }
                Err(message) => RuntimeMacroTask::RejectPromise(root, message),
            };
            let _ = tx.send(MacroTask::User(task));
        });
        Value::Promise(capability.promise()).unbind()
    }

    fn connect<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let json = Self::string_arg(agent, &args, 0, gc.reborrow())?;
        let options: ConnectOptions = match serde_json::from_str(&json) {
            Ok(options) => options,
            Err(e) => {
                return Self::type_error(
                    agent,
                    format!("Invalid connect options: {e}"),
                    gc.into_nogc(),
                );
            }
        };
        let sockets = Self::resources(agent).sockets;
        let future = async move {
            match options.transport.as_str() {
                "tcp" => {
                    let hostname = options.hostname.unwrap_or_else(|| "127.0.0.1".to_string());
                    let port = options.port.ok_or("TypeError: port is required")?;
                    let tcp = TcpStream::connect((hostname.as_str(), port))
                        .await
                        .map_err(|e| {
                            io_error_message(&e, &format!("connect '{hostname}:{port}'"))
                        })?;
                    if options.tls {
                        return tls_handshake(&sockets, tcp, &hostname, &options.tls_options)
                            .await
                            .map(Outcome::Text);
                    }
                    let local = addr_string(tcp.local_addr());
                    let remote = addr_string(tcp.peer_addr());
                    let (reader, writer) = tcp.into_split();
                    let rid = sockets.push(SocketResource::new(
                        Reader::Tcp(reader),
                        Writer::Tcp(writer),
                    ));
                    Ok(Outcome::Text(socket_json(rid, &local, &remote, None)))
                }
                #[cfg(unix)]
                "unix" => {
                    let path = options.path.ok_or("TypeError: path is required")?;
                    let stream = UnixStream::connect(&path)
                        .await
                        .map_err(|e| io_error_message(&e, &format!("connect '{path}'")))?;
                    let local = unix_addr_string(stream.local_addr());
                    let (reader, writer) = stream.into_split();
                    let rid = sockets.push(SocketResource::new(
                        Reader::Unix(reader),
                        Writer::Unix(writer),
                    ));
                    Ok(Outcome::Text(socket_json(rid, &local, &path, None)))
                }
                other => Err(format!("NotSupported: transport '{other}' isn't supported")),
            }
        };
        Ok(Self::spawn_promise(agent, gc.nogc(), future))
    }

    fn listen<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let json = Self::string_arg(agent, &args, 0, gc.reborrow())?;
        let options: ListenOptions = match serde_json::from_str(&json) {
            Ok(options) => options,
            Err(e) => {
                return Self::type_error(
                    agent,
                    format!("Invalid listen options: {e}"),
                    gc.into_nogc(),
                );
            }
        };
        // Returned as a string either way, the JS side throws the error kind
        let result: Result<(ListenerKind, String), String> = match options.transport.as_str() {
            "tcp" => {
                let hostname = options.hostname.unwrap_or_else(|| "0.0.0.0".to_string());
                let port = options.port.unwrap_or(0);
                bind_tcp(&hostname, port, options.reuse_port)
                    .map_err(|e| io_error_message(&e, &format!("listen '{hostname}:{port}'")))
                    .map(|listener| {
                        let addr = addr_string(listener.local_addr());
                        (ListenerKind::Tcp(listener), addr)
                    })
            }
            #[cfg(unix)]
            "unix" => match options.path {
                Some(path) => UnixListener::bind(&path)
                    .map(|listener| (ListenerKind::Unix(listener), path.clone()))
                    .map_err(|e| io_error_message(&e, &format!("listen '{path}'"))),
                None => Err("TypeError: path is required".to_string()),
            },
            other => Err(format!("NotSupported: transport '{other}' isn't supported")),
        };
        let text = match result {
            Ok((listener, addr)) => {
                #[cfg(unix)]
                let path = matches!(listener, ListenerKind::Unix(_)).then(|| addr.clone());
                #[cfg(not(unix))]
                let path = None;
                let rid = Self::resources(agent).listeners.push(ListenerResource {
                    listener: Arc::new(Mutex::new(listener)),
                    closed: Arc::new(watch::channel(false).0),
                    path,
                });
                format!(
                    "{{\"rid\":{},\"addr\":{}}}",
                    rid.index(),
                    json_string(&addr)
                )
            }
            Err(message) => format!("{{\"error\":{}}}", json_string(&message)),
        };
        Ok(Value::from_string(agent, text, gc.nogc()).unbind())
    }

    fn accept<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        let resources = Self::resources(agent);
        let listener = resources.listeners.get(rid);
        let sockets = resources.sockets;
        let future = async move {
            let listener = listener.ok_or("BadResource: listener is closed")?;
            let mut closed = listener.closed.subscribe();
            if *closed.borrow() {
                return Err("BadResource: listener is closed".to_string());
            }
            let guard = listener.listener.lock().await;
            let accept = async {
                match &*guard {
                    ListenerKind::Tcp(l) => {
                        let (stream, remote) = l.accept().await?;
                        let local = addr_string(stream.local_addr());
                        let (reader, writer) = stream.into_split();
                        let rid = sockets.push(SocketResource::new(
                            Reader::Tcp(reader),
                            Writer::Tcp(writer),
                        ));
                        Ok::<_, io::Error>(socket_json(rid, &local, &remote.to_string(), None))
                    }
                    #[cfg(unix)]
                    ListenerKind::Unix(l) => {
                        let (stream, _) = l.accept().await?;
                        let local = unix_addr_string(stream.local_addr());
                        let (reader, writer) = stream.into_split();
                        let rid = sockets.push(SocketResource::new(
                            Reader::Unix(reader),
                            Writer::Unix(writer),
                        ));
                        Ok(socket_json(rid, &local, "", None))
                    }
                }
            };
            let accept = std::pin::pin!(accept);
            let close = std::pin::pin!(closed.wait_for(|closed| *closed));
            match futures::future::select(accept, close).await {
                futures::future::Either::Left((result, _)) => result
                    .map(Outcome::Text)
                    .map_err(|e| io_error_message(&e, "accept")),
                futures::future::Either::Right(_) => {
                    Err("BadResource: listener is closed".to_string())
                }
            }
        };
        Ok(Self::spawn_promise(agent, gc.nogc(), future))
    }

    fn read<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        let size = Self::string_arg(agent, &args, 1, gc.reborrow())?
            .parse::<usize>()
            .unwrap_or(65536)
            .clamp(1, 1 << 20);
        let socket = Self::resources(agent).sockets.get(rid);
        let future = async move {
            let socket = socket.ok_or("BadResource: socket is closed")?;
            let mut detached = socket.detached.subscribe();
            if *detached.borrow() {
                return Ok(Outcome::Bytes(Vec::new()));
            }
            let mut guard = socket.reader.lock().await;
            let Some(reader) = guard.as_mut() else {
                return Ok(Outcome::Bytes(Vec::new()));
            };
            let mut buffer = vec![0u8; size];
            // Read futures are cancel-safe, so detaching first consumes no data
            let outcome = {
                let read = std::pin::pin!(reader.read(&mut buffer));
                let detach = std::pin::pin!(detached.wait_for(|detached| *detached));
                match futures::future::select(read, detach).await {
                    futures::future::Either::Left((result, _)) => Some(result),
                    futures::future::Either::Right(_) => None,
                }
            };
            match outcome {
                Some(Ok(n)) => {
                    buffer.truncate(n);
                    Ok(Outcome::Bytes(buffer))
                }
                Some(Err(e)) => Err(io_error_message(&e, "read")),
                None => Ok(Outcome::Bytes(Vec::new())),
            }
        };
        Ok(Self::spawn_promise(agent, gc.nogc(), future))
    }

    fn write<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        let data = match args.get(1) {
            Value::Uint8Array(array) => uint8_array_copy_to_vec(agent, array),
            _ => {
                return Self::type_error(
                    agent,
                    "socket_write expects a Uint8Array".to_string(),
                    gc.into_nogc(),
                );
            }
        };
        let socket = Self::resources(agent).sockets.get(rid);
        let future = async move {
            let socket = socket.ok_or("BadResource: socket is closed")?;
            let mut guard = socket.writer.lock().await;
            let writer = guard.as_mut().ok_or("BadResource: socket is closed")?;
            writer
                .write_all(&data)
                .await
                .map_err(|e| io_error_message(&e, "write"))?;
            Ok(Outcome::Text(data.len().to_string()))
        };
        Ok(Self::spawn_promise(agent, gc.nogc(), future))
    }

    fn close_write<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        let socket = Self::resources(agent).sockets.get(rid);
        let future = async move {
            let socket = socket.ok_or("BadResource: socket is closed")?;
            let mut guard = socket.writer.lock().await;
            let writer = guard.as_mut().ok_or("BadResource: socket is closed")?;
            writer
                .shutdown()
                .await
                .map_err(|e| io_error_message(&e, "closeWrite"))?;
            Ok(Outcome::Text(String::new()))
        };
        Ok(Self::spawn_promise(agent, gc.nogc(), future))
    }

    fn close<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        if let Some(socket) = Self::resources(agent).sockets.remove(rid) {
            socket.detached.send_replace(true);
            // Dropping both halves closes the connection. Use a plain tokio task so
            // closing doesn't keep the process alive.
            tokio::spawn(async move {
                socket.writer.lock().await.take();
                socket.reader.lock().await.take();
            });
        }
        Ok(Value::Undefined)
    }

    fn start_tls<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        let hostname = Self::string_arg(agent, &args, 1, gc.reborrow())?;
        let json = Self::string_arg(agent, &args, 2, gc.reborrow())?;
        let options: TlsOptions = serde_json::from_str(&json).unwrap_or_default();
        let resources = Self::resources(agent);
        // Remove it from the table first, then wake any read still waiting on it
        let socket = resources.sockets.remove(rid);
        if let Some(socket) = &socket {
            socket.detached.send_replace(true);
        }
        let sockets = resources.sockets;
        let future = async move {
            let socket = socket.ok_or("BadResource: socket is closed")?;
            let reader = socket.reader.lock().await.take();
            let writer = socket.writer.lock().await.take();
            let tcp = match (reader, writer) {
                (Some(Reader::Tcp(reader)), Some(Writer::Tcp(writer))) => reader
                    .reunite(writer)
                    .map_err(|_| "BadResource: socket halves don't match".to_string())?,
                (Some(Reader::Tls(_)), _) => {
                    return Err("InvalidData: the connection is already TLS".to_string());
                }
                _ => return Err("NotSupported: startTls needs an open TCP connection".to_string()),
            };
            tls_handshake(&sockets, tcp, &hostname, &options)
                .await
                .map(Outcome::Text)
        };
        Ok(Self::spawn_promise(agent, gc.nogc(), future))
    }

    fn set_nodelay<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        let nodelay = matches!(args.get(1), Value::Boolean(true));
        let socket = Self::resources(agent).sockets.get(rid);
        // Plain TCP only, TLS split halves don't expose the socket.
        // try_lock: a write in flight makes this report false instead of blocking.
        let applied = socket.is_some_and(|socket| match socket.writer.try_lock() {
            Ok(guard) => match guard.as_ref() {
                Some(Writer::Tcp(w)) => w.as_ref().set_nodelay(nodelay).is_ok(),
                _ => false,
            },
            Err(_) => false,
        });
        Ok(Value::from(applied))
    }

    fn listener_close<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rid = Self::rid_arg(agent, &args, 0, gc.reborrow())?;
        if let Some(listener) = Self::resources(agent).listeners.remove(rid) {
            listener.closed.send_replace(true);
            if let Some(path) = &listener.path {
                let _ = std::fs::remove_file(path);
            }
        }
        Ok(Value::Undefined)
    }
}

/// Bind a TCP listener, with SO_REUSEPORT when asked. Uses std + socket2 so it works synchronously.
fn bind_tcp(hostname: &str, port: u16, reuse_port: bool) -> io::Result<TcpListener> {
    let addr = (hostname, port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::AddrNotAvailable, "no address for host"))?;
    let domain = if addr.is_ipv4() {
        socket2::Domain::IPV4
    } else {
        socket2::Domain::IPV6
    };
    let socket = socket2::Socket::new(domain, socket2::Type::STREAM, Some(socket2::Protocol::TCP))?;
    socket.set_reuse_address(true)?;
    #[cfg(unix)]
    if reuse_port {
        socket.set_reuse_port(true)?;
    }
    #[cfg(not(unix))]
    let _ = reuse_port;
    socket.set_nonblocking(true)?;
    socket.bind(&addr.into())?;
    socket.listen(1024)?;
    TcpListener::from_std(socket.into())
}
