// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_native::{
    JsError, NativeClass, define_accessor, define_value_property, native_class, native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, EmbedderObject, EmbedderObjectMethods, Function, InternalMethods,
        InternalSlots, JsResult, OrdinaryObject, PropertyDescriptor, PropertyKey,
        String as JsString, Value, call_function,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};
use rusqlite::{Connection, params};
use wtf8::Wtf8Buf;
const MAX_STORAGE_BYTES: usize = 10 * 1024 * 1024;
#[derive(Debug, thiserror::Error)]
pub enum WebStorageError {
    #[error("Storage is unavailable in this context")]
    ContextNotSupported,
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("Exceeded maximum storage size")]
    StorageExceeded,
}
impl From<WebStorageError> for andromeda_core::RuntimeError {
    fn from(error: WebStorageError) -> Self {
        match &error {
            WebStorageError::StorageExceeded => {
                andromeda_core::RuntimeError::storage_quota_exceeded(
                    "localStorage",
                    "set",
                    error.to_string(),
                )
            }
            WebStorageError::ContextNotSupported => andromeda_core::RuntimeError::storage_error(
                "localStorage",
                "context_check",
                error.to_string(),
            ),
            WebStorageError::Sqlite(_) => andromeda_core::RuntimeError::storage_error(
                "localStorage",
                "sqlite",
                error.to_string(),
            ),
            WebStorageError::Io(_) => {
                andromeda_core::RuntimeError::storage_error("localStorage", "io", error.to_string())
            }
        }
    }
}
#[derive(Default)]
struct InMemoryStorage {
    entries: Vec<(Vec<u8>, Vec<u8>)>,
    index: HashMap<Vec<u8>, usize>,
    total_bytes: usize,
}

impl InMemoryStorage {
    fn get(&self, key: &[u8]) -> Option<Vec<u8>> {
        self.index.get(key).map(|&i| self.entries[i].1.clone())
    }

    fn check_set(&self, key: &[u8], value: &[u8]) -> Result<bool, WebStorageError> {
        if let Some(&idx) = self.index.get(key) {
            if self.entries[idx].1.as_slice() == value {
                return Ok(false);
            }
            let old_len = key.len() + self.entries[idx].1.len();
            if self.total_bytes - old_len + key.len() + value.len() > MAX_STORAGE_BYTES {
                return Err(WebStorageError::StorageExceeded);
            }
        } else if self.total_bytes + key.len() + value.len() > MAX_STORAGE_BYTES {
            return Err(WebStorageError::StorageExceeded);
        }
        Ok(true)
    }

    fn apply_set(&mut self, key: &[u8], value: &[u8]) {
        if let Some(&idx) = self.index.get(key) {
            let old_len = self.entries[idx].1.len();
            self.total_bytes = self.total_bytes - old_len + value.len();
            self.entries[idx].1.clear();
            self.entries[idx].1.extend_from_slice(value);
        } else {
            let idx = self.entries.len();
            self.total_bytes += key.len() + value.len();
            self.entries.push((key.to_vec(), value.to_vec()));
            self.index.insert(key.to_vec(), idx);
        }
    }

    fn remove(&mut self, key: &[u8]) -> bool {
        let Some(idx) = self.index.remove(key) else {
            return false;
        };
        let (k, v) = self.entries.remove(idx);
        self.total_bytes -= k.len() + v.len();
        for (offset, (entry_k, _)) in self.entries[idx..].iter().enumerate() {
            self.index.insert(entry_k.clone(), idx + offset);
        }
        true
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.index.clear();
        self.total_bytes = 0;
    }

    fn keys(&self) -> Vec<Vec<u8>> {
        self.entries.iter().map(|(k, _)| k.clone()).collect()
    }
}

struct LocalStorage {
    conn: Connection,
    cache: InMemoryStorage,
    data_version: i64,
}

impl LocalStorage {
    fn open() -> Result<Self, WebStorageError> {
        let conn = connection()?;
        let mut storage = Self {
            conn,
            cache: InMemoryStorage::default(),
            data_version: -1,
        };
        storage.reload()?;
        Ok(storage)
    }

    fn current_data_version(&self) -> Result<i64, WebStorageError> {
        let mut stmt = self.conn.prepare_cached("PRAGMA data_version")?;
        Ok(stmt.query_row([], |row| row.get(0))?)
    }

    fn reload(&mut self) -> Result<(), WebStorageError> {
        self.cache.clear();
        let mut stmt = self
            .conn
            .prepare_cached("SELECT key, value FROM data ORDER BY rowid")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        for row in rows {
            let (k, v) = row?;
            self.cache.apply_set(&k, &v);
        }
        self.data_version = self.current_data_version()?;
        Ok(())
    }

    fn sync_if_external_change(&mut self) -> Result<(), WebStorageError> {
        let ver = self.current_data_version()?;
        if ver != self.data_version {
            self.reload()?;
        }
        Ok(())
    }
}

struct SessionStorage(InMemoryStorage);
struct StorageInstances {
    local: Option<Global<Value<'static>>>,
    session: Option<Global<Value<'static>>>,
}
fn bytes(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_le_bytes).collect()
}
fn connection() -> Result<Connection, WebStorageError> {
    let directory = andromeda_native::storage_directory()?;
    std::fs::create_dir_all(&directory)?;
    let connection = Connection::open(directory.join("local_storage.db"))?;
    connection.busy_timeout(std::time::Duration::from_secs(5))?;
    connection.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-4000;",
    )?;
    connection.execute_batch("CREATE TABLE IF NOT EXISTS data (key BLOB UNIQUE, value BLOB)")?;
    let old = {
        let mut statement = connection.prepare(
            "SELECT key, value FROM data WHERE typeof(key) = 'text' AND typeof(value) = 'text'",
        )?;
        statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
    };
    if !old.is_empty() {
        let transaction = connection.unchecked_transaction()?;
        for (key, value) in old {
            transaction.execute(
                "UPDATE data SET key = ?, value = ? WHERE key = ?",
                params![bytes(&key), bytes(&value), key],
            )?;
        }
        transaction.commit()?;
    }
    Ok(connection)
}
fn with_local<T>(
    host: &ExtensionHostData,
    operation: impl FnOnce(&mut LocalStorage) -> Result<T, WebStorageError>,
) -> Result<T, WebStorageError> {
    if host.storage.borrow().get::<LocalStorage>().is_none() {
        let opened = LocalStorage::open()?;
        host.storage.borrow_mut().insert(opened);
    }
    let mut guard = host.storage.borrow_mut();
    let local = guard.get_mut::<LocalStorage>().unwrap();
    local.sync_if_external_change()?;
    operation(local)
}
fn with_session<T>(
    host: &ExtensionHostData,
    operation: impl FnOnce(&mut InMemoryStorage) -> Result<T, WebStorageError>,
) -> Result<T, WebStorageError> {
    if host.storage.borrow().get::<SessionStorage>().is_none() {
        host.storage
            .borrow_mut()
            .insert(SessionStorage(InMemoryStorage::default()));
    }
    let mut guard = host.storage.borrow_mut();
    operation(&mut guard.get_mut::<SessionStorage>().unwrap().0)
}
fn get(
    host: &ExtensionHostData,
    persistent: bool,
    key: &[u8],
) -> Result<Option<Vec<u8>>, WebStorageError> {
    if persistent {
        with_local(host, |local| Ok(local.cache.get(key)))
    } else {
        with_session(host, |mem| Ok(mem.get(key)))
    }
}
fn set(
    host: &ExtensionHostData,
    persistent: bool,
    key: &[u8],
    value: &[u8],
) -> Result<(), WebStorageError> {
    if persistent {
        with_local(host, |local| {
            if !local.cache.check_set(key, value)? {
                return Ok(());
            }
            let mut stmt = local.conn.prepare_cached(
                "INSERT INTO data(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            )?;
            stmt.execute(params![key, value])?;
            local.cache.apply_set(key, value);
            Ok(())
        })
    } else {
        with_session(host, |mem| {
            if mem.check_set(key, value)? {
                mem.apply_set(key, value);
            }
            Ok(())
        })
    }
}
fn remove(host: &ExtensionHostData, persistent: bool, key: &[u8]) -> Result<(), WebStorageError> {
    if persistent {
        with_local(host, |local| {
            if !local.cache.remove(key) {
                return Ok(());
            }
            let mut stmt = local
                .conn
                .prepare_cached("DELETE FROM data WHERE key = ?")?;
            stmt.execute([key])?;
            Ok(())
        })
    } else {
        with_session(host, |mem| {
            mem.remove(key);
            Ok(())
        })
    }
}
fn clear_all(host: &ExtensionHostData, persistent: bool) -> Result<(), WebStorageError> {
    if persistent {
        with_local(host, |local| {
            if local.cache.entries.is_empty() {
                return Ok(());
            }
            let mut stmt = local.conn.prepare_cached("DELETE FROM data")?;
            stmt.execute([])?;
            local.cache.clear();
            Ok(())
        })
    } else {
        with_session(host, |mem| {
            mem.clear();
            Ok(())
        })
    }
}
fn len(host: &ExtensionHostData, persistent: bool) -> Result<usize, WebStorageError> {
    if persistent {
        with_local(host, |local| Ok(local.cache.entries.len()))
    } else {
        with_session(host, |mem| Ok(mem.entries.len()))
    }
}
fn key_at(
    host: &ExtensionHostData,
    persistent: bool,
    index: usize,
) -> Result<Option<Vec<u8>>, WebStorageError> {
    if persistent {
        with_local(host, |local| {
            Ok(local.cache.entries.get(index).map(|(k, _)| k.clone()))
        })
    } else {
        with_session(host, |mem| {
            Ok(mem.entries.get(index).map(|(k, _)| k.clone()))
        })
    }
}
fn keys(host: &ExtensionHostData, persistent: bool) -> Result<Vec<Vec<u8>>, WebStorageError> {
    if persistent {
        with_local(host, |local| Ok(local.cache.keys()))
    } else {
        with_session(host, |mem| Ok(mem.keys()))
    }
}
fn host(agent: &Agent) -> &ExtensionHostData {
    agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap()
}
fn dom_string<'gc>(
    agent: &mut Agent,
    value: Value<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Vec<u8>> {
    let text = value.to_string(agent, gc.reborrow()).unbind()?;
    Ok(text
        .as_wtf8(agent)
        .to_ill_formed_utf16()
        .flat_map(u16::to_le_bytes)
        .collect())
}
fn js_string(agent: &mut Agent, bytes: &[u8], gc: &GcScope<'_, '_>) -> Value<'static> {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    Value::from(JsString::from_wtf8_buf(
        agent,
        Wtf8Buf::from_ill_formed_utf16(&units),
        gc.nogc(),
    ))
    .unbind()
}
fn db_error(agent: &mut Agent, error: WebStorageError, gc: &mut GcScope<'_, '_>) -> JsError {
    if matches!(error, WebStorageError::StorageExceeded) {
        let global = agent.current_global_object(gc.nogc()).unbind();
        let key = PropertyKey::from_static_str(agent, "DOMException", gc.nogc()).unbind();
        if let Ok(value) = global
            .internal_get(agent, key, Value::from(global), gc.reborrow())
            .unbind()
            && let Ok(constructor) = Function::try_from(value)
        {
            let constructor = constructor.scope(agent, gc.nogc());
            let mut args = [
                Value::from_static_str(agent, "Storage quota exceeded", gc.nogc()).unbind(),
                Value::from_static_str(agent, "QuotaExceededError", gc.nogc()).unbind(),
            ];
            let ctor = constructor.get(agent);
            if let Ok(object) = ctor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut args),
                    ctor,
                    gc.reborrow(),
                )
                .unbind()
            {
                return JsError::value(Value::from(object));
            }
        }
    }
    JsError::error(error.to_string())
}
fn result<'gc, T>(
    agent: &mut Agent,
    result: Result<T, WebStorageError>,
    gc: &mut GcScope<'gc, '_>,
) -> JsResult<'gc, T> {
    result.map_err(|error| {
        db_error(agent, error, gc)
            .throw(agent, gc.reborrow())
            .unbind()
    })
}
fn persistent(agent: &Agent, value: Value, gc: &GcScope<'_, '_>) -> Option<bool> {
    if let Ok(object) = EmbedderObject::try_from(value)
        && let Some(storage) = object.data::<Storage>(agent)
    {
        return Some(storage.persistent);
    }
    let storage = host(agent).storage.borrow();
    let instances = storage.get::<StorageInstances>()?;
    if instances
        .local
        .as_ref()
        .is_some_and(|root| root.get(agent, gc.nogc()) == value)
    {
        return Some(true);
    }
    if instances
        .session
        .as_ref()
        .is_some_and(|root| root.get(agent, gc.nogc()) == value)
    {
        return Some(false);
    }
    None
}
fn brand<'gc>(agent: &mut Agent, value: Value, gc: &mut GcScope<'gc, '_>) -> JsResult<'gc, bool> {
    persistent(agent, value, gc).ok_or_else(|| {
        JsError::type_error("Illegal Storage receiver")
            .throw(agent, gc.reborrow())
            .unbind()
    })
}
fn backing(agent: &mut Agent, object: EmbedderObject) -> OrdinaryObject<'static> {
    object.get_or_create_backing_object(agent)
}
fn key_bytes(agent: &mut Agent, key: PropertyKey, gc: &GcScope<'_, '_>) -> Option<Vec<u8>> {
    if matches!(key, PropertyKey::Symbol(_)) {
        return None;
    }
    let value = Value::from(key.convert_to_value(agent, gc.nogc())).unbind();
    let text = JsString::try_from(value).unwrap();
    Some(
        text.as_wtf8(agent)
            .to_ill_formed_utf16()
            .flat_map(u16::to_le_bytes)
            .collect(),
    )
}
fn native_get_own<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    key: PropertyKey<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Option<PropertyDescriptor<'gc>>> {
    let object = object.scope(agent, gc.nogc());
    let key = key.scope(agent, gc.nogc());
    let ordinary = backing(agent, object.get(agent));
    let own = ordinary
        .internal_get_own_property(agent, key.get(agent), gc.reborrow())
        .unbind()?;
    if own.is_some() || matches!(key.get(agent), PropertyKey::Symbol(_)) {
        return Ok(own.bind(gc.into_nogc()));
    }
    let ordinary = backing(agent, object.get(agent));
    if ordinary
        .internal_has_property(agent, key.get(agent), gc.reborrow())
        .unbind()?
    {
        return Ok(None);
    }
    let bytes = key_bytes(agent, key.get(agent), &gc).unwrap();
    let persistent = object.get(agent).data::<Storage>(agent).unwrap().persistent;
    let found = get(host(agent), persistent, &bytes);
    let Some(bytes) = result(agent, found, &mut gc)? else {
        return Ok(None);
    };
    let value = js_string(agent, &bytes, &gc);
    Ok(Some(PropertyDescriptor {
        value: Some(value.bind(gc.into_nogc())),
        writable: Some(true),
        enumerable: Some(true),
        configurable: Some(true),
        ..Default::default()
    }))
}
fn native_define<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    key: PropertyKey<'static>,
    descriptor: PropertyDescriptor<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, bool> {
    let object = object.scope(agent, gc.nogc());
    if let Some(key) = key_bytes(agent, key, &gc) {
        if descriptor.get.is_some()
            || descriptor.set.is_some()
            || descriptor.value.is_none() && descriptor.writable.is_none()
        {
            return Ok(false);
        }
        let persistent = object.get(agent).data::<Storage>(agent).unwrap().persistent;
        let value = dom_string(
            agent,
            descriptor.value.unwrap_or(Value::Undefined),
            gc.reborrow(),
        )
        .unbind()?;
        let written = set(host(agent), persistent, &key, &value);
        result(agent, written, &mut gc)?;
        Ok(true)
    } else {
        backing(agent, object.get(agent)).internal_define_own_property(agent, key, descriptor, gc)
    }
}
fn native_get<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    key: PropertyKey<'static>,
    receiver: Value<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let object = object.scope(agent, gc.nogc());
    let key = key.scope(agent, gc.nogc());
    let receiver = receiver.scope(agent, gc.nogc());
    if let Some(descriptor) =
        native_get_own(agent, object.get(agent), key.get(agent), gc.reborrow()).unbind()?
    {
        if let Some(value) = descriptor.value {
            return Ok(value.bind(gc.into_nogc()));
        }
        return if let Some(Some(getter)) = descriptor.get {
            call_function(agent, getter, receiver.get(agent), None, gc)
        } else {
            Ok(Value::Undefined)
        };
    }
    let prototype = object
        .get(agent)
        .internal_get_prototype_of(agent, gc.reborrow())
        .unbind()?;
    match prototype {
        Some(prototype) => prototype.internal_get(agent, key.get(agent), receiver.get(agent), gc),
        None => Ok(Value::Undefined),
    }
}
fn native_set<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    key: PropertyKey<'static>,
    value: Value<'static>,
    receiver: Value<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, bool> {
    let object = object.scope(agent, gc.nogc());
    if receiver == Value::from(object.get(agent))
        && let Some(key) = key_bytes(agent, key, &gc)
    {
        let persistent = object.get(agent).data::<Storage>(agent).unwrap().persistent;
        let value = dom_string(agent, value, gc.reborrow()).unbind()?;
        let written = set(host(agent), persistent, &key, &value);
        result(agent, written, &mut gc)?;
        return Ok(true);
    }
    backing(agent, object.get(agent)).internal_set(agent, key, value, receiver, gc)
}
fn native_has<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    key: PropertyKey<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, bool> {
    let object = object.scope(agent, gc.nogc());
    let key = key.scope(agent, gc.nogc());
    if native_get_own(agent, object.get(agent), key.get(agent), gc.reborrow())
        .unbind()?
        .is_some()
    {
        return Ok(true);
    }
    let prototype = object
        .get(agent)
        .internal_get_prototype_of(agent, gc.reborrow())
        .unbind()?;
    match prototype {
        Some(prototype) => prototype.internal_has_property(agent, key.get(agent), gc),
        None => Ok(false),
    }
}
fn native_delete<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    key: PropertyKey<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, bool> {
    let object = object.scope(agent, gc.nogc());
    let key = key.scope(agent, gc.nogc());
    if let Some(bytes) = key_bytes(agent, key.get(agent), &gc) {
        let ordinary = backing(agent, object.get(agent));
        if !ordinary
            .internal_has_property(agent, key.get(agent), gc.reborrow())
            .unbind()?
        {
            let persistent = object.get(agent).data::<Storage>(agent).unwrap().persistent;
            let removed = remove(host(agent), persistent, &bytes);
            result(agent, removed, &mut gc)?;
            return Ok(true);
        }
    }
    backing(agent, object.get(agent)).internal_delete(agent, key.get(agent), gc)
}
fn native_keys<'gc>(
    agent: &mut Agent,
    object: EmbedderObject<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Vec<PropertyKey<'gc>>> {
    let object = object.scope(agent, gc.nogc());
    let persistent = object.get(agent).data::<Storage>(agent).unwrap().persistent;
    let stored = keys(host(agent), persistent);
    let stored = result(agent, stored, &mut gc)?;
    let mut roots = Vec::new();
    for bytes in stored {
        let value = js_string(agent, &bytes, &gc);
        let root = value.scope(agent, gc.nogc());
        let key = PropertyKey::from(JsString::try_from(value).unwrap());
        if !backing(agent, object.get(agent))
            .internal_has_property(agent, key, gc.reborrow())
            .unbind()?
        {
            roots.push(root);
        }
    }
    let ordinary_keys = backing(agent, object.get(agent))
        .internal_own_property_keys(agent, gc.reborrow())
        .unbind()?;
    let mut output = Vec::new();
    for root in roots {
        let value = root.get(agent);
        output.push(PropertyKey::from(JsString::try_from(value).unwrap()).bind(gc.nogc()));
    }
    output.extend(ordinary_keys.bind(gc.nogc()));
    Ok(output.unbind().bind(gc.into_nogc()))
}
fn native_prevent<'gc>(
    _agent: &mut Agent,
    _object: EmbedderObject<'static>,
    _gc: GcScope<'gc, '_>,
) -> JsResult<'gc, bool> {
    Ok(false)
}
static STORAGE_METHODS: EmbedderObjectMethods = EmbedderObjectMethods {
    get_own_property: Some(native_get_own),
    define_own_property: Some(native_define),
    has_property: Some(native_has),
    get: Some(native_get),
    set: Some(native_set),
    delete: Some(native_delete),
    own_property_keys: Some(native_keys),
    prevent_extensions: Some(native_prevent),
};
fn create_storage(
    agent: &mut Agent,
    persistent: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let object = Storage { persistent }.into_embedder_object(agent, gc);
    object.set_internal_methods(agent, &STORAGE_METHODS);
    Ok(Value::from(object))
}
fn global_storage<'gc>(
    agent: &mut Agent,
    persistent: bool,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if let Some(instances) = host(agent).storage.borrow().get::<StorageInstances>()
        && let Some(root) = if persistent {
            &instances.local
        } else {
            &instances.session
        }
    {
        return Ok(root.get(agent, gc.into_nogc()));
    }
    let value = create_storage(agent, persistent, &mut gc)
        .map_err(|error| error.throw(agent, gc.reborrow()).unbind())?;
    let root = Global::new(agent, value);
    let mut storage = host(agent).storage.borrow_mut();
    if storage.get::<StorageInstances>().is_none() {
        storage.insert(StorageInstances {
            local: None,
            session: None,
        });
    }
    let instances = storage.get_mut::<StorageInstances>().unwrap();
    if persistent {
        instances.local = Some(root);
    } else {
        instances.session = Some(root);
    }
    Ok(value.bind(gc.into_nogc()))
}
fn local_getter<'gc>(
    agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    global_storage(agent, true, gc)
}
fn session_getter<'gc>(
    agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    global_storage(agent, false, gc)
}
pub use local_storage_module::Storage;
#[native_module("andromeda:local-storage")]
pub mod local_storage_module {
    use super::*;
    #[derive(Clone)]
    pub struct Storage {
        pub(super) persistent: bool,
    }
    #[native_class]
    #[js(webidl)]
    impl Storage {
        #[getter]
        pub fn length(
            agent: &mut Agent,
            this: Value<'static>,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<f64, JsError> {
            let persistent =
                brand(agent, this, gc).map_err(|error| JsError::value(error.value().unbind()))?;
            len(host(agent), persistent)
                .map(|count| count as f64)
                .map_err(|error| db_error(agent, error, gc))
        }
        #[js(instance, required = 1, ts_return = "string | null")]
        pub fn key(
            agent: &mut Agent,
            this: Value<'static>,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "number")] index: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let persistent =
                brand(agent, this, gc).map_err(|error| JsError::value(error.value().unbind()))?;
            let index = index
                .to_uint32(agent, gc.reborrow())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?
                as usize;
            let found = key_at(host(agent), persistent, index)
                .map_err(|error| db_error(agent, error, gc))?;
            Ok(found.map_or(Value::Null, |key| js_string(agent, &key, gc)))
        }
        #[js(instance, name = "getItem", required = 1, ts_return = "string | null")]
        pub fn get_item(
            agent: &mut Agent,
            this: Value<'static>,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "string")] key: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let persistent =
                brand(agent, this, gc).map_err(|error| JsError::value(error.value().unbind()))?;
            let key = dom_string(agent, key, gc.reborrow())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?;
            let value =
                get(host(agent), persistent, &key).map_err(|error| db_error(agent, error, gc))?;
            Ok(value.map_or(Value::Null, |value| js_string(agent, &value, gc)))
        }
        #[js(instance, name = "setItem", required = 2)]
        pub fn set_item(
            agent: &mut Agent,
            this: Value<'static>,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "string")] key: Value<'static>,
            #[js(ts_type = "string")] value: Value<'static>,
        ) -> Result<(), JsError> {
            let persistent =
                brand(agent, this, gc).map_err(|error| JsError::value(error.value().unbind()))?;
            let value = value.scope(agent, gc.nogc());
            let key = dom_string(agent, key, gc.reborrow())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?;
            let value = dom_string(agent, value.get(agent), gc.reborrow())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?;
            set(host(agent), persistent, &key, &value).map_err(|error| db_error(agent, error, gc))
        }
        #[js(instance, name = "removeItem", required = 1)]
        pub fn remove_item(
            agent: &mut Agent,
            this: Value<'static>,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "string")] key: Value<'static>,
        ) -> Result<(), JsError> {
            let persistent =
                brand(agent, this, gc).map_err(|error| JsError::value(error.value().unbind()))?;
            let key = dom_string(agent, key, gc.reborrow())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?;
            remove(host(agent), persistent, &key).map_err(|error| db_error(agent, error, gc))
        }
        #[js(instance)]
        pub fn clear(
            agent: &mut Agent,
            this: Value<'static>,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<(), JsError> {
            let persistent =
                brand(agent, this, gc).map_err(|error| JsError::value(error.value().unbind()))?;
            clear_all(host(agent), persistent).map_err(|error| db_error(agent, error, gc))
        }
    }
}
fn init(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let exports = local_storage_module::init_native_module(agent, gc)?;
    let global = agent
        .current_global_object(gc.nogc())
        .unbind()
        .scope(agent, gc.nogc());
    let constructor = exports
        .iter()
        .find(|(name, _)| *name == "Storage")
        .unwrap()
        .1;
    define_value_property(agent, global.get(agent), "Storage", constructor, false, gc)?;
    define_accessor(
        agent,
        global.get(agent),
        "localStorage",
        Some(local_getter),
        None,
        gc,
    )?;
    define_accessor(
        agent,
        global.get(agent),
        "sessionStorage",
        Some(session_getter),
        None,
        gc,
    )?;
    for name in ["localStorage", "sessionStorage"] {
        let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
        global
            .get(agent)
            .internal_define_own_property(
                agent,
                key,
                PropertyDescriptor {
                    enumerable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            )
            .unbind()
            .map_err(|_| {
                andromeda_core::RuntimeError::extension_error(
                    "local-storage",
                    "Could not expose storage getter",
                )
                .boxed()
            })?;
    }
    Ok(exports)
}
#[derive(Default)]
pub struct LocalStorageExt;
impl LocalStorageExt {
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:local-storage",
            dependencies: &[],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const { &[ExtensionModule::native("andromeda:local-storage", init)] },
        }
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn syncs_generated_dts() {
        std::fs::write(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts"),
            crate::local_storage_module::DTS,
        )
        .unwrap();
    }
}
