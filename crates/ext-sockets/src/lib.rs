// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native TCP, Unix, and TLS sockets extension for `andromeda:sockets`.

use std::{
    future::Future,
    io::{self, BufReader},
    net::{SocketAddr, ToSocketAddrs},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_ext_io::{
    error_kind_name, get_or_init_io_errors, io_error_js, io_error_message, io_error_value,
};
use andromeda_native::{
    JsError, NativeClass, create_closure, define_symbol_method, define_value_property,
    native_class, native_fn, native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Behaviour, BuiltinFunctionArgs, EmbedderObject, ExceptionType,
        Function, InternalMethods, JsResult, Number, Object, OrdinaryObject, Promise,
        PromiseCapability, PropertyKey, TypedArray, Value, call_function, create_builtin_function,
        uint8_array_copy_to_vec, uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Global, Scopable},
    heap::WellKnownSymbols,
};
use rustls_pki_types::ServerName;
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream, unix};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, ReadHalf, WriteHalf},
    net::{TcpListener, TcpStream, tcp},
    sync::{Mutex, watch},
};
use tokio_rustls::{TlsConnector, client::TlsStream};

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
    closed: Arc<watch::Sender<bool>>,
    path: Option<String>,
}

#[derive(Clone)]
enum AddrData {
    Tcp {
        hostname: String,
        port: u16,
    },
    #[cfg(unix)]
    Unix {
        path: String,
    },
}

impl AddrData {
    fn from_socket_addr(addr: io::Result<SocketAddr>) -> Self {
        match addr {
            Ok(a) => Self::Tcp {
                hostname: a.ip().to_string(),
                port: a.port(),
            },
            Err(_) => Self::Tcp {
                hostname: String::new(),
                port: 0,
            },
        }
    }

    fn format_addr(&self) -> String {
        match self {
            AddrData::Tcp { hostname, port } => {
                if hostname.contains(':') {
                    format!("[{hostname}]:{port}")
                } else {
                    format!("{hostname}:{port}")
                }
            }
            #[cfg(unix)]
            AddrData::Unix { path } => path.clone(),
        }
    }

    fn to_js(&self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
        let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
        let scoped = obj.scope(agent, gc.nogc());
        match self {
            AddrData::Tcp { hostname, port } => {
                let t = Value::from_static_str(agent, "tcp", gc.nogc()).unbind();
                set_prop(agent, scoped.get(agent), "transport", t, gc);
                let h = Value::from_string(agent, hostname.clone(), gc.nogc()).unbind();
                set_prop(agent, scoped.get(agent), "hostname", h, gc);
                let p = Value::from(Number::from_i64(agent, *port as i64, gc.nogc())).unbind();
                set_prop(agent, scoped.get(agent), "port", p, gc);
            }
            #[cfg(unix)]
            AddrData::Unix { path } => {
                let t = Value::from_static_str(agent, "unix", gc.nogc()).unbind();
                set_prop(agent, scoped.get(agent), "transport", t, gc);
                let p = Value::from_string(agent, path.clone(), gc.nogc()).unbind();
                set_prop(agent, scoped.get(agent), "path", p, gc);
            }
        }
        Value::from(scoped.get(agent)).unbind()
    }
}

#[derive(Clone, Default)]
struct TlsOptions {
    server_name: Option<String>,
    alpn: Vec<String>,
    ca_certs: Vec<String>,
}

struct SocketErrorSlot {
    prototype: Global<Object<'static>>,
}

fn set_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) {
    let _ = define_value_property(agent, obj, name, val, true, gc);
}

fn read_prop_val(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    obj.internal_get(agent, key, Value::from(obj), gc.reborrow())
        .unbind()
        .unwrap_or(Value::Undefined)
}

fn read_opt_string(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Option<String> {
    let val = read_prop_val(agent, obj, name, gc);
    if val.is_undefined() || val.is_null() {
        return None;
    }
    val.to_string(agent, gc.reborrow())
        .unbind()
        .ok()
        .and_then(|s| s.as_str(agent).map(|s| s.to_string()))
}

fn read_string_array(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Vec<String> {
    let val = read_prop_val(agent, obj, name, gc);
    let Ok(arr_obj) = Object::try_from(val) else {
        return Vec::new();
    };
    let scoped = arr_obj.scope(agent, gc.nogc());
    let len_val = read_prop_val(agent, scoped.get(agent), "length", gc);
    let len = len_val
        .to_number(agent, gc.reborrow())
        .unbind()
        .ok()
        .map(|n| n.into_f64(agent).max(0.0) as usize)
        .unwrap_or(0);
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let key = PropertyKey::from(i as u32);
        if let Ok(elem) = scoped
            .get(agent)
            .internal_get(agent, key, Value::from(scoped.get(agent)), gc.reborrow())
            .unbind()
            && let Ok(s) = elem.to_string(agent, gc.reborrow()).unbind()
            && let Some(text) = s.as_str(agent)
        {
            out.push(text.to_string());
        }
    }
    out
}

fn parse_tls_options(
    agent: &mut Agent,
    obj: Object<'static>,
    gc: &mut GcScope<'_, '_>,
) -> TlsOptions {
    let scoped = obj.scope(agent, gc.nogc());
    let server_name = read_opt_string(agent, scoped.get(agent), "serverName", gc);
    let alpn = read_string_array(agent, scoped.get(agent), "alpnProtocols", gc);
    let ca_certs = read_string_array(agent, scoped.get(agent), "caCerts", gc);
    TlsOptions {
        server_name,
        alpn,
        ca_certs,
    }
}

fn check_port(
    agent: &mut Agent,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<u16, JsError> {
    if !val.is_number() {
        return Err(JsError::type_error("Invalid port"));
    }
    let n = val
        .to_number(agent, gc.reborrow())
        .unbind()
        .map_err(|_| JsError::type_error("Invalid port"))?
        .into_f64(agent);
    if !n.is_finite() || n.fract() != 0.0 || !(0.0..=65535.0).contains(&n) {
        return Err(JsError::type_error(format!("Invalid port: {n}")));
    }
    Ok(n as u16)
}

fn extract_bytes_from_chunk(
    agent: &mut Agent,
    value: Value<'static>,
    allow_string: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<u8>, JsError> {
    if let Value::Uint8Array(arr) = value {
        return Ok(uint8_array_copy_to_vec(agent, arr));
    }
    if let Ok(ta) = TypedArray::try_from(value) {
        let ab = ta.get_viewed_array_buffer(agent);
        let offset = ta.byte_offset(agent);
        let slice = ab.as_slice(agent);
        return Ok(slice[offset.min(slice.len())..].to_vec());
    }
    if let Value::ArrayBuffer(ab) = value {
        return Ok(ab.as_slice(agent).to_vec());
    }
    if allow_string && value.is_string() {
        let s = value
            .to_string(agent, gc.reborrow())
            .unbind()
            .map_err(|_| JsError::type_error("Invalid string chunk"))?;
        return Ok(s.as_str(agent).unwrap_or("").as_bytes().to_vec());
    }
    Err(JsError::type_error("Expected a BufferSource or Uint8Array"))
}

fn spawn_async_promise<T, F, C>(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    future: F,
    convert: C,
) -> Value<'static>
where
    T: Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
    C: FnOnce(&mut Agent, T, &mut GcScope<'_, '_>) -> Result<Value<'static>, String>
        + Send
        + 'static,
{
    let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = cap.promise();
    let promise_root = Global::new(agent, Value::from(promise));
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let proxy = host_data.event_loop_proxy();
    host_data.spawn_macro_task(async move {
        let result = future.await;
        let _ = proxy.post(move |ctx| {
            ctx.agent.run_in_realm(ctx.realm_root, |agent, mut gc| {
                let promise_val = promise_root.take(agent);
                let Ok(promise) = Promise::try_from(promise_val) else {
                    return;
                };
                let cap = PromiseCapability::from_promise(promise, false);
                match result {
                    Ok(val) => match convert(agent, val, &mut gc) {
                        Ok(js_val) => cap.resolve(agent, js_val, gc),
                        Err(msg) => {
                            let err = io_error_value(agent, &msg, &mut gc);
                            cap.reject(agent, err, gc.nogc());
                        }
                    },
                    Err(msg) => {
                        let err = io_error_value(agent, &msg, &mut gc);
                        cap.reject(agent, err, gc.nogc());
                    }
                }
            });
        });
    });
    Value::Promise(promise)
}

fn get_type_error_prototype(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> Option<Object<'static>> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    let te_val = read_prop_val(agent, global, "TypeError", gc);
    let te_obj = Object::try_from(te_val).ok()?;
    let proto_val = read_prop_val(agent, te_obj, "prototype", gc);
    Object::try_from(proto_val).ok()
}

fn socket_error_ctor<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    new_target: Option<Object>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if new_target.is_none() {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "SocketError constructor requires 'new'",
            gc.into_nogc(),
        ));
    }
    let msg_arg = args.get(0).unbind();
    let msg = if msg_arg.is_undefined() {
        String::new()
    } else {
        let s = msg_arg.to_string(agent, gc.reborrow()).unbind()?;
        s.as_str(agent).unwrap_or("").to_string()
    };
    let err = make_socket_error_value(agent, &msg, &mut gc);
    Ok(err.bind(gc.into_nogc()))
}

fn make_socket_error_value(
    agent: &mut Agent,
    message: &str,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let proto = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        storage
            .get::<SocketErrorSlot>()
            .map(|s| s.prototype.get(agent, gc.nogc()).unbind())
    };
    let obj = Object::from(
        OrdinaryObject::create_object(agent, proto, &[])
            .expect("allocate SocketError")
            .unbind(),
    );
    let scoped = obj.scope(agent, gc.nogc());
    let name_val = Value::from_static_str(agent, "SocketError", gc.nogc()).unbind();
    let _ = define_value_property(agent, scoped.get(agent), "name", name_val, false, gc);
    let full = if message.starts_with("SocketError: ") {
        message.to_string()
    } else {
        format!("SocketError: {message}")
    };
    let msg_val = Value::from_string(agent, full, gc.nogc()).unbind();
    let _ = define_value_property(agent, scoped.get(agent), "message", msg_val, false, gc);
    Value::from(scoped.get(agent)).unbind()
}

fn socket_error_js(agent: &mut Agent, message: &str, gc: &mut GcScope<'_, '_>) -> JsError {
    JsError::value(make_socket_error_value(agent, message, gc))
}

fn build_socket_error_class(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Value<'static>> {
    let te_proto = get_type_error_prototype(agent, gc);
    let ctor_fn = create_builtin_function(
        agent,
        Behaviour::Constructor(socket_error_ctor),
        BuiltinFunctionArgs::new(1, "SocketError"),
        gc.nogc(),
    )
    .unbind();
    let ctor_obj = Object::from(ctor_fn);
    let ctor_scoped = ctor_obj.scope(agent, gc.nogc());

    let proto_obj = Object::from(
        OrdinaryObject::create_object(agent, te_proto, &[])
            .expect("allocate SocketError prototype")
            .unbind(),
    );
    let proto_scoped = proto_obj.scope(agent, gc.nogc());
    let name_val = Value::from_static_str(agent, "SocketError", gc.nogc()).unbind();
    define_value_property(agent, proto_scoped.get(agent), "name", name_val, false, gc)?;
    define_value_property(
        agent,
        proto_scoped.get(agent),
        "constructor",
        Value::from(ctor_scoped.get(agent)),
        false,
        gc,
    )?;
    define_value_property(
        agent,
        ctor_scoped.get(agent),
        "prototype",
        Value::from(proto_scoped.get(agent)),
        false,
        gc,
    )?;

    let proto_global = Global::new(agent, proto_scoped.get(agent).unbind());
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    host_data.storage.borrow_mut().insert(SocketErrorSlot {
        prototype: proto_global,
    });
    Ok(Value::from(ctor_scoped.get(agent)).unbind())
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

struct ConnData {
    resource: SocketResource,
    local_addr: AddrData,
    remote_addr: AddrData,
    alpn: Option<String>,
    is_tls: bool,
}

async fn tls_handshake(
    tcp: TcpStream,
    hostname: &str,
    options: &TlsOptions,
) -> Result<ConnData, String> {
    let name = options
        .server_name
        .as_deref()
        .unwrap_or(hostname)
        .to_string();
    let server_name = ServerName::try_from(name.clone())
        .map_err(|_| format!("TypeError: invalid TLS server name '{name}'"))?;
    let local_addr = AddrData::from_socket_addr(tcp.local_addr());
    let remote_addr = AddrData::from_socket_addr(tcp.peer_addr());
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
    Ok(ConnData {
        resource: SocketResource::new(Reader::Tls(reader), Writer::Tls(writer)),
        local_addr,
        remote_addr,
        alpn,
        is_tls: true,
    })
}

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

#[cfg(unix)]
fn unix_addr_data(addr: io::Result<tokio::net::unix::SocketAddr>) -> AddrData {
    let path = addr
        .ok()
        .and_then(|a| a.as_pathname().map(|p| p.to_string_lossy().to_string()))
        .unwrap_or_default();
    AddrData::Unix { path }
}

pub use sockets_module::{Conn, Listener, Socket};

fn conn_readable_pull<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(conn) = env.data::<Conn>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let controller = args.get(0).unbind();
    let ctrl_root = Global::new(agent, controller);
    let socket = conn.resource.clone();
    let closed = conn.closed.clone();
    let promise = spawn_async_promise(
        agent,
        &mut gc,
        async move {
            if closed.load(Ordering::SeqCst) {
                return Ok(Vec::new());
            }
            read_from_socket(&socket, 65536).await
        },
        move |agent, bytes, gc| {
            let ctrl_val = ctrl_root.take(agent);
            if let Ok(ctrl_obj) = Object::try_from(ctrl_val) {
                let ctrl_scoped = ctrl_obj.scope(agent, gc.nogc());
                if bytes.is_empty() {
                    let close_val = read_prop_val(agent, ctrl_scoped.get(agent), "close", gc);
                    if let Ok(close_fn) = Function::try_from(close_val) {
                        let _ = call_function(
                            agent,
                            close_fn,
                            Value::from(ctrl_scoped.get(agent)),
                            None,
                            gc.reborrow(),
                        );
                    }
                } else {
                    let chunk = uint8_array_from_slice(agent, &bytes, gc.nogc())
                        .unbind()
                        .map_err(|_| "Error: failed to create Uint8Array".to_string())?;
                    let enq_val = read_prop_val(agent, ctrl_scoped.get(agent), "enqueue", gc);
                    if let Ok(enq_fn) = Function::try_from(enq_val) {
                        let mut call_args = [Value::from(chunk)];
                        let _ = call_function(
                            agent,
                            enq_fn,
                            Value::from(ctrl_scoped.get(agent)),
                            Some(ArgumentsList::from_mut_slice(&mut call_args)),
                            gc.reborrow(),
                        );
                    }
                }
            }
            Ok(Value::Undefined)
        },
    );
    Ok(promise.bind(gc.into_nogc()))
}

fn conn_stream_close<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if let Ok(env) = EmbedderObject::try_from(this)
        && let Some(conn) = env.data::<Conn>(agent)
    {
        conn.close_inner();
    }
    Ok(Value::Undefined.bind(gc.into_nogc()))
}

fn conn_writable_write<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(conn) = env.data::<Conn>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let chunk = args.get(0).unbind();
    let data = match extract_bytes_from_chunk(agent, chunk, false, &mut gc) {
        Ok(b) => b,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let socket = conn.resource.clone();
    let closed = conn.closed.clone();
    let promise = spawn_async_promise(
        agent,
        &mut gc,
        async move {
            if closed.load(Ordering::SeqCst) {
                return Err("BadResource: The connection is closed".to_string());
            }
            write_to_socket(&socket, &data).await?;
            Ok(())
        },
        |_, (), _| Ok(Value::Undefined),
    );
    Ok(promise.bind(gc.into_nogc()))
}

async fn read_from_socket(socket: &SocketResource, size: usize) -> Result<Vec<u8>, String> {
    let mut detached = socket.detached.subscribe();
    if *detached.borrow() {
        return Ok(Vec::new());
    }
    let mut guard = socket.reader.lock().await;
    let Some(reader) = guard.as_mut() else {
        return Ok(Vec::new());
    };
    let mut buffer = vec![0u8; size.clamp(1, 1 << 20)];
    let outcome = {
        let read = std::pin::pin!(reader.read(&mut buffer));
        let detach = std::pin::pin!(detached.wait_for(|d| *d));
        match futures::future::select(read, detach).await {
            futures::future::Either::Left((res, _)) => Some(res),
            futures::future::Either::Right(_) => None,
        }
    };
    match outcome {
        Some(Ok(n)) => {
            buffer.truncate(n);
            Ok(buffer)
        }
        Some(Err(e)) => Err(io_error_message(&e, "read")),
        None => Ok(Vec::new()),
    }
}

async fn write_to_socket(socket: &SocketResource, data: &[u8]) -> Result<usize, String> {
    let mut guard = socket.writer.lock().await;
    let writer = guard.as_mut().ok_or("BadResource: socket is closed")?;
    writer
        .write_all(data)
        .await
        .map_err(|e| io_error_message(&e, "write"))?;
    Ok(data.len())
}

fn listener_async_iterator<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(obj) = EmbedderObject::try_from(this) else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Invalid Listener receiver",
            gc.into_nogc(),
        ));
    };
    let Some(listener) = obj.data::<Listener>(agent).cloned() else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Invalid Listener receiver",
            gc.into_nogc(),
        ));
    };
    let iter = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let iter_scoped = iter.scope(agent, gc.nogc());
    let _ = define_symbol_method(
        agent,
        iter_scoped.get(agent),
        WellKnownSymbols::AsyncIterator,
        "[Symbol.asyncIterator]",
        async_iter_self,
        0,
        &mut gc,
    );
    if let Ok(next_fn) = create_closure(agent, "next", 0, listener_iter_next, listener, &mut gc) {
        let _ = define_value_property(
            agent,
            iter_scoped.get(agent),
            "next",
            next_fn,
            true,
            &mut gc,
        );
    }
    Ok(Value::from(iter_scoped.get(agent)).bind(gc.into_nogc()))
}

fn async_iter_self<'gc>(
    _agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    Ok(this.unbind().bind(gc.into_nogc()))
}

fn listener_iter_next<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(listener) = env.data::<Listener>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let res = listener.resource.clone();
    let closed_flag = listener.closed.clone();
    let promise = spawn_async_promise(
        agent,
        &mut gc,
        async move {
            if closed_flag.load(Ordering::SeqCst) {
                return Ok(None);
            }
            match accept_from_listener(&res).await {
                Ok(data) => Ok(Some(data)),
                Err(_) if closed_flag.load(Ordering::SeqCst) => Ok(None),
                Err(e) => Err(e),
            }
        },
        |agent, maybe_conn, gc| {
            let result_obj =
                Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let scoped = result_obj.scope(agent, gc.nogc());
            match maybe_conn {
                Some(data) => {
                    let conn_obj = Conn::from_data(data).into_embedder_object(agent, gc);
                    set_prop(agent, scoped.get(agent), "value", Value::from(conn_obj), gc);
                    set_prop(agent, scoped.get(agent), "done", Value::Boolean(false), gc);
                }
                None => {
                    set_prop(agent, scoped.get(agent), "value", Value::Undefined, gc);
                    set_prop(agent, scoped.get(agent), "done", Value::Boolean(true), gc);
                }
            }
            Ok(Value::from(scoped.get(agent)).unbind())
        },
    );
    Ok(promise.bind(gc.into_nogc()))
}

async fn accept_from_listener(listener: &ListenerResource) -> Result<ConnData, String> {
    let mut closed = listener.closed.subscribe();
    if *closed.borrow() {
        return Err("BadResource: listener is closed".to_string());
    }
    let guard = listener.listener.lock().await;
    let accept_fut = async {
        match &*guard {
            ListenerKind::Tcp(l) => {
                let (stream, remote) = l.accept().await?;
                let local_addr = AddrData::from_socket_addr(stream.local_addr());
                let remote_addr = AddrData::Tcp {
                    hostname: remote.ip().to_string(),
                    port: remote.port(),
                };
                let (reader, writer) = stream.into_split();
                Ok::<_, io::Error>(ConnData {
                    resource: SocketResource::new(Reader::Tcp(reader), Writer::Tcp(writer)),
                    local_addr,
                    remote_addr,
                    alpn: None,
                    is_tls: false,
                })
            }
            #[cfg(unix)]
            ListenerKind::Unix(l) => {
                let (stream, _) = l.accept().await?;
                let local_addr = unix_addr_data(stream.local_addr());
                let remote_addr = AddrData::Unix {
                    path: listener.path.clone().unwrap_or_default(),
                };
                let (reader, writer) = stream.into_split();
                Ok(ConnData {
                    resource: SocketResource::new(Reader::Unix(reader), Writer::Unix(writer)),
                    local_addr,
                    remote_addr,
                    alpn: None,
                    is_tls: false,
                })
            }
        }
    };
    let accept_fut = std::pin::pin!(accept_fut);
    let close_fut = std::pin::pin!(closed.wait_for(|c| *c));
    match futures::future::select(accept_fut, close_fut).await {
        futures::future::Either::Left((res, _)) => res.map_err(|e| io_error_message(&e, "accept")),
        futures::future::Either::Right(_) => Err("BadResource: listener is closed".to_string()),
    }
}

type OpenedInfo = (String, String, Option<String>);
type OpenedNotify = Arc<watch::Sender<Option<Result<OpenedInfo, String>>>>;
type ClosedNotify = Arc<watch::Sender<Option<Result<(), String>>>>;

#[derive(Clone)]
struct SocketSharedState {
    hostname: String,
    port: u16,
    secure_transport: String,
    allow_half_open: bool,
    sni: Option<String>,
    alpn: Vec<String>,
    conn: Arc<Mutex<Option<Conn>>>,
    settled: Arc<AtomicBool>,
    upgraded: Arc<AtomicBool>,
    opened_notify: OpenedNotify,
    closed_notify: ClosedNotify,
}

fn socket_readable_pull<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(state) = env.data::<SocketSharedState>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let controller = args.get(0).unbind();
    let ctrl_root = Global::new(agent, controller);
    let promise = spawn_async_promise(
        agent,
        &mut gc,
        async move {
            let mut rx = state.opened_notify.subscribe();
            let opened = rx
                .wait_for(|v| v.is_some())
                .await
                .ok()
                .and_then(|v| v.clone());
            if let Some(Err(e)) = opened {
                return Err(e);
            }
            let conn = state.conn.lock().await.clone();
            let Some(conn) = conn else {
                return Ok(Vec::new());
            };
            let bytes = read_from_socket(&conn.resource, 65536).await?;
            if bytes.is_empty()
                && !state.allow_half_open
                && !state.settled.swap(true, Ordering::SeqCst)
            {
                conn.close_inner();
                state.closed_notify.send_replace(Some(Ok(())));
            }
            Ok(bytes)
        },
        move |agent, bytes, gc| {
            let ctrl_val = ctrl_root.take(agent);
            if let Ok(ctrl_obj) = Object::try_from(ctrl_val) {
                let ctrl_scoped = ctrl_obj.scope(agent, gc.nogc());
                if bytes.is_empty() {
                    let close_val = read_prop_val(agent, ctrl_scoped.get(agent), "close", gc);
                    if let Ok(close_fn) = Function::try_from(close_val) {
                        let _ = call_function(
                            agent,
                            close_fn,
                            Value::from(ctrl_scoped.get(agent)),
                            None,
                            gc.reborrow(),
                        );
                    }
                } else {
                    let chunk = uint8_array_from_slice(agent, &bytes, gc.nogc())
                        .unbind()
                        .map_err(|_| "Error: failed to create Uint8Array".to_string())?;
                    let enq_val = read_prop_val(agent, ctrl_scoped.get(agent), "enqueue", gc);
                    if let Ok(enq_fn) = Function::try_from(enq_val) {
                        let mut call_args = [Value::from(chunk)];
                        let _ = call_function(
                            agent,
                            enq_fn,
                            Value::from(ctrl_scoped.get(agent)),
                            Some(ArgumentsList::from_mut_slice(&mut call_args)),
                            gc.reborrow(),
                        );
                    }
                }
            }
            Ok(Value::Undefined)
        },
    );
    Ok(promise.bind(gc.into_nogc()))
}

fn socket_writable_write<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(state) = env.data::<SocketSharedState>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let chunk = args.get(0).unbind();
    let data = match extract_bytes_from_chunk(agent, chunk, true, &mut gc) {
        Ok(b) => b,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let promise = spawn_async_promise(
        agent,
        &mut gc,
        async move {
            let mut rx = state.opened_notify.subscribe();
            let opened = rx
                .wait_for(|v| v.is_some())
                .await
                .ok()
                .and_then(|v| v.clone());
            if let Some(Err(e)) = opened {
                return Err(e);
            }
            let conn = state.conn.lock().await.clone();
            let Some(conn) = conn else {
                return Err("BadResource: socket is closed".to_string());
            };
            write_to_socket(&conn.resource, &data).await?;
            Ok(())
        },
        |_, (), _| Ok(Value::Undefined),
    );
    Ok(promise.bind(gc.into_nogc()))
}

fn socket_writable_close<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(state) = env.data::<SocketSharedState>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let promise = spawn_async_promise(
        agent,
        &mut gc,
        async move {
            let conn = state.conn.lock().await.clone();
            if let Some(conn) = conn {
                let mut guard = conn.resource.writer.lock().await;
                if let Some(w) = guard.as_mut() {
                    let _ = w.shutdown().await;
                }
            }
            Ok(())
        },
        |_, (), _| Ok(Value::Undefined),
    );
    Ok(promise.bind(gc.into_nogc()))
}

fn socket_noop<'gc>(
    _agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    Ok(Value::Undefined.bind(gc.into_nogc()))
}

#[native_module("andromeda:sockets")]
#[js(
    ts_decl = "export type Addr = { transport: \"tcp\"; hostname: string; port: number } | { transport: \"unix\"; path: string };\n\nexport interface TlsSettings {\n  caCerts?: string[];\n  alpnProtocols?: string[];\n  serverName?: string;\n}\n\nexport interface SocketAddress {\n  hostname: string;\n  port: number;\n}\n\nexport type AnySocketAddress = string | SocketAddress;\n\nexport interface SocketOptions {\n  secureTransport?: \"off\" | \"on\" | \"starttls\";\n  allowHalfOpen?: boolean;\n  sni?: string | null;\n  alpn?: string[];\n}\n\nexport interface SocketInfo {\n  remoteAddress: string | null;\n  localAddress: string | null;\n  alpn: string | null;\n}\n\nexport class SocketError extends TypeError {\n  constructor(message: string);\n}\n\nexport const errors: Record<string, new (message?: string, options?: ErrorOptions) => Error>;"
)]
pub mod sockets_module {
    use super::*;

    /// A TCP, Unix-domain, or TLS network connection.
    #[derive(Clone)]
    pub struct Conn {
        pub(super) resource: SocketResource,
        pub(super) local_addr: AddrData,
        pub(super) remote_addr: AddrData,
        pub(super) alpn: Option<String>,
        pub(super) is_tls: bool,
        pub(super) closed: Arc<AtomicBool>,
    }

    impl Conn {
        pub(super) fn from_data(data: ConnData) -> Self {
            Self {
                resource: data.resource,
                local_addr: data.local_addr,
                remote_addr: data.remote_addr,
                alpn: data.alpn,
                is_tls: data.is_tls,
                closed: Arc::new(AtomicBool::new(false)),
            }
        }

        pub(super) fn close_inner(&self) {
            if self.closed.swap(true, Ordering::SeqCst) {
                return;
            }
            self.resource.detached.send_replace(true);
            let res = self.resource.clone();
            tokio::spawn(async move {
                res.writer.lock().await.take();
                res.reader.lock().await.take();
            });
        }
    }

    #[native_class]
    impl Conn {
        /// This endpoint's local address.
        #[getter]
        #[js(name = "localAddr", ts_return = "Addr")]
        pub fn local_addr(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            self.local_addr.to_js(agent, gc)
        }

        /// The remote peer's address.
        #[getter]
        #[js(name = "remoteAddr", ts_return = "Addr")]
        pub fn remote_addr(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            self.remote_addr.to_js(agent, gc)
        }

        /// Reads up to `p.length` bytes into `p`, resolving with bytes read or null on EOF.
        #[js(ts_return = "Promise<number | null>")]
        pub fn read(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Uint8Array")] p: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let Ok(ta) = TypedArray::try_from(p) else {
                return Err(JsError::type_error("read expects a Uint8Array"));
            };
            let ab = ta.get_viewed_array_buffer(agent);
            let offset = ta.byte_offset(agent);
            let max_len = ab.as_slice(agent).len().saturating_sub(offset);
            if self.closed.load(Ordering::SeqCst) {
                let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
                let promise = cap.promise();
                cap.resolve(agent, Value::Null, gc.reborrow());
                return Ok(Value::Promise(promise));
            }
            if max_len == 0 {
                let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
                let promise = cap.promise();
                let zero = Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind();
                cap.resolve(agent, zero, gc.reborrow());
                return Ok(Value::Promise(promise));
            }
            let buf_root = Global::new(agent, p);
            let socket = self.resource.clone();
            let closed = self.closed.clone();
            Ok(spawn_async_promise(
                agent,
                gc,
                async move {
                    match read_from_socket(&socket, max_len).await {
                        Ok(bytes) => Ok(bytes),
                        Err(_) if closed.load(Ordering::SeqCst) => Ok(Vec::new()),
                        Err(e) => Err(e),
                    }
                },
                move |agent, bytes, gc| {
                    let buf_val = buf_root.take(agent);
                    if bytes.is_empty() {
                        return Ok(Value::Null);
                    }
                    let count = bytes.len();
                    if let Ok(ta) = TypedArray::try_from(buf_val) {
                        let ab = ta.get_viewed_array_buffer(agent).unbind();
                        let off = ta.byte_offset(agent);
                        let dest = &mut ab.as_mut_slice(agent)[off..];
                        let n = count.min(dest.len());
                        dest[..n].copy_from_slice(&bytes[..n]);
                    }
                    Ok(Value::from(Number::from_i64(agent, count as i64, gc.nogc())).unbind())
                },
            ))
        }

        /// Writes all bytes of `p` to the connection.
        #[js(ts_return = "Promise<number>")]
        pub fn write(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Uint8Array")] p: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = extract_bytes_from_chunk(agent, p, false, gc)?;
            if self.closed.load(Ordering::SeqCst) {
                return Err(io_error_js(
                    agent,
                    "BadResource: The connection is closed",
                    gc,
                ));
            }
            if data.is_empty() {
                let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
                let promise = cap.promise();
                let zero = Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind();
                cap.resolve(agent, zero, gc.reborrow());
                return Ok(Value::Promise(promise));
            }
            let socket = self.resource.clone();
            Ok(spawn_async_promise(
                agent,
                gc,
                async move { write_to_socket(&socket, &data).await },
                |agent, n, gc| {
                    Ok(Value::from(Number::from_i64(agent, n as i64, gc.nogc())).unbind())
                },
            ))
        }

        /// Half-closes the write side of the connection.
        #[js(name = "closeWrite", ts_return = "Promise<void>")]
        pub fn close_write(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let socket = self.resource.clone();
            spawn_async_promise(
                agent,
                gc,
                async move {
                    let mut guard = socket.writer.lock().await;
                    let writer = guard.as_mut().ok_or("BadResource: socket is closed")?;
                    writer
                        .shutdown()
                        .await
                        .map_err(|e| io_error_message(&e, "closeWrite"))
                },
                |_, (), _| Ok(Value::Undefined),
            )
        }

        /// Closes the connection.
        pub fn close(&self) {
            self.close_inner();
        }

        /// Enables or disables Nagle's algorithm on a plain TCP connection.
        #[js(name = "setNoDelay")]
        pub fn set_no_delay(&self, no_delay: Option<bool>) {
            let nodelay = no_delay.unwrap_or(true);
            if let Ok(guard) = self.resource.writer.try_lock()
                && let Some(Writer::Tcp(w)) = guard.as_ref()
            {
                let _ = w.as_ref().set_nodelay(nodelay);
            }
        }

        /// Returns the TLS handshake details for a TLS connection.
        #[js(ts_return = "Promise<{ alpnProtocol: string | null }>")]
        pub fn handshake(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
            let promise = cap.promise();
            if !self.is_tls {
                let err = agent
                    .throw_exception_with_static_message(
                        ExceptionType::TypeError,
                        "Not a TLS connection",
                        gc.nogc(),
                    )
                    .value()
                    .unbind();
                cap.reject(agent, err, gc.nogc());
                return Value::Promise(promise);
            }
            let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let scoped = obj.scope(agent, gc.nogc());
            let alpn_val = match self.alpn {
                Some(ref s) => Value::from_string(agent, s.clone(), gc.nogc()).unbind(),
                None => Value::Null,
            };
            set_prop(agent, scoped.get(agent), "alpnProtocol", alpn_val, gc);
            let res = Value::from(scoped.get(agent)).unbind();
            cap.resolve(agent, res, gc.reborrow());
            Value::Promise(promise)
        }

        /// Returns a ReadableStream over bytes sent by the peer.
        #[getter]
        #[js(ts_return = "ReadableStream<Uint8Array>")]
        pub fn readable(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let global = agent.current_global_object(gc.nogc()).unbind();
            let rs_val = read_prop_val(agent, global, "ReadableStream", gc);
            let Ok(rs_ctor) = Function::try_from(rs_val) else {
                return Err(JsError::error("ReadableStream is not available"));
            };
            let rs_ctor_scoped = rs_ctor.scope(agent, gc.nogc());
            let source =
                Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let source_scoped = source.scope(agent, gc.nogc());
            let pull_fn = create_closure(agent, "pull", 1, conn_readable_pull, self.clone(), gc)
                .map_err(|_| JsError::error("Failed to create pull closure"))?;
            set_prop(agent, source_scoped.get(agent), "pull", pull_fn, gc);
            let cancel_fn = create_closure(agent, "cancel", 0, conn_stream_close, self, gc)
                .map_err(|_| JsError::error("Failed to create cancel closure"))?;
            set_prop(agent, source_scoped.get(agent), "cancel", cancel_fn, gc);
            let mut ctor_args = [Value::from(source_scoped.get(agent)).unbind()];
            let ctor = rs_ctor_scoped.get(agent);
            let stream = ctor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut ctor_args),
                    ctor,
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::error("Failed to construct ReadableStream"))?;
            Ok(Value::from(stream))
        }

        /// Returns a WritableStream that sends chunks to the peer.
        #[getter]
        #[js(ts_return = "WritableStream<Uint8Array>")]
        pub fn writable(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let global = agent.current_global_object(gc.nogc()).unbind();
            let ws_val = read_prop_val(agent, global, "WritableStream", gc);
            let Ok(ws_ctor) = Function::try_from(ws_val) else {
                return Err(JsError::error("WritableStream is not available"));
            };
            let ws_ctor_scoped = ws_ctor.scope(agent, gc.nogc());
            let sink = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let sink_scoped = sink.scope(agent, gc.nogc());
            let write_fn = create_closure(agent, "write", 1, conn_writable_write, self.clone(), gc)
                .map_err(|_| JsError::error("Failed to create write closure"))?;
            set_prop(agent, sink_scoped.get(agent), "write", write_fn, gc);
            let close_fn = create_closure(agent, "close", 0, conn_stream_close, self.clone(), gc)
                .map_err(|_| JsError::error("Failed to create close closure"))?;
            set_prop(agent, sink_scoped.get(agent), "close", close_fn, gc);
            let abort_fn = create_closure(agent, "abort", 0, conn_stream_close, self, gc)
                .map_err(|_| JsError::error("Failed to create abort closure"))?;
            set_prop(agent, sink_scoped.get(agent), "abort", abort_fn, gc);
            let mut ctor_args = [Value::from(sink_scoped.get(agent)).unbind()];
            let ctor = ws_ctor_scoped.get(agent);
            let stream = ctor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut ctor_args),
                    ctor,
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::error("Failed to construct WritableStream"))?;
            Ok(Value::from(stream))
        }
    }

    /// A listening TCP or Unix-domain socket.
    #[derive(Clone)]
    pub struct Listener {
        pub(super) resource: ListenerResource,
        pub(super) addr: AddrData,
        pub(super) closed: Arc<AtomicBool>,
    }

    #[native_class]
    impl Listener {
        /// The address this listener is bound to.
        #[getter]
        #[js(ts_return = "Addr")]
        pub fn addr(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            self.addr.to_js(agent, gc)
        }

        /// Waits for and accepts the next incoming connection.
        #[js(ts_return = "Promise<Conn>")]
        pub fn accept(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            if self.closed.load(Ordering::SeqCst) {
                return Err(io_error_js(
                    agent,
                    "BadResource: Listener has been closed",
                    gc,
                ));
            }
            let res = self.resource.clone();
            Ok(spawn_async_promise(
                agent,
                gc,
                async move { accept_from_listener(&res).await },
                |agent, data, gc| {
                    let obj = Conn::from_data(data).into_embedder_object(agent, gc);
                    Ok(Value::from(obj))
                },
            ))
        }

        /// Stops listening for incoming connections.
        pub fn close(&self) {
            if self.closed.swap(true, Ordering::SeqCst) {
                return;
            }
            self.resource.closed.send_replace(true);
            if let Some(ref path) = self.resource.path {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    /// A WinterTC socket connection created by `connect`.
    #[derive(Clone)]
    pub struct Socket {
        pub(super) state: SocketSharedState,
    }

    #[native_class]
    impl Socket {
        /// Readable stream of bytes from the peer.
        #[getter]
        #[js(ts_return = "ReadableStream<Uint8Array>")]
        pub fn readable(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let global = agent.current_global_object(gc.nogc()).unbind();
            let rs_val = read_prop_val(agent, global, "ReadableStream", gc);
            let Ok(rs_ctor) = Function::try_from(rs_val) else {
                return Err(JsError::error("ReadableStream is not available"));
            };
            let rs_ctor_scoped = rs_ctor.scope(agent, gc.nogc());
            let source =
                Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let source_scoped = source.scope(agent, gc.nogc());
            let pull_fn = create_closure(
                agent,
                "pull",
                1,
                socket_readable_pull,
                self.state.clone(),
                gc,
            )
            .map_err(|_| JsError::error("Failed to create pull closure"))?;
            set_prop(agent, source_scoped.get(agent), "pull", pull_fn, gc);
            let cancel_fn = create_closure(agent, "cancel", 0, socket_noop, (), gc)
                .map_err(|_| JsError::error("Failed to create cancel closure"))?;
            set_prop(agent, source_scoped.get(agent), "cancel", cancel_fn, gc);
            let mut ctor_args = [Value::from(source_scoped.get(agent)).unbind()];
            let ctor = rs_ctor_scoped.get(agent);
            let stream = ctor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut ctor_args),
                    ctor,
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::error("Failed to construct ReadableStream"))?;
            Ok(Value::from(stream))
        }

        /// Writable stream of bytes or strings sent to the peer.
        #[getter]
        #[js(ts_return = "WritableStream<BufferSource | string>")]
        pub fn writable(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let global = agent.current_global_object(gc.nogc()).unbind();
            let ws_val = read_prop_val(agent, global, "WritableStream", gc);
            let Ok(ws_ctor) = Function::try_from(ws_val) else {
                return Err(JsError::error("WritableStream is not available"));
            };
            let ws_ctor_scoped = ws_ctor.scope(agent, gc.nogc());
            let sink = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let sink_scoped = sink.scope(agent, gc.nogc());
            let write_fn = create_closure(
                agent,
                "write",
                1,
                socket_writable_write,
                self.state.clone(),
                gc,
            )
            .map_err(|_| JsError::error("Failed to create write closure"))?;
            set_prop(agent, sink_scoped.get(agent), "write", write_fn, gc);
            let close_fn = create_closure(
                agent,
                "close",
                0,
                socket_writable_close,
                self.state.clone(),
                gc,
            )
            .map_err(|_| JsError::error("Failed to create close closure"))?;
            set_prop(agent, sink_scoped.get(agent), "close", close_fn, gc);
            let abort_fn = create_closure(agent, "abort", 0, socket_noop, (), gc)
                .map_err(|_| JsError::error("Failed to create abort closure"))?;
            set_prop(agent, sink_scoped.get(agent), "abort", abort_fn, gc);
            let mut ctor_args = [Value::from(sink_scoped.get(agent)).unbind()];
            let ctor = ws_ctor_scoped.get(agent);
            let stream = ctor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut ctor_args),
                    ctor,
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::error("Failed to construct WritableStream"))?;
            Ok(Value::from(stream))
        }

        /// Resolves with `SocketInfo` once the connection is open.
        #[getter]
        #[js(ts_return = "Promise<SocketInfo>")]
        pub fn opened(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let mut rx = self.state.opened_notify.subscribe();
            spawn_async_promise(
                agent,
                gc,
                async move {
                    rx.wait_for(|v| v.is_some())
                        .await
                        .ok()
                        .and_then(|v| v.clone())
                        .unwrap_or_else(|| Err("socket closed".to_string()))
                },
                |agent, (remote, local, alpn), gc| {
                    let obj = Object::from(
                        OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind(),
                    );
                    let scoped = obj.scope(agent, gc.nogc());
                    let r = Value::from_string(agent, remote, gc.nogc()).unbind();
                    set_prop(agent, scoped.get(agent), "remoteAddress", r, gc);
                    let l = Value::from_string(agent, local, gc.nogc()).unbind();
                    set_prop(agent, scoped.get(agent), "localAddress", l, gc);
                    let a = match alpn {
                        Some(s) => Value::from_string(agent, s, gc.nogc()).unbind(),
                        None => Value::Null,
                    };
                    set_prop(agent, scoped.get(agent), "alpn", a, gc);
                    Ok(Value::from(scoped.get(agent)).unbind())
                },
            )
        }

        /// Resolves once the socket has closed.
        #[getter]
        #[js(ts_return = "Promise<void>")]
        pub fn closed(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let mut rx = self.state.closed_notify.subscribe();
            spawn_async_promise(
                agent,
                gc,
                async move {
                    rx.wait_for(|v| v.is_some())
                        .await
                        .ok()
                        .and_then(|v| v.clone())
                        .unwrap_or(Ok(()))
                },
                |_, (), _| Ok(Value::Undefined),
            )
        }

        /// True after `startTls` has handed this connection over.
        #[getter]
        pub fn upgraded(&self) -> bool {
            self.state.upgraded.load(Ordering::SeqCst)
        }

        /// Closes the socket and returns its `closed` promise.
        #[js(ts_return = "Promise<void>")]
        pub fn close(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            if !self.state.settled.swap(true, Ordering::SeqCst) {
                if self.state.opened_notify.borrow().is_none() {
                    self.state.opened_notify.send_replace(Some(Err(
                        "SocketError: socket was closed before it opened".to_string(),
                    )));
                }
                let conn_mutex = self.state.conn.clone();
                tokio::spawn(async move {
                    if let Some(conn) = conn_mutex.lock().await.take() {
                        conn.close_inner();
                    }
                });
                self.state.closed_notify.send_replace(Some(Ok(())));
            }
            self.closed(agent, gc)
        }

        /// Upgrades a `starttls` socket to TLS and returns the new socket.
        #[js(name = "startTls", ts_return = "Socket")]
        pub fn start_tls(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            if self.state.secure_transport != "starttls" {
                return Err(socket_error_js(
                    agent,
                    "startTls() needs secureTransport: \"starttls\"",
                    gc,
                ));
            }
            if self.state.upgraded.load(Ordering::SeqCst)
                || self.state.settled.load(Ordering::SeqCst)
            {
                return Err(socket_error_js(
                    agent,
                    "this socket can no longer be upgraded",
                    gc,
                ));
            }
            self.state.upgraded.store(true, Ordering::SeqCst);
            self.state.settled.store(true, Ordering::SeqCst);
            self.state.closed_notify.send_replace(Some(Ok(())));

            let old_state = self.state.clone();
            let new_state = SocketSharedState {
                hostname: old_state.hostname.clone(),
                port: old_state.port,
                secure_transport: "on".to_string(),
                allow_half_open: old_state.allow_half_open,
                sni: old_state.sni.clone(),
                alpn: old_state.alpn.clone(),
                conn: Arc::new(Mutex::new(None)),
                settled: Arc::new(AtomicBool::new(false)),
                upgraded: Arc::new(AtomicBool::new(false)),
                opened_notify: Arc::new(watch::channel(None).0),
                closed_notify: Arc::new(watch::channel(None).0),
            };
            let bg_state = new_state.clone();
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            host_data.spawn_macro_task(async move {
                let mut rx = old_state.opened_notify.subscribe();
                let _ = rx.wait_for(|v| v.is_some()).await;
                let maybe_conn = old_state.conn.lock().await.take();
                let Some(old_conn) = maybe_conn else {
                    bg_state
                        .opened_notify
                        .send_replace(Some(Err("BadResource: socket is closed".to_string())));
                    bg_state
                        .closed_notify
                        .send_replace(Some(Err("BadResource: socket is closed".to_string())));
                    return;
                };
                old_conn.closed.store(true, Ordering::SeqCst);
                old_conn.resource.detached.send_replace(true);
                let reader = old_conn.resource.reader.lock().await.take();
                let writer = old_conn.resource.writer.lock().await.take();
                let res = match (reader, writer) {
                    (Some(Reader::Tcp(r)), Some(Writer::Tcp(w))) => match r.reunite(w) {
                        Ok(tcp) => {
                            let tls_opts = TlsOptions {
                                server_name: bg_state.sni.clone(),
                                alpn: bg_state.alpn.clone(),
                                ca_certs: Vec::new(),
                            };
                            tls_handshake(tcp, &bg_state.hostname, &tls_opts).await
                        }
                        Err(_) => Err("BadResource: socket halves don't match".to_string()),
                    },
                    _ => Err("NotSupported: startTls needs an open TCP connection".to_string()),
                };
                match res {
                    Ok(data) => {
                        let remote = data.remote_addr.format_addr();
                        let local = data.local_addr.format_addr();
                        let alpn = data.alpn.clone();
                        *bg_state.conn.lock().await = Some(Conn::from_data(data));
                        bg_state
                            .opened_notify
                            .send_replace(Some(Ok((remote, local, alpn))));
                    }
                    Err(e) => {
                        bg_state.settled.store(true, Ordering::SeqCst);
                        bg_state.opened_notify.send_replace(Some(Err(e.clone())));
                        bg_state.closed_notify.send_replace(Some(Err(e)));
                    }
                }
            });

            let sock = Socket { state: new_state }.into_embedder_object(agent, gc);
            Ok(Value::from(sock))
        }
    }

    /// Opens a TCP or Unix-domain connection.
    #[native_fn(name = "connectConnection")]
    #[js(ts_return = "Promise<Conn>")]
    pub fn connect_connection(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(
            ts_type = "{ hostname?: string; port: number; transport?: \"tcp\" } | { transport: \"unix\"; path: string }"
        )]
        options: Value<'static>,
    ) -> Result<Value<'static>, JsError> {
        let Ok(obj) = Object::try_from(options) else {
            return Err(JsError::type_error(
                "connectConnection expects an options object",
            ));
        };
        let scoped = obj.scope(agent, gc.nogc());
        let transport = read_opt_string(agent, scoped.get(agent), "transport", gc)
            .unwrap_or_else(|| "tcp".to_string());
        match transport.as_str() {
            "tcp" => {
                let hostname = read_opt_string(agent, scoped.get(agent), "hostname", gc)
                    .unwrap_or_else(|| "127.0.0.1".to_string());
                let port_val = read_prop_val(agent, scoped.get(agent), "port", gc);
                let port = check_port(agent, port_val, gc)?;
                Ok(spawn_async_promise(
                    agent,
                    gc,
                    async move {
                        let tcp = TcpStream::connect((hostname.as_str(), port))
                            .await
                            .map_err(|e| {
                                io_error_message(&e, &format!("connect '{hostname}:{port}'"))
                            })?;
                        let local_addr = AddrData::from_socket_addr(tcp.local_addr());
                        let remote_addr = AddrData::from_socket_addr(tcp.peer_addr());
                        let (reader, writer) = tcp.into_split();
                        Ok(ConnData {
                            resource: SocketResource::new(Reader::Tcp(reader), Writer::Tcp(writer)),
                            local_addr,
                            remote_addr,
                            alpn: None,
                            is_tls: false,
                        })
                    },
                    |agent, data, gc| {
                        let obj = Conn::from_data(data).into_embedder_object(agent, gc);
                        Ok(Value::from(obj))
                    },
                ))
            }
            #[cfg(unix)]
            "unix" => {
                let Some(path) = read_opt_string(agent, scoped.get(agent), "path", gc) else {
                    return Err(JsError::type_error("path is required"));
                };
                Ok(spawn_async_promise(
                    agent,
                    gc,
                    async move {
                        let stream = UnixStream::connect(&path)
                            .await
                            .map_err(|e| io_error_message(&e, &format!("connect '{path}'")))?;
                        let local_addr = unix_addr_data(stream.local_addr());
                        let remote_addr = AddrData::Unix { path };
                        let (reader, writer) = stream.into_split();
                        Ok(ConnData {
                            resource: SocketResource::new(
                                Reader::Unix(reader),
                                Writer::Unix(writer),
                            ),
                            local_addr,
                            remote_addr,
                            alpn: None,
                            is_tls: false,
                        })
                    },
                    |agent, data, gc| {
                        let obj = Conn::from_data(data).into_embedder_object(agent, gc);
                        Ok(Value::from(obj))
                    },
                ))
            }
            other => Err(JsError::type_error(format!(
                "Unsupported transport: {other}"
            ))),
        }
    }

    /// Opens a TLS connection over TCP.
    #[native_fn(name = "connectTls")]
    #[js(ts_return = "Promise<Conn>")]
    pub fn connect_tls(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(ts_type = "{ hostname?: string; port: number } & TlsSettings")] options: Value<
            'static,
        >,
    ) -> Result<Value<'static>, JsError> {
        let Ok(obj) = Object::try_from(options) else {
            return Err(JsError::type_error("connectTls expects an options object"));
        };
        let scoped = obj.scope(agent, gc.nogc());
        let hostname = read_opt_string(agent, scoped.get(agent), "hostname", gc)
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let port_val = read_prop_val(agent, scoped.get(agent), "port", gc);
        let port = check_port(agent, port_val, gc)?;
        let tls_opts = parse_tls_options(agent, scoped.get(agent), gc);
        Ok(spawn_async_promise(
            agent,
            gc,
            async move {
                let tcp = TcpStream::connect((hostname.as_str(), port))
                    .await
                    .map_err(|e| io_error_message(&e, &format!("connect '{hostname}:{port}'")))?;
                tls_handshake(tcp, &hostname, &tls_opts).await
            },
            |agent, data, gc| {
                let obj = Conn::from_data(data).into_embedder_object(agent, gc);
                Ok(Value::from(obj))
            },
        ))
    }

    /// Upgrades an open TCP `Conn` to TLS.
    #[native_fn(name = "startTls")]
    #[js(ts_return = "Promise<Conn>")]
    pub fn start_tls(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(ts_type = "Conn")] conn_val: Value<'static>,
        #[js(ts_type = "{ hostname?: string } & TlsSettings")] options: Option<Value<'static>>,
    ) -> Result<Value<'static>, JsError> {
        let Ok(emb) = EmbedderObject::try_from(conn_val) else {
            return Err(JsError::type_error("startTls expects a Conn"));
        };
        let Some(conn) = emb.data::<Conn>(agent).cloned() else {
            return Err(JsError::type_error("startTls expects a Conn"));
        };
        let (hostname, tls_opts) = if let Some(opts_val) = options
            && let Ok(obj) = Object::try_from(opts_val)
        {
            let scoped = obj.scope(agent, gc.nogc());
            let host = read_opt_string(agent, scoped.get(agent), "hostname", gc)
                .unwrap_or_else(|| "127.0.0.1".to_string());
            let tls = parse_tls_options(agent, scoped.get(agent), gc);
            (host, tls)
        } else {
            ("127.0.0.1".to_string(), TlsOptions::default())
        };
        conn.closed.store(true, Ordering::SeqCst);
        conn.resource.detached.send_replace(true);
        let socket = conn.resource.clone();
        Ok(spawn_async_promise(
            agent,
            gc,
            async move {
                let reader = socket.reader.lock().await.take();
                let writer = socket.writer.lock().await.take();
                let tcp = match (reader, writer) {
                    (Some(Reader::Tcp(r)), Some(Writer::Tcp(w))) => r
                        .reunite(w)
                        .map_err(|_| "BadResource: socket halves don't match".to_string())?,
                    (Some(Reader::Tls(_)), _) => {
                        return Err("InvalidData: the connection is already TLS".to_string());
                    }
                    _ => {
                        return Err(
                            "NotSupported: startTls needs an open TCP connection".to_string()
                        );
                    }
                };
                tls_handshake(tcp, &hostname, &tls_opts).await
            },
            |agent, data, gc| {
                let obj = Conn::from_data(data).into_embedder_object(agent, gc);
                Ok(Value::from(obj))
            },
        ))
    }

    /// Listens for incoming TCP or Unix-domain connections.
    #[native_fn]
    #[js(ts_return = "Listener")]
    pub fn listen(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(
            ts_type = "{ hostname?: string; port: number; transport?: \"tcp\"; reusePort?: boolean } | { transport: \"unix\"; path: string }"
        )]
        options: Value<'static>,
    ) -> Result<Value<'static>, JsError> {
        let Ok(obj) = Object::try_from(options) else {
            return Err(JsError::type_error("listen expects an options object"));
        };
        let scoped = obj.scope(agent, gc.nogc());
        let transport = read_opt_string(agent, scoped.get(agent), "transport", gc)
            .unwrap_or_else(|| "tcp".to_string());
        match transport.as_str() {
            "tcp" => {
                let hostname = read_opt_string(agent, scoped.get(agent), "hostname", gc)
                    .unwrap_or_else(|| "0.0.0.0".to_string());
                let port_val = read_prop_val(agent, scoped.get(agent), "port", gc);
                let port = check_port(agent, port_val, gc)?;
                let reuse_port = matches!(
                    read_prop_val(agent, scoped.get(agent), "reusePort", gc),
                    Value::Boolean(true)
                );
                let listener = bind_tcp(&hostname, port, reuse_port).map_err(|e| {
                    io_error_js(
                        agent,
                        &io_error_message(&e, &format!("listen '{hostname}:{port}'")),
                        gc,
                    )
                })?;
                let addr = AddrData::from_socket_addr(listener.local_addr());
                let resource = ListenerResource {
                    listener: Arc::new(Mutex::new(ListenerKind::Tcp(listener))),
                    closed: Arc::new(watch::channel(false).0),
                    path: None,
                };
                let obj = Listener {
                    resource,
                    addr,
                    closed: Arc::new(AtomicBool::new(false)),
                }
                .into_embedder_object(agent, gc);
                Ok(Value::from(obj))
            }
            #[cfg(unix)]
            "unix" => {
                let Some(path) = read_opt_string(agent, scoped.get(agent), "path", gc) else {
                    return Err(JsError::type_error("path is required"));
                };
                let listener = UnixListener::bind(&path).map_err(|e| {
                    io_error_js(
                        agent,
                        &io_error_message(&e, &format!("listen '{path}'")),
                        gc,
                    )
                })?;
                let resource = ListenerResource {
                    listener: Arc::new(Mutex::new(ListenerKind::Unix(listener))),
                    closed: Arc::new(watch::channel(false).0),
                    path: Some(path.clone()),
                };
                let obj = Listener {
                    resource,
                    addr: AddrData::Unix { path },
                    closed: Arc::new(AtomicBool::new(false)),
                }
                .into_embedder_object(agent, gc);
                Ok(Value::from(obj))
            }
            other => Err(JsError::type_error(format!(
                "Unsupported transport: {other}"
            ))),
        }
    }

    /// Opens a WinterTC socket to `address`.
    #[native_fn]
    #[js(ts_return = "Socket")]
    pub fn connect(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(ts_type = "AnySocketAddress")] address: Value<'static>,
        #[js(ts_type = "SocketOptions")] options: Option<Value<'static>>,
    ) -> Result<Value<'static>, JsError> {
        let (hostname, port) = if address.is_string() {
            let s = address
                .to_string(agent, gc.reborrow())
                .unbind()
                .map_err(|_| socket_error_js(agent, "invalid address", gc))?;
            let text = s.as_str(agent).unwrap_or("").to_string();
            let Some(colon) = text.rfind(':') else {
                return Err(socket_error_js(
                    agent,
                    &format!("invalid address \"{text}\", expected \"host:port\""),
                    gc,
                ));
            };
            if colon == 0 {
                return Err(socket_error_js(
                    agent,
                    &format!("invalid address \"{text}\", expected \"host:port\""),
                    gc,
                ));
            }
            let mut host = &text[..colon];
            if host.starts_with('[') && host.ends_with(']') {
                host = &host[1..host.len() - 1];
            }
            let port_num: u16 = text[colon + 1..].parse().map_err(|_| {
                socket_error_js(agent, &format!("invalid port {}", &text[colon + 1..]), gc)
            })?;
            (host.to_string(), port_num)
        } else if let Ok(obj) = Object::try_from(address) {
            let scoped = obj.scope(agent, gc.nogc());
            let host =
                read_opt_string(agent, scoped.get(agent), "hostname", gc).unwrap_or_default();
            let port_val = read_prop_val(agent, scoped.get(agent), "port", gc);
            let port = check_port(agent, port_val, gc)
                .map_err(|_| socket_error_js(agent, "invalid port", gc))?;
            (host, port)
        } else {
            return Err(socket_error_js(
                agent,
                "address must be a string or a SocketAddress",
                gc,
            ));
        };
        if hostname.is_empty() {
            return Err(socket_error_js(agent, "hostname is required", gc));
        }

        let (secure_transport, allow_half_open, sni, alpn) = if let Some(opts_val) = options
            && let Ok(obj) = Object::try_from(opts_val)
        {
            let scoped = obj.scope(agent, gc.nogc());
            let st = read_opt_string(agent, scoped.get(agent), "secureTransport", gc)
                .unwrap_or_else(|| "off".to_string());
            let half = matches!(
                read_prop_val(agent, scoped.get(agent), "allowHalfOpen", gc),
                Value::Boolean(true)
            );
            let sni = read_opt_string(agent, scoped.get(agent), "sni", gc);
            let alpn = read_string_array(agent, scoped.get(agent), "alpn", gc);
            (st, half, sni, alpn)
        } else {
            ("off".to_string(), false, None, Vec::new())
        };

        if !matches!(secure_transport.as_str(), "off" | "on" | "starttls") {
            return Err(socket_error_js(
                agent,
                &format!("invalid secureTransport \"{secure_transport}\""),
                gc,
            ));
        }
        if secure_transport == "off" && (sni.is_some() || !alpn.is_empty()) {
            return Err(socket_error_js(
                agent,
                "sni and alpn need secureTransport \"on\" or \"starttls\"",
                gc,
            ));
        }

        let state = SocketSharedState {
            hostname: hostname.clone(),
            port,
            secure_transport: secure_transport.clone(),
            allow_half_open,
            sni: sni.clone(),
            alpn: alpn.clone(),
            conn: Arc::new(Mutex::new(None)),
            settled: Arc::new(AtomicBool::new(false)),
            upgraded: Arc::new(AtomicBool::new(false)),
            opened_notify: Arc::new(watch::channel(None).0),
            closed_notify: Arc::new(watch::channel(None).0),
        };
        let bg_state = state.clone();
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        host_data.spawn_macro_task(async move {
            let res: Result<ConnData, String> = async {
                let tcp = TcpStream::connect((hostname.as_str(), port))
                    .await
                    .map_err(|e| io_error_message(&e, &format!("connect '{hostname}:{port}'")))?;
                if secure_transport == "on" {
                    let tls_opts = TlsOptions {
                        server_name: sni,
                        alpn,
                        ca_certs: Vec::new(),
                    };
                    tls_handshake(tcp, &hostname, &tls_opts).await
                } else {
                    let local_addr = AddrData::from_socket_addr(tcp.local_addr());
                    let remote_addr = AddrData::from_socket_addr(tcp.peer_addr());
                    let (reader, writer) = tcp.into_split();
                    Ok(ConnData {
                        resource: SocketResource::new(Reader::Tcp(reader), Writer::Tcp(writer)),
                        local_addr,
                        remote_addr,
                        alpn: None,
                        is_tls: false,
                    })
                }
            }
            .await;

            match res {
                Ok(data) => {
                    let remote = data.remote_addr.format_addr();
                    let local = data.local_addr.format_addr();
                    let alpn = data.alpn.clone();
                    *bg_state.conn.lock().await = Some(Conn::from_data(data));
                    bg_state
                        .opened_notify
                        .send_replace(Some(Ok((remote, local, alpn))));
                }
                Err(e) => {
                    bg_state.settled.store(true, Ordering::SeqCst);
                    bg_state.opened_notify.send_replace(Some(Err(e.clone())));
                    bg_state.closed_notify.send_replace(Some(Err(e)));
                }
            }
        });

        let sock = Socket { state }.into_embedder_object(agent, gc);
        Ok(Value::from(sock))
    }
}

fn init_sockets_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let mut exports = sockets_module::init_native_module(agent, gc)?;
    if let Some(proto) = Listener::prototype(agent, gc) {
        define_symbol_method(
            agent,
            proto,
            WellKnownSymbols::AsyncIterator,
            "[Symbol.asyncIterator]",
            listener_async_iterator,
            0,
            gc,
        )?;
    }
    let socket_error = build_socket_error_class(agent, gc)?;
    exports.push(("SocketError", socket_error));
    let errors_obj = get_or_init_io_errors(agent, gc)?;
    exports.push(("errors", Value::from(errors_obj)));
    Ok(exports)
}

#[derive(Default)]
pub struct SocketsExt;

impl SocketsExt {
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:sockets",
            dependencies: &["andromeda:streams"],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const {
                &[ExtensionModule::native(
                    "andromeda:sockets",
                    init_sockets_module,
                )]
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let dts_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/sockets.d.ts");
        let generated = crate::sockets_module::DTS;
        if std::fs::read_to_string(&dts_path).ok().as_deref() != Some(generated) {
            std::fs::write(&dts_path, generated).expect("write sockets.d.ts");
        }
        assert!(generated.contains("declare module \"andromeda:sockets\""));
        assert!(generated.contains("export class Conn"));
        assert!(generated.contains("export class Listener"));
        assert!(generated.contains("export class Socket"));
    }
}
