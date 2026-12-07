// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{collections::HashMap, sync::Mutex, time::Duration};

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, ExtensionOp, RuntimeResult};
use andromeda_native::{
    FromJsValue, JsError, NativeClass, define_accessor, define_value_property, native_class,
    native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, Behaviour, BuiltinFunctionArgs, EmbedderObject, Function,
        InternalMethods, JsResult, Object, OrdinaryObject, Promise, PromiseCapability, PropertyKey,
        Value, bound_function_create, call_function, create_builtin_function, perform_promise_then,
        uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Global, Scopable},
    heap::WellKnownSymbols,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use wtf8::Wtf8Buf;

type Headers = Vec<(String, String)>;
#[derive(Clone, Serialize, Deserialize)]
struct CachedRequest {
    url: String,
    method: String,
    headers: Headers,
}
#[derive(Clone, Serialize, Deserialize)]
struct CachedResponse {
    status: u16,
    status_text: String,
    headers: Headers,
    #[serde(default, skip_serializing)]
    body: Option<Vec<u8>>,
    url: String,
    response_type: String,
    #[serde(default)]
    url_list: Vec<String>,
}
struct CacheDatabase(Connection);
struct GlobalCachesSlot(Global<Value<'static>>);
#[derive(Default)]
struct FetchBridges(HashMap<String, Global<Value<'static>>>);
fn register_fetch_bridge<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let value = args.get(1).scope(agent, gc.nogc());
    let key = args
        .get(0)
        .to_string(agent, gc.reborrow())
        .unbind()?
        .to_string_lossy(agent)
        .into_owned();
    let value = value.get(agent);
    if Function::try_from(value).is_err() {
        return Err(agent.throw_exception_with_static_message(
            nova_vm::ecmascript::ExceptionType::TypeError,
            "Cache bridge must be callable",
            gc.into_nogc(),
        ));
    }
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let mut storage = host.storage.borrow_mut();
    if storage.get::<FetchBridges>().is_none() {
        storage.insert(FetchBridges::default());
    }
    storage
        .get_mut::<FetchBridges>()
        .unwrap()
        .0
        .entry(key)
        .or_insert_with(|| Global::new(agent, value));
    Ok(Value::Undefined)
}
fn bridge(
    agent: &mut Agent,
    group: &'static str,
    args: &mut [Value<'static>],
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let callback = {
        let host = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        host.storage
            .borrow()
            .get::<FetchBridges>()
            .and_then(|bridges| bridges.0.get(group))
            .map(|root| root.get(agent, gc.nogc()))
    }
    .ok_or_else(|| JsError::type_error("The Fetch extension is required for Cache operations"))?;
    call(agent, callback, Value::Undefined, args, gc)
}

static CACHE_DB_INIT_LOCK: Mutex<()> = Mutex::new(());

fn database<T>(
    agent: &Agent,
    operation: impl FnOnce(&mut Connection) -> Result<T, JsError>,
) -> Result<T, JsError> {
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    if host.storage.borrow().get::<CacheDatabase>().is_none() {
        let _init_guard = CACHE_DB_INIT_LOCK.lock().unwrap();
        let dir = andromeda_native::storage_directory()
            .map_err(|error| JsError::error(error.to_string()))?;
        std::fs::create_dir_all(&dir).map_err(|error| JsError::error(error.to_string()))?;
        let conn = Connection::open(dir.join("cache_storage.db")).map_err(sql_error)?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(sql_error)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
            PRAGMA temp_store=MEMORY;
            PRAGMA cache_size=-4000;
            CREATE TABLE IF NOT EXISTS cache_objects_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT);
            CREATE TABLE IF NOT EXISTS cache_names_v2 (name BLOB PRIMARY KEY, cache_id INTEGER UNIQUE NOT NULL);
            CREATE TABLE IF NOT EXISTS cache_entries_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT, cache_id INTEGER NOT NULL, request TEXT NOT NULL, response TEXT NOT NULL, body BLOB);
            CREATE INDEX IF NOT EXISTS cache_entries_v2_cache ON cache_entries_v2(cache_id);",
        )
        .map_err(sql_error)?;
        let has_body: bool = {
            let mut stmt = conn
                .prepare("SELECT 1 FROM pragma_table_info('cache_entries_v2') WHERE name = 'body'")
                .map_err(sql_error)?;
            stmt.exists([]).map_err(sql_error)?
        };
        if !has_body {
            let _ = conn.execute("ALTER TABLE cache_entries_v2 ADD COLUMN body BLOB", []);
        }
        host.storage.borrow_mut().insert(CacheDatabase(conn));
    }
    let mut storage = host.storage.borrow_mut();
    operation(&mut storage.get_mut::<CacheDatabase>().unwrap().0)
}
fn sql_error(error: rusqlite::Error) -> JsError {
    JsError::error(error.to_string())
}
fn get(
    agent: &mut Agent,
    object: Object<'static>,
    key: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let key = PropertyKey::from_static_str(agent, key, gc.nogc()).unbind();
    object
        .internal_get(agent, key, Value::from(object), gc.reborrow())
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))
}
fn property(
    agent: &mut Agent,
    object: Object<'static>,
    key: u32,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    object
        .internal_get(
            agent,
            PropertyKey::from(key),
            Value::from(object),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))
}
fn dom_string(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<u8>, JsError> {
    value
        .to_string(agent, gc.reborrow())
        .unbind()
        .map(|s| {
            s.as_wtf8(agent)
                .to_ill_formed_utf16()
                .flat_map(u16::to_le_bytes)
                .collect()
        })
        .map_err(|error| JsError::value(error.value().unbind()))
}
fn js_name(agent: &mut Agent, bytes: &[u8], gc: &GcScope<'_, '_>) -> Value<'static> {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    Value::from(nova_vm::ecmascript::String::from_wtf8_buf(
        agent,
        Wtf8Buf::from_ill_formed_utf16(&units),
        gc.nogc(),
    ))
    .unbind()
}
fn text(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, JsError> {
    value
        .to_string(agent, gc.reborrow())
        .unbind()
        .map(|s| s.to_string_lossy(agent).into_owned())
        .map_err(|error| JsError::value(error.value().unbind()))
}
fn call(
    agent: &mut Agent,
    function: Value<'static>,
    receiver: Value<'static>,
    args: &mut [Value<'static>],
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let function = Function::try_from(function)
        .map_err(|_| JsError::type_error("Expected a callable function"))?;
    call_function(
        agent,
        function,
        receiver,
        Some(ArgumentsList::from_mut_slice(args)),
        gc.reborrow(),
    )
    .unbind()
    .map_err(|error| JsError::value(error.value().unbind()))
}

fn global(
    agent: &mut Agent,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let object = agent.current_global_object(gc.nogc()).unbind();
    get(agent, object, name, gc)
}
fn construct(
    agent: &mut Agent,
    name: &'static str,
    args: &mut [Value<'static>],
    gc: &mut GcScope<'_, '_>,
) -> Result<Object<'static>, JsError> {
    let constructor = global(agent, name, gc)?;
    let constructor = Function::try_from(constructor)
        .map_err(|_| JsError::type_error(format!("{name} is unavailable")))?;
    constructor
        .internal_construct(
            agent,
            ArgumentsList::from_mut_slice(args),
            constructor,
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))
}
fn define(
    agent: &mut Agent,
    object: Object<'static>,
    name: &'static str,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(), JsError> {
    define_value_property(agent, object, name, value, true, gc)
        .map_err(|error| JsError::error(error.to_string()))
}
fn promise_result(
    agent: &mut Agent,
    result: Result<Value<'static>, JsError>,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = cap.promise().scope(agent, gc.nogc());
    match result {
        Ok(value) => cap.resolve(agent, value, gc.reborrow()),
        Err(error) => {
            let reason = error.throw(agent, gc.reborrow()).unbind().value().unbind();
            cap.reject(agent, reason, gc.nogc());
        }
    }
    Value::Promise(promise.get(agent))
}
fn dom_error(
    agent: &mut Agent,
    name: &'static str,
    message: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> JsError {
    let name = Value::from_static_str(agent, name, gc.nogc()).unbind();
    let message = Value::from_static_str(agent, message, gc.nogc()).unbind();
    match construct(agent, "DOMException", &mut [message, name], gc) {
        Ok(value) => JsError::value(Value::from(value)),
        Err(error) => error,
    }
}
fn iterator(
    agent: &mut Agent,
    value: Value<'static>,
    mut consume: impl FnMut(&mut Agent, Value<'static>, &mut GcScope<'_, '_>) -> Result<(), JsError>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(), JsError> {
    let receiver = Object::try_from(value)
        .map_err(|_| JsError::type_error("Expected an iterable object"))?
        .scope(agent, gc.nogc());
    let function = receiver
        .get(agent)
        .internal_get(
            agent,
            PropertyKey::Symbol(WellKnownSymbols::Iterator.into()),
            Value::from(receiver.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?;
    let result = call(
        agent,
        function,
        Value::from(receiver.get(agent)),
        &mut [],
        gc,
    )?;
    let iter = Object::try_from(result)
        .map_err(|_| JsError::type_error("Iterator must be an object"))?
        .scope(agent, gc.nogc());
    let next = get(agent, iter.get(agent), "next", gc)?.scope(agent, gc.nogc());
    loop {
        let result = call(
            agent,
            next.get(agent),
            Value::from(iter.get(agent)),
            &mut [],
            gc,
        )?;
        let result = Object::try_from(result)
            .map_err(|_| JsError::type_error("Iterator result must be an object"))?
            .scope(agent, gc.nogc());
        let done = get(agent, result.get(agent), "done", gc)?;
        if bool::from_js(agent, done, gc.reborrow()).unwrap() {
            break;
        }
        let value = get(agent, result.get(agent), "value", gc)?;
        if let Err(error) = consume(agent, value, gc) {
            if let Ok(close) = get(agent, iter.get(agent), "return", gc)
                && !close.is_undefined()
            {
                let _ = call(agent, close, Value::from(iter.get(agent)), &mut [], gc);
            }
            return Err(error);
        }
    }
    Ok(())
}
fn headers(
    agent: &mut Agent,
    object: Object<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Headers, JsError> {
    let value = get(agent, object, "headers", gc)?;
    let array = Object::try_from(value)
        .map_err(|_| JsError::type_error("Invalid header snapshot"))?
        .scope(agent, gc.nogc());
    let length = get(agent, array.get(agent), "length", gc)?
        .to_number(agent, gc.reborrow())
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?
        .into_f64(agent) as u32;
    let mut out = Vec::new();
    for i in 0..length {
        let pair = property(agent, array.get(agent), i, gc)?;
        let pair = Object::try_from(pair)
            .map_err(|_| JsError::type_error("Invalid header snapshot entry"))?
            .scope(agent, gc.nogc());
        let name = property(agent, pair.get(agent), 0, gc)?;
        let name = text(agent, name, gc)?.to_ascii_lowercase();
        let value = property(agent, pair.get(agent), 1, gc)?;
        out.push((name, text(agent, value, gc)?));
    }
    Ok(out)
}
fn header(headers: &Headers, name: &str) -> Option<String> {
    let items: Vec<&str> = headers
        .iter()
        .filter(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
        .collect();
    if items.is_empty() {
        None
    } else {
        Some(items.join(", "))
    }
}
fn request(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(Object<'static>, CachedRequest), JsError> {
    let action = Value::from_static_str(agent, "new", gc.nogc()).unbind();
    let req = bridge(agent, "request", &mut [action, value], gc)?;
    let req = Object::try_from(req)
        .map_err(|_| JsError::type_error("Invalid Request"))?
        .scope(agent, gc.nogc());
    let action = Value::from_static_str(agent, "snapshot", gc.nogc()).unbind();
    let info = bridge(
        agent,
        "request",
        &mut [action, Value::from(req.get(agent))],
        gc,
    )?;
    let info = Object::try_from(info)
        .map_err(|_| JsError::type_error("Invalid Request snapshot"))?
        .scope(agent, gc.nogc());
    let url_value = get(agent, info.get(agent), "url", gc)?;
    let mut url = url::Url::parse(&text(agent, url_value, gc)?)
        .map_err(|_| JsError::type_error("Invalid request URL"))?;
    url.set_fragment(None);
    let method = get(agent, info.get(agent), "method", gc)?;
    let method = text(agent, method, gc)?;
    let headers = headers(agent, info.get(agent), gc)?;
    Ok((
        req.get(agent),
        CachedRequest {
            url: url.to_string(),
            method,
            headers,
        },
    ))
}
#[derive(Default)]
struct MatchOptions {
    ignore_search: bool,
    ignore_method: bool,
    ignore_vary: bool,
    cache_name: Option<Vec<u8>>,
}
fn options(
    agent: &mut Agent,
    value: Option<Value<'static>>,
    include_name: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<MatchOptions, JsError> {
    let mut out = MatchOptions::default();
    if let Some(value) = value
        && !value.is_undefined()
        && !value.is_null()
    {
        let object = Object::try_from(value)
            .map_err(|_| JsError::type_error("Cache options must be a dictionary"))?
            .scope(agent, gc.nogc());
        if include_name {
            let cache_name = get(agent, object.get(agent), "cacheName", gc)?;
            if !cache_name.is_undefined() {
                out.cache_name = Some(dom_string(agent, cache_name, gc)?);
            }
        }
        for key in ["ignoreMethod", "ignoreSearch", "ignoreVary"] {
            let value = get(agent, object.get(agent), key, gc)?;
            let value = bool::from_js(agent, value, gc.reborrow()).unwrap();
            match key {
                "ignoreMethod" => out.ignore_method = value,
                "ignoreSearch" => out.ignore_search = value,
                _ => out.ignore_vary = value,
            }
        }
    }
    Ok(out)
}
fn matches(
    stored: &CachedRequest,
    response: &CachedResponse,
    query: &CachedRequest,
    options: &MatchOptions,
) -> bool {
    if !options.ignore_method && query.method != "GET" {
        return false;
    }
    let same_url = if options.ignore_search {
        stored.url.split('?').next() == query.url.split('?').next()
    } else {
        stored.url == query.url
    };
    if !same_url {
        return false;
    }
    if !options.ignore_vary
        && let Some(vary) = header(&response.headers, "vary")
    {
        for name in vary.split(',').map(str::trim) {
            if name == "*" || header(&stored.headers, name) != header(&query.headers, name) {
                return false;
            }
        }
    }
    true
}
fn entries(
    conn: &Connection,
    id: i64,
) -> Result<Vec<(i64, CachedRequest, CachedResponse)>, JsError> {
    let mut query = conn
        .prepare_cached(
            "SELECT id, request, response, body FROM cache_entries_v2 WHERE cache_id = ? ORDER BY id",
        )
        .map_err(sql_error)?;
    let mut rows = query.query(params![id]).map_err(sql_error)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(sql_error)? {
        let request: String = row.get(1).map_err(sql_error)?;
        let response: String = row.get(2).map_err(sql_error)?;
        let body: Option<Vec<u8>> = row.get(3).map_err(sql_error)?;
        let mut parsed_response: CachedResponse =
            serde_json::from_str(&response).map_err(|e| JsError::error(e.to_string()))?;
        if body.is_some() {
            parsed_response.body = body;
        }
        out.push((
            row.get(0).map_err(sql_error)?,
            serde_json::from_str(&request).map_err(|e| JsError::error(e.to_string()))?,
            parsed_response,
        ));
    }
    Ok(out)
}
fn header_array(agent: &mut Agent, values: &Headers, gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let mut pairs = Vec::new();
    for (key, value) in values {
        let key = Value::from_string(agent, key.clone(), gc.nogc()).unbind();
        let value = Value::from_string(agent, value.clone(), gc.nogc()).unbind();
        pairs.push(Value::from(
            Array::from_slice(agent, &[key, value], gc.nogc()).unbind(),
        ));
    }
    Value::from(Array::from_slice(agent, &pairs, gc.nogc()).unbind())
}
fn response_value(
    agent: &mut Agent,
    cached: &CachedResponse,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let init = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind())
        .scope(agent, gc.nogc());
    let status = Value::from_f64(agent, cached.status as f64, gc.nogc()).unbind();
    define(agent, init.get(agent), "status", status, gc)?;
    let status_text = Value::from_string(agent, cached.status_text.clone(), gc.nogc()).unbind();
    define(agent, init.get(agent), "statusText", status_text, gc)?;
    let url = Value::from_string(agent, cached.url.clone(), gc.nogc()).unbind();
    define(agent, init.get(agent), "url", url, gc)?;
    let kind = Value::from_string(agent, cached.response_type.clone(), gc.nogc()).unbind();
    define(agent, init.get(agent), "type", kind, gc)?;
    let headers = header_array(agent, &cached.headers, gc);
    define(agent, init.get(agent), "headers", headers, gc)?;
    let list: Vec<Value<'static>> = cached
        .url_list
        .iter()
        .map(|url| Value::from_string(agent, url.clone(), gc.nogc()).unbind())
        .collect();
    let urls = Value::from(Array::from_slice(agent, &list, gc.nogc()).unbind());
    define(agent, init.get(agent), "urlList", urls, gc)?;
    let body = match &cached.body {
        Some(bytes) => Value::from(
            uint8_array_from_slice(agent, bytes, gc.nogc())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?,
        ),
        None => Value::Null,
    };
    let action = Value::from_static_str(agent, "restore", gc.nogc()).unbind();
    bridge(
        agent,
        "response",
        &mut [action, Value::from(init.get(agent)), body],
        gc,
    )
}
fn request_value(
    agent: &mut Agent,
    cached: &CachedRequest,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let init = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind())
        .scope(agent, gc.nogc());
    let headers = header_array(agent, &cached.headers, gc);
    define(agent, init.get(agent), "headers", headers, gc)?;
    let url = Value::from_string(agent, cached.url.clone(), gc.nogc()).unbind();
    define(agent, init.get(agent), "url", url, gc)?;
    let action = Value::from_static_str(agent, "restore", gc.nogc()).unbind();
    bridge(
        agent,
        "request",
        &mut [action, Value::from(init.get(agent))],
        gc,
    )
}
fn validate_request(request: &CachedRequest) -> Result<(), JsError> {
    if request.method != "GET" {
        return Err(JsError::type_error("Cache stores only GET requests"));
    }
    if !request.url.starts_with("http://") && !request.url.starts_with("https://") {
        return Err(JsError::type_error(
            "Cache stores only HTTP and HTTPS requests",
        ));
    }
    Ok(())
}
fn response_info(
    agent: &mut Agent,
    value: Value<'static>,
    successful: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<CachedResponse, JsError> {
    let object = value.scope(agent, gc.nogc());
    let action = Value::from_static_str(agent, "snapshot", gc.nogc()).unbind();
    let info = bridge(agent, "response", &mut [action, object.get(agent)], gc)?;
    let info = Object::try_from(info)
        .map_err(|_| JsError::type_error("Invalid Response snapshot"))?
        .scope(agent, gc.nogc());
    let status = get(agent, info.get(agent), "status", gc)?
        .to_number(agent, gc.reborrow())
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?
        .into_f64(agent) as u16;
    if status == 206 || successful && !(200..=299).contains(&status) {
        return Err(JsError::type_error("The response cannot be cached"));
    }
    let headers = headers(agent, info.get(agent), gc)?;
    if header(&headers, "vary").is_some_and(|value| value.split(',').any(|name| name.trim() == "*"))
    {
        return Err(JsError::type_error("Vary wildcard cannot be cached"));
    }
    let action = Value::from_static_str(agent, "state", gc.nogc()).unbind();
    let state = bridge(agent, "body", &mut [action, object.get(agent)], gc)?;
    let state = Object::try_from(state)
        .map_err(|_| JsError::type_error("Invalid body snapshot"))?
        .scope(agent, gc.nogc());
    let used = get(agent, state.get(agent), "used", gc)?;
    if bool::from_js(agent, used, gc.reborrow()).unwrap() {
        return Err(JsError::type_error(
            "Response body is already used or locked",
        ));
    }
    let body = get(agent, state.get(agent), "hasBody", gc)?;
    let body = if bool::from_js(agent, body, gc.reborrow()).unwrap() {
        Some(Vec::new())
    } else {
        None
    };
    let status_text = get(agent, info.get(agent), "statusText", gc)?;
    let status_text = text(agent, status_text, gc)?;
    let url = get(agent, info.get(agent), "url", gc)?;
    let url = text(agent, url, gc)?;
    let kind = get(agent, info.get(agent), "type", gc)?;
    let response_type = text(agent, kind, gc)?;
    let mut url_list = Vec::new();
    let list = get(agent, info.get(agent), "urlList", gc)?;
    let list = Object::try_from(list)
        .map_err(|_| JsError::type_error("Invalid Response URL list"))?
        .scope(agent, gc.nogc());
    let length = get(agent, list.get(agent), "length", gc)?
        .to_number(agent, gc.reborrow())
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?
        .into_f64(agent) as u32;
    for i in 0..length {
        let value = property(agent, list.get(agent), i, gc)?;
        url_list.push(text(agent, value, gc)?);
    }
    Ok(CachedResponse {
        status,
        status_text,
        headers,
        body,
        url,
        response_type,
        url_list,
    })
}
struct Batch {
    cache_id: i64,
    requests: Vec<CachedRequest>,
    responses: Vec<Option<CachedResponse>>,
    remaining: usize,
    settled: bool,
}
fn bound(
    agent: &mut Agent,
    job: EmbedderObject<'static>,
    phase: i64,
    index: usize,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let target: Function<'static> = create_builtin_function(
        agent,
        Behaviour::Regular(batch_callback),
        BuiltinFunctionArgs::new(1, "cacheOperation"),
        gc.nogc(),
    )
    .unbind()
    .into();
    let phase = Value::from_f64(agent, phase as f64, gc.nogc()).unbind();
    let index = Value::from_f64(agent, index as f64, gc.nogc()).unbind();
    bound_function_create(
        agent,
        target,
        Value::from(job),
        &[phase, index],
        gc.reborrow(),
    )
    .unbind()
    .map(Value::from)
    .map_err(|error| JsError::value(error.value().unbind()))
}
fn attach(
    agent: &mut Agent,
    job: EmbedderObject<'static>,
    index: usize,
    phase: i64,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(), JsError> {
    let job = job.scope(agent, gc.nogc());
    let promise = if let Value::Promise(promise) = value {
        promise.scope(agent, gc.nogc())
    } else {
        let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
        let promise = cap.promise().scope(agent, gc.nogc());
        cap.resolve(agent, value, gc.reborrow());
        promise
    };
    let good = bound(agent, job.get(agent), phase, index, gc)?.scope(agent, gc.nogc());
    let bad = bound(agent, job.get(agent), 0, index, gc)?;
    perform_promise_then(
        agent,
        promise.get(agent),
        good.get(agent),
        bad,
        None,
        gc.nogc(),
    );
    Ok(())
}
fn settle(
    agent: &mut Agent,
    job: EmbedderObject<'static>,
    result: Result<(), JsError>,
    gc: &mut GcScope<'_, '_>,
) {
    let state = job.data_mut::<Batch>(agent).unwrap();
    if state.settled {
        return;
    }
    state.settled = true;
    let count = state.requests.len();
    let failed = result.is_err();
    let promise = job.get_internal_value(agent, 0);
    let job = job.scope(agent, gc.nogc());
    if let Ok(promise) = Promise::try_from(promise) {
        let cap = PromiseCapability::from_promise(promise, false);
        match result {
            Ok(()) => cap.resolve(agent, Value::Undefined, gc.reborrow()),
            Err(error) => {
                let reason = error.throw(agent, gc.reborrow()).unbind().value().unbind();
                cap.reject(agent, reason, gc.nogc());
            }
        }
    }
    if failed {
        let controller = job.get(agent).get_internal_value(agent, count + 1);
        if !controller.is_undefined() {
            let action = Value::from_static_str(agent, "abort", gc.nogc()).unbind();
            let _ = bridge(agent, "fetch", &mut [action, controller], gc);
        }
    }
    for index in 0..count {
        let cleanup = job.get(agent).get_internal_value(agent, count + 2 + index);
        if !cleanup.is_undefined() {
            let _ = call(agent, cleanup, Value::Undefined, &mut [], gc);
        }
    }
    for slot in 0..=(count * 2 + 1) {
        job.get(agent)
            .set_internal_value(agent, slot, Value::Undefined);
    }
}
fn commit(
    agent: &mut Agent,
    job: EmbedderObject<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(), JsError> {
    let state = job.data::<Batch>(agent).unwrap();
    let requests = state.requests.clone();
    let responses: Vec<CachedResponse> = state
        .responses
        .iter()
        .map(|response| response.clone().unwrap())
        .collect();
    let id = state.cache_id;
    for current in 0..requests.len() {
        for previous in 0..current {
            if matches(
                &requests[previous],
                &responses[previous],
                &requests[current],
                &MatchOptions::default(),
            ) {
                return Err(dom_error(
                    agent,
                    "InvalidStateError",
                    "Duplicate matching requests in Cache.addAll",
                    gc,
                ));
            }
        }
    }
    database(agent, |conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        let mut existing = entries(&tx, id)?;
        for (request, response) in requests.iter().zip(&responses) {
            let mut remove = Vec::new();
            existing.retain(|(key, stored, response)| {
                if matches(stored, response, request, &MatchOptions::default()) {
                    remove.push(*key);
                    false
                } else {
                    true
                }
            });
            for key in remove {
                let mut del_stmt = tx
                    .prepare_cached("DELETE FROM cache_entries_v2 WHERE id = ?")
                    .map_err(sql_error)?;
                del_stmt.execute(params![key]).map_err(sql_error)?;
            }
            let request_json = serde_json::to_string(request)
                .map_err(|error| JsError::error(error.to_string()))?;
            let response_json = serde_json::to_string(response)
                .map_err(|error| JsError::error(error.to_string()))?;
            let mut ins_stmt = tx
                .prepare_cached(
                    "INSERT INTO cache_entries_v2 (cache_id, request, response, body) VALUES (?, ?, ?, ?)",
                )
                .map_err(sql_error)?;
            ins_stmt
                .execute(params![
                    id,
                    request_json,
                    response_json,
                    response.body.as_deref()
                ])
                .map_err(sql_error)?;
        }
        tx.commit().map_err(sql_error)
    })
}
fn consume_response(
    agent: &mut Agent,
    job: EmbedderObject<'static>,
    index: usize,
    response: Value<'static>,
    successful: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<(), JsError> {
    let job = job.scope(agent, gc.nogc());
    let response = response.scope(agent, gc.nogc());
    let info = response_info(agent, response.get(agent), successful, gc)?;
    let has_body = info.body.is_some();
    job.get(agent).data_mut::<Batch>(agent).unwrap().responses[index] = Some(info);
    if has_body {
        let action = Value::from_static_str(agent, "consume", gc.nogc()).unbind();
        let body = bridge(agent, "body", &mut [action, response.get(agent)], gc)?;
        attach(agent, job.get(agent), index, 2, body, gc)?;
    } else {
        let state = job.get(agent).data_mut::<Batch>(agent).unwrap();
        state.remaining -= 1;
        if state.remaining == 0 {
            let result = commit(agent, job.get(agent), gc);
            settle(agent, job.get(agent), result, gc);
        }
    }
    Ok(())
}
fn batch_callback<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let job = EmbedderObject::try_from(this)
        .unwrap()
        .scope(agent, gc.nogc());
    if job.get(agent).data::<Batch>(agent).unwrap().settled {
        return Ok(Value::Undefined);
    }
    let phase = args
        .get(0)
        .to_number(agent, gc.reborrow())
        .unbind()?
        .into_f64(agent) as i64;
    let index = args
        .get(1)
        .to_number(agent, gc.reborrow())
        .unbind()?
        .into_f64(agent) as usize;
    let value = args.get(2).unbind();
    let result = match phase {
        0 => Err(JsError::value(value)),
        1 => consume_response(agent, job.get(agent), index, value, true, &mut gc),
        _ => {
            let bytes = match value {
                Value::ArrayBuffer(buffer) if !buffer.is_detached(agent) => {
                    Some(buffer.as_slice(agent).to_vec())
                }
                _ => None,
            };
            if let Some(bytes) = bytes {
                let state = job.get(agent).data_mut::<Batch>(agent).unwrap();
                state.responses[index].as_mut().unwrap().body = Some(bytes);
                state.remaining -= 1;
                if state.remaining == 0 {
                    let result = commit(agent, job.get(agent), &mut gc);
                    settle(agent, job.get(agent), result, &mut gc);
                }
                Ok(())
            } else {
                Err(JsError::type_error(
                    "Response arrayBuffer returned invalid bytes",
                ))
            }
        }
    };
    if let Err(error) = result {
        settle(agent, job.get(agent), Err(error), &mut gc);
    }
    Ok(Value::Undefined)
}
fn batch(
    agent: &mut Agent,
    id: i64,
    requests: Vec<(Object<'static>, CachedRequest)>,
    response: Option<Value<'static>>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = cap.promise().scope(agent, gc.nogc());
    let count = requests.len();
    let metadata = requests
        .iter()
        .map(|(_, request)| request.clone())
        .collect();
    let job = EmbedderObject::new(
        agent,
        Batch {
            cache_id: id,
            requests: metadata,
            responses: vec![None; count],
            remaining: count,
            settled: false,
        },
        None,
        gc.nogc(),
    )
    .unbind()
    .scope(agent, gc.nogc());
    job.get(agent)
        .set_internal_value(agent, 0, Value::Promise(promise.get(agent)));
    for (i, (value, _)) in requests.into_iter().enumerate() {
        job.get(agent)
            .set_internal_value(agent, i + 1, Value::from(value));
    }
    if count == 0 {
        settle(agent, job.get(agent), Ok(()), gc);
    } else if let Some(response) = response {
        if let Err(error) = consume_response(agent, job.get(agent), 0, response, false, gc) {
            settle(agent, job.get(agent), Err(error), gc);
        }
    } else {
        let action = Value::from_static_str(agent, "controller", gc.nogc()).unbind();
        let controller = bridge(agent, "fetch", &mut [action], gc)?;
        job.get(agent)
            .set_internal_value(agent, count + 1, controller);
        for index in 0..count {
            let request = job.get(agent).get_internal_value(agent, index + 1);
            let controller = job.get(agent).get_internal_value(agent, count + 1);
            let action = Value::from_static_str(agent, "start", gc.nogc()).unbind();
            let result =
                bridge(agent, "fetch", &mut [action, request, controller], gc).and_then(|value| {
                    let record = Object::try_from(value)
                        .map_err(|_| JsError::type_error("Invalid fetch operation"))?
                        .scope(agent, gc.nogc());
                    let cleanup = get(agent, record.get(agent), "cleanup", gc)?;
                    job.get(agent)
                        .set_internal_value(agent, count + 2 + index, cleanup);
                    let promise = get(agent, record.get(agent), "promise", gc)?;
                    attach(agent, job.get(agent), index, 1, promise, gc)
                });
            if let Err(error) = result {
                settle(agent, job.get(agent), Err(error), gc);
                break;
            }
        }
    }
    Ok(Value::Promise(promise.get(agent)))
}

pub use cache_storage_module::{Cache, CacheStorage};
#[native_module("andromeda:cache-storage")]
#[js(
    ts_decl = "export interface CacheQueryOptions { ignoreSearch?: boolean; ignoreMethod?: boolean; ignoreVary?: boolean; }\nexport interface MultiCacheQueryOptions extends CacheQueryOptions { cacheName?: string; }"
)]
pub mod cache_storage_module {
    use super::*;
    #[derive(Clone)]
    pub struct Cache {
        cache_id: i64,
    }
    #[native_class]
    #[js(webidl)]
    impl Cache {
        #[js(promise, name = "match", ts_return = "Promise<Response | undefined>")]
        pub fn match_request(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Value<'static>,
            query_options: Option<Value<'static>>,
        ) -> Value<'static> {
            let result = (|| {
                let (_, query) = super::request(agent, request, gc)?;
                let options = options(agent, query_options, false, gc)?;
                for (_, request, response) in database(agent, |conn| entries(conn, self.cache_id))?
                {
                    if matches(&request, &response, &query, &options) {
                        return response_value(agent, &response, gc);
                    }
                }
                Ok(Value::Undefined)
            })();
            promise_result(agent, result, gc)
        }
        #[js(promise, name = "matchAll", ts_return = "Promise<Response[]>")]
        pub fn match_all(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Option<Value<'static>>,
            query_options: Option<Value<'static>>,
        ) -> Value<'static> {
            let result = (|| {
                let query = match request {
                    Some(value) if !value.is_undefined() => {
                        Some(super::request(agent, value, gc)?.1)
                    }
                    _ => None,
                };
                let options = options(agent, query_options, false, gc)?;
                let values = database(agent, |conn| entries(conn, self.cache_id))?;
                let result = Array::from_slice(agent, &[], gc.nogc())
                    .unbind()
                    .scope(agent, gc.nogc());
                let mut index = 0;
                for (_, request, response) in values {
                    if query
                        .as_ref()
                        .is_none_or(|query| matches(&request, &response, query, &options))
                    {
                        let value = response_value(agent, &response, gc)?;
                        result
                            .get(agent)
                            .internal_define_own_property(
                                agent,
                                PropertyKey::from(index),
                                nova_vm::ecmascript::PropertyDescriptor::new_data_descriptor(value),
                                gc.reborrow(),
                            )
                            .unbind()
                            .map_err(|error| JsError::value(error.value().unbind()))?;
                        index += 1;
                    }
                }
                Ok(Value::from(result.get(agent)))
            })();
            promise_result(agent, result, gc)
        }
        #[js(promise, ts_return = "Promise<void>")]
        pub fn put(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Value<'static>,
            response: Value<'static>,
        ) -> Value<'static> {
            let response = response.scope(agent, gc.nogc());
            let result = (|| {
                let request = super::request(agent, request, gc)?;
                validate_request(&request.1)?;
                batch(
                    agent,
                    self.cache_id,
                    vec![request],
                    Some(response.get(agent)),
                    gc,
                )
            })();
            match result {
                Ok(promise) => promise,
                Err(error) => promise_result(agent, Err(error), gc),
            }
        }
        #[js(promise, ts_return = "Promise<void>")]
        pub fn add(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Value<'static>,
        ) -> Value<'static> {
            let result = (|| {
                let request = super::request(agent, request, gc)?;
                validate_request(&request.1)?;
                batch(agent, self.cache_id, vec![request], None, gc)
            })();
            match result {
                Ok(promise) => promise,
                Err(error) => promise_result(agent, Err(error), gc),
            }
        }
        #[js(promise, name = "addAll", ts_return = "Promise<void>")]
        pub fn add_all(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            requests: Value<'static>,
        ) -> Value<'static> {
            let holder = EmbedderObject::new(agent, (), None, gc.nogc())
                .unbind()
                .scope(agent, gc.nogc());
            let mut input = Vec::new();
            let result = iterator(
                agent,
                requests,
                |agent, value, gc| {
                    let request = super::request(agent, value, gc)?;
                    validate_request(&request.1)?;
                    holder.get(agent).set_internal_value(
                        agent,
                        input.len(),
                        Value::from(request.0),
                    );
                    input.push(request.1);
                    Ok(())
                },
                gc,
            );
            let result = result.and_then(|()| {
                let requests = input
                    .into_iter()
                    .enumerate()
                    .map(|(i, request)| {
                        (
                            Object::try_from(holder.get(agent).get_internal_value(agent, i))
                                .unwrap(),
                            request,
                        )
                    })
                    .collect();
                batch(agent, self.cache_id, requests, None, gc)
            });
            match result {
                Ok(promise) => promise,
                Err(error) => promise_result(agent, Err(error), gc),
            }
        }
        #[js(promise, ts_return = "Promise<boolean>")]
        pub fn delete(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Value<'static>,
            query_options: Option<Value<'static>>,
        ) -> Value<'static> {
            let result = (|| {
                let (_, query) = super::request(agent, request, gc)?;
                let options = options(agent, query_options, false, gc)?;
                let deleted = database(agent, |conn| {
                    let tx = conn
                        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                        .map_err(sql_error)?;
                    let mut deleted = false;
                    for (key, request, response) in entries(&tx, self.cache_id)? {
                        if matches(&request, &response, &query, &options) {
                            let mut del_stmt = tx
                                .prepare_cached("DELETE FROM cache_entries_v2 WHERE id = ?")
                                .map_err(sql_error)?;
                            deleted |= del_stmt.execute(params![key]).map_err(sql_error)? > 0;
                        }
                    }
                    tx.commit().map_err(sql_error)?;
                    Ok(deleted)
                })?;
                Ok(Value::Boolean(deleted))
            })();
            promise_result(agent, result, gc)
        }
        #[js(promise, ts_return = "Promise<Request[]>")]
        pub fn keys(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Option<Value<'static>>,
            query_options: Option<Value<'static>>,
        ) -> Value<'static> {
            let result = (|| {
                let query = match request {
                    Some(value) if !value.is_undefined() => {
                        Some(super::request(agent, value, gc)?.1)
                    }
                    _ => None,
                };
                let options = options(agent, query_options, false, gc)?;
                let result = Array::from_slice(agent, &[], gc.nogc())
                    .unbind()
                    .scope(agent, gc.nogc());
                let mut index = 0;
                for (_, request, response) in database(agent, |conn| entries(conn, self.cache_id))?
                {
                    if query
                        .as_ref()
                        .is_none_or(|query| matches(&request, &response, query, &options))
                    {
                        let value = request_value(agent, &request, gc)?;
                        result
                            .get(agent)
                            .internal_define_own_property(
                                agent,
                                PropertyKey::from(index),
                                nova_vm::ecmascript::PropertyDescriptor::new_data_descriptor(value),
                                gc.reborrow(),
                            )
                            .unbind()
                            .map_err(|error| JsError::value(error.value().unbind()))?;
                        index += 1;
                    }
                }
                Ok(Value::from(result.get(agent)))
            })();
            promise_result(agent, result, gc)
        }
    }
    #[derive(Clone)]
    pub struct CacheStorage;
    #[native_class]
    #[js(webidl)]
    impl CacheStorage {
        #[js(promise, ts_return = "Promise<Cache>")]
        pub fn open(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "string")] cache_name: Value<'static>,
        ) -> Value<'static> {
            let result = dom_string(agent, cache_name, gc)
                .and_then(|cache_name| {
                    database(agent, |conn| {
                        let tx = conn
                            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                            .map_err(sql_error)?;
                        let found: Option<i64> = tx
                            .query_row(
                                "SELECT cache_id FROM cache_names_v2 WHERE name = ?",
                                params![cache_name],
                                |row| row.get(0),
                            )
                            .optional()
                            .map_err(sql_error)?;
                        let id = if let Some(id) = found {
                            id
                        } else {
                            tx.execute("INSERT INTO cache_objects_v2 DEFAULT VALUES", [])
                                .map_err(sql_error)?;
                            let id = tx.last_insert_rowid();
                            tx.execute(
                                "INSERT INTO cache_names_v2 (name, cache_id) VALUES (?, ?)",
                                params![cache_name, id],
                            )
                            .map_err(sql_error)?;
                            id
                        };
                        tx.commit().map_err(sql_error)?;
                        Ok(id)
                    })
                })
                .map(|id| Value::from(Cache { cache_id: id }.into_embedder_object(agent, gc)));
            promise_result(agent, result, gc)
        }
        #[js(promise, ts_return = "Promise<boolean>")]
        pub fn has(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "string")] cache_name: Value<'static>,
        ) -> Value<'static> {
            let result = dom_string(agent, cache_name, gc)
                .and_then(|cache_name| {
                    database(agent, |conn| {
                        conn.query_row(
                            "SELECT EXISTS(SELECT 1 FROM cache_names_v2 WHERE name = ?)",
                            params![cache_name],
                            |row| row.get::<_, bool>(0),
                        )
                        .map_err(sql_error)
                    })
                })
                .map(Value::Boolean);
            promise_result(agent, result, gc)
        }
        #[js(promise, ts_return = "Promise<boolean>")]
        pub fn delete(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "string")] cache_name: Value<'static>,
        ) -> Value<'static> {
            let result = dom_string(agent, cache_name, gc)
                .and_then(|cache_name| {
                    database(agent, |conn| {
                        conn.execute(
                            "DELETE FROM cache_names_v2 WHERE name = ?",
                            params![cache_name],
                        )
                        .map(|n| n > 0)
                        .map_err(sql_error)
                    })
                })
                .map(Value::Boolean);
            promise_result(agent, result, gc)
        }
        #[js(promise, ts_return = "Promise<string[]>")]
        pub fn keys(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let result = database(agent, |conn| {
                let mut stmt = conn
                    .prepare("SELECT name FROM cache_names_v2 ORDER BY cache_id")
                    .map_err(sql_error)?;
                let rows = stmt
                    .query_map([], |row| row.get::<_, Vec<u8>>(0))
                    .map_err(sql_error)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(sql_error)
            })
            .map(|names| {
                let values: Vec<Value<'static>> = names
                    .into_iter()
                    .map(|name| js_name(agent, &name, gc))
                    .collect();
                Value::from(Array::from_slice(agent, &values, gc.nogc()).unbind())
            });
            promise_result(agent, result, gc)
        }
        #[js(promise, name = "match", ts_return = "Promise<Response | undefined>")]
        pub fn match_request(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            request: Value<'static>,
            query_options: Option<Value<'static>>,
        ) -> Value<'static> {
            let result = (|| {
                let (_, query) = super::request(agent, request, gc)?;
                let options = options(agent, query_options, true, gc)?;
                let caches = database(agent, |conn| {
                    let mut stmt = conn
                        .prepare("SELECT name, cache_id FROM cache_names_v2 ORDER BY cache_id")
                        .map_err(sql_error)?;
                    let rows = stmt
                        .query_map([], |row| {
                            Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, i64>(1)?))
                        })
                        .map_err(sql_error)?;
                    rows.collect::<Result<Vec<_>, _>>().map_err(sql_error)
                })?;
                for (name, id) in caches {
                    if options
                        .cache_name
                        .as_ref()
                        .is_some_and(|filter| filter != &name)
                    {
                        continue;
                    }
                    for (_, request, response) in database(agent, |conn| entries(conn, id))? {
                        if matches(&request, &response, &query, &options) {
                            return response_value(agent, &response, gc);
                        }
                    }
                }
                Ok(Value::Undefined)
            })();
            promise_result(agent, result, gc)
        }
    }
}
use rusqlite::OptionalExtension;
fn global_caches_getter<'gc>(
    agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let cached = {
        let host = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        host.storage
            .borrow()
            .get::<GlobalCachesSlot>()
            .map(|slot| slot.0.get(agent, gc.nogc()))
    };
    let value = if let Some(value) = cached {
        value
    } else {
        let value = Value::from(CacheStorage.into_embedder_object(agent, &gc));
        let root = Global::new(agent, value);
        let host = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        host.storage.borrow_mut().insert(GlobalCachesSlot(root));
        value
    };
    Ok(value.bind(gc.into_nogc()))
}
fn init_cache_storage_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let exports = cache_storage_module::init_native_module(agent, gc)?;
    let global = agent
        .current_global_object(gc.nogc())
        .unbind()
        .scope(agent, gc.nogc());
    for (name, value) in &exports {
        define_value_property(agent, global.get(agent), name, *value, false, gc)?;
    }
    define_accessor(
        agent,
        global.get(agent),
        "caches",
        Some(global_caches_getter),
        None,
        gc,
    )?;
    Ok(exports)
}
#[derive(Default)]
pub struct CacheStorageExt;
impl CacheStorageExt {
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:cache-storage",
            dependencies: &[],
            ops: vec![ExtensionOp::new(
                "internal_cache_register",
                register_fetch_bridge,
                2,
                false,
            )],
            storage: None,
            files: vec![],
            modules: const {
                &[ExtensionModule::native(
                    "andromeda:cache-storage",
                    init_cache_storage_module,
                )]
            },
        }
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn syncs_generated_dts() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        if std::fs::read_to_string(&path).ok().as_deref() != Some(crate::cache_storage_module::DTS)
        {
            std::fs::write(path, crate::cache_storage_module::DTS).unwrap();
        }
    }
}
