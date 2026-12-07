// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native WHATWG URL, URLSearchParams, and URLPattern APIs.

mod construct;
mod pattern;
use construct::{
    PreparedPattern, PreparedSearchParams, PreparedUrl, prepare_pattern_arguments,
    prepare_search_params_arguments, prepare_url_arguments, take_prepared,
};

use std::collections::HashMap;
use std::sync::{
    Arc, Mutex, OnceLock, Weak,
    atomic::{AtomicU64, Ordering},
};

use ada_url::Url;
use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_native::{
    JsError, NativeClass, create_closure, define_value_property, native_class, native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, Behaviour, BuiltinFunctionArgs, EmbedderObject, ExceptionType,
        Function, InternalMethods, JsResult, Number, Object, OrdinaryObject, PromiseCapability,
        PropertyDescriptor, PropertyKey, TypedArray, Value, call_function, create_builtin_function,
        uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Global, Scopable},
    heap::WellKnownSymbols,
};
use urlpattern::{UrlPattern, quirks};

use pattern::{
    PatternRegex, compile_pattern, exec_pattern_to_js, extract_ignore_case, extract_pattern_input,
    is_js_object,
};

pub(crate) fn is_js_truthy(agent: &Agent, v: Value<'static>) -> bool {
    match v {
        Value::Undefined | Value::Null => false,
        Value::Boolean(b) => b,
        Value::Integer(i) => i.into_i64() != 0,
        Value::SmallF64(f) => {
            let n = f.into_f64();
            n != 0.0 && !n.is_nan()
        }
        Value::Number(n) => {
            let f = Number::Number(n).into_f64(agent);
            f != 0.0 && !f.is_nan()
        }
        Value::SmallString(s) => !s.is_empty(),
        Value::String(s) => !s.to_string_lossy(agent).is_empty(),
        Value::SmallBigInt(bi) => bi.into_i64() != 0,
        Value::BigInt(_) => true,
        _ => true,
    }
}

pub(crate) fn to_usv_string(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, JsError> {
    if value.is_symbol() {
        return Err(JsError::type_error("Cannot convert a Symbol to a string"));
    }
    let s = value
        .to_string(agent, gc.reborrow())
        .unbind()
        .map_err(|e| JsError::value(e.value().unbind()))?;
    Ok(s.to_string_lossy(agent).into_owned())
}

fn convert_search_params_init(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    init: Option<Value<'static>>,
) -> Result<Vec<(String, String)>, JsError> {
    let mut list: Vec<(String, String)> = Vec::new();
    let init_val = init.unwrap_or(Value::Undefined);

    if init_val.is_undefined() || init_val.is_null() {
        // Empty search params.
    } else if let Ok(obj) = Object::try_from(init_val) {
        let obj_scoped = obj.scope(agent, gc.nogc());
        let iter_sym = PropertyKey::Symbol(WellKnownSymbols::Iterator.into());
        let iter_val = obj
            .internal_get(agent, iter_sym, Value::from(obj), gc.reborrow())
            .unbind()
            .map_err(|e| JsError::value(e.value().unbind()))?;

        if !iter_val.is_undefined() && !iter_val.is_null() {
            let Ok(iter_fn) = Function::try_from(iter_val) else {
                return Err(JsError::type_error("Value is not iterable"));
            };
            for_each_js_iterable(
                agent,
                obj_scoped.get(agent),
                iter_fn,
                gc,
                &mut |agent, entry, gc| {
                    let pair = Object::try_from(entry).map_err(|_| {
                        JsError::type_error("Each query pair must be an iterable object")
                    })?;
                    let pair = pair.scope(agent, gc.nogc());
                    let object = pair.get(agent);
                    let method = object
                        .internal_get(agent, iter_sym, Value::from(object), gc.reborrow())
                        .unbind()
                        .map_err(|error| JsError::value(error.value().unbind()))?;
                    let method = Function::try_from(method).map_err(|_| {
                        JsError::type_error("Each query pair must be an iterable object")
                    })?;
                    let mut values = Vec::new();
                    for_each_js_iterable(
                        agent,
                        pair.get(agent),
                        method,
                        gc,
                        &mut |agent, value, gc| {
                            values.push(to_usv_string(agent, value, gc)?);
                            Ok(())
                        },
                    )?;
                    if values.len() != 2 {
                        return Err(JsError::type_error(
                            "Each query pair must contain exactly two values",
                        ));
                    }
                    let mut values = values.into_iter();
                    list.push((values.next().unwrap(), values.next().unwrap()));
                    Ok(())
                },
            )?;
        } else {
            let o = obj_scoped.get(agent);
            let keys = o
                .internal_own_property_keys(agent, gc.reborrow())
                .unbind()
                .map_err(|e| JsError::value(e.value().unbind()))?;
            let key_globals: Vec<Global<PropertyKey<'static>>> =
                keys.into_iter().map(|k| Global::new(agent, k)).collect();

            let mut seen: Vec<(String, String)> = Vec::new();
            for kg in key_globals {
                let pk = kg.take(agent);
                let pk_scoped = pk.scope(agent, gc.nogc());
                let o = obj_scoped.get(agent);
                let desc = o
                    .internal_get_own_property(agent, pk, gc.reborrow())
                    .unbind()
                    .map_err(|e| JsError::value(e.value().unbind()))?;
                if desc.and_then(|d| d.enumerable).unwrap_or(false) {
                    let pk_val: Value<'static> = pk_scoped
                        .get(agent)
                        .convert_to_value(agent, gc.nogc())
                        .unbind()
                        .into();
                    let key_str = to_usv_string(agent, pk_val, gc)?;
                    let o = obj_scoped.get(agent);
                    let pk_now = pk_scoped.get(agent);
                    let prop_val = o
                        .internal_get(agent, pk_now, Value::from(o), gc.reborrow())
                        .unbind()
                        .map_err(|e| JsError::value(e.value().unbind()))?;
                    let val_str = to_usv_string(agent, prop_val, gc)?;
                    if let Some(existing) = seen.iter_mut().find(|(k, _)| k == &key_str) {
                        existing.1 = val_str;
                    } else {
                        seen.push((key_str, val_str));
                    }
                }
            }
            list = seen;
        }
    } else {
        let query = to_usv_string(agent, init_val, gc)?;
        let trimmed = query.strip_prefix('?').unwrap_or(&query);
        list = url::form_urlencoded::parse(trimmed.as_bytes())
            .into_owned()
            .collect();
    }

    Ok(list)
}

fn serialize_url(url: &Url) -> String {
    url.href().to_owned()
}

fn parse_url_with_optional_base(input: &str, base: Option<&str>) -> Result<Url, JsError> {
    Url::parse(input, base).map_err(|_| JsError::type_error("Invalid URL"))
}

struct UrlState {
    url: Url,
    search_params: Option<Arc<Mutex<SearchParamsState>>>,
}

impl UrlState {
    fn sync_search_params_from_url(&self) {
        if let Some(ref sp) = self.search_params {
            let query = self.url.search().strip_prefix('?').unwrap_or_default();
            let pairs: Vec<(String, String)> = url::form_urlencoded::parse(query.as_bytes())
                .into_owned()
                .collect();
            sp.lock().unwrap().list = pairs;
        }
    }
}

struct SearchParamsState {
    list: Vec<(String, String)>,
    url: Option<Weak<Mutex<UrlState>>>,
}

impl SearchParamsState {
    fn serialize(&self) -> String {
        url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(&self.list)
            .finish()
    }

    fn sync_url_from_params(&self) {
        if let Some(ref weak) = self.url
            && let Some(url_arc) = weak.upgrade()
        {
            let serialized = self.serialize();
            let mut u = url_arc.lock().unwrap();
            if serialized.is_empty() {
                u.url.set_search(None);
            } else {
                u.url.set_search(Some(&serialized));
            }
        }
    }
}

struct BlobUrlStore {
    owner: u64,
    partition: String,
    _lifetime: Global<EmbedderObject<'static>>,
}

struct BlobUrlLifetime {
    owner: u64,
    partition: String,
}

struct BlobUrlEntry {
    owner: u64,
    bytes: Arc<Vec<u8>>,
    content_type: String,
}

type BlobUrlPartitions = HashMap<String, HashMap<String, BlobUrlEntry>>;

static NEXT_BLOB_OWNER: AtomicU64 = AtomicU64::new(1);

fn blob_url_partitions() -> &'static Mutex<BlobUrlPartitions> {
    static PARTITIONS: OnceLock<Mutex<BlobUrlPartitions>> = OnceLock::new();
    PARTITIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

impl Drop for BlobUrlLifetime {
    fn drop(&mut self) {
        let mut partitions = blob_url_partitions()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(entries) = partitions.get_mut(&self.partition) {
            entries.retain(|_, entry| entry.owner != self.owner);
            if entries.is_empty() {
                partitions.remove(&self.partition);
            }
        }
    }
}

fn blob_url_owner(agent: &Agent) -> (u64, String) {
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let storage = host.storage.borrow();
    let owner = storage.get::<BlobUrlStore>().unwrap();
    (owner.owner, owner.partition.clone())
}

fn generate_uuid_v4() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    ))
}

fn close_failed_iterator(
    agent: &mut Agent,
    iterator: Object<'static>,
    mut error: JsError,
    gc: &mut GcScope<'_, '_>,
) -> JsError {
    let reason = error.value.map(|value| value.scope(agent, gc.nogc()));
    let iterator = iterator.scope(agent, gc.nogc());
    let key = PropertyKey::from_static_str(agent, "return", gc.nogc()).unbind();
    let object = iterator.get(agent);
    if let Ok(value) = object
        .internal_get(agent, key, Value::from(object), gc.reborrow())
        .unbind()
        && let Ok(function) = Function::try_from(value)
    {
        let object = iterator.get(agent);
        let _ = call_function(agent, function, Value::from(object), None, gc.reborrow());
    }
    if let Some(reason) = reason {
        error.value = Some(reason.get(agent));
    }
    error
}

fn for_each_js_iterable(
    agent: &mut Agent,
    iterable: Object<'static>,
    iterator_fn: Function<'static>,
    gc: &mut GcScope<'_, '_>,
    action: &mut impl FnMut(&mut Agent, Value<'static>, &mut GcScope<'_, '_>) -> Result<(), JsError>,
) -> Result<(), JsError> {
    let iter_val = call_function(
        agent,
        iterator_fn,
        Value::from(iterable),
        None,
        gc.reborrow(),
    )
    .unbind()
    .map_err(|error| JsError::value(error.value().unbind()))?;
    let iterator = Object::try_from(iter_val)
        .map_err(|_| JsError::type_error("Iterator result is not an object"))?;
    let iterator = iterator.scope(agent, gc.nogc());
    let next_key = PropertyKey::from_static_str(agent, "next", gc.nogc()).unbind();
    let object = iterator.get(agent);
    let next = object
        .internal_get(agent, next_key, Value::from(object), gc.reborrow())
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?;
    let next = Function::try_from(next)
        .map_err(|_| JsError::type_error("Iterator next is not callable"))?;
    let next = next.scope(agent, gc.nogc());
    loop {
        let object = iterator.get(agent);
        let step = call_function(
            agent,
            next.get(agent),
            Value::from(object),
            None,
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?;
        let step = Object::try_from(step)
            .map_err(|_| JsError::type_error("Iterator result is not an object"))?;
        let step = step.scope(agent, gc.nogc());
        let key = PropertyKey::from_static_str(agent, "done", gc.nogc()).unbind();
        let object = step.get(agent);
        let done = object
            .internal_get(agent, key, Value::from(object), gc.reborrow())
            .unbind()
            .map_err(|error| JsError::value(error.value().unbind()))?;
        if is_js_truthy(agent, done) {
            return Ok(());
        }
        let key = PropertyKey::from_static_str(agent, "value", gc.nogc()).unbind();
        let object = step.get(agent);
        let value = object
            .internal_get(agent, key, Value::from(object), gc.reborrow())
            .unbind()
            .map_err(|error| JsError::value(error.value().unbind()))?;
        if let Err(error) = action(agent, value, gc) {
            return Err(close_failed_iterator(agent, iterator.get(agent), error, gc));
        }
    }
}

#[derive(Clone, Copy)]
enum IterKind {
    Entries,
    Keys,
    Values,
}

struct SearchParamsIteratorPrototype(Global<Object<'static>>);

struct SearchParamsIterState {
    state: Arc<Mutex<SearchParamsState>>,
    index: usize,
    done: bool,
    kind: IterKind,
}

fn sp_iter_next<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this.unbind()) else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Illegal invocation",
            gc.into_nogc(),
        ));
    };
    let (pair, kind) = {
        let Some(iter_st) = env.data_mut::<SearchParamsIterState>(agent) else {
            return Err(agent.throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Illegal invocation",
                gc.into_nogc(),
            ));
        };
        let kind = iter_st.kind;
        let pair = {
            let st = iter_st.state.lock().unwrap();
            if iter_st.done || iter_st.index >= st.list.len() {
                iter_st.done = true;
                None
            } else {
                let p = st.list[iter_st.index].clone();
                iter_st.index += 1;
                Some(p)
            }
        };
        (pair, kind)
    };

    if pair.is_none() {
        env.set_internal_value(agent, 0, Value::Undefined);
    }
    let result = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let res_scoped = result.scope(agent, gc.nogc());

    match pair {
        None => {
            let _ = define_value_property(
                agent,
                Object::from(res_scoped.get(agent)),
                "value",
                Value::Undefined,
                true,
                &mut gc,
            );
            let _ = define_value_property(
                agent,
                Object::from(res_scoped.get(agent)),
                "done",
                Value::Boolean(true),
                true,
                &mut gc,
            );
        }
        Some((k, v)) => {
            let item_val: Value<'static> = match kind {
                IterKind::Keys => Value::from_string(agent, k, gc.nogc()).unbind(),
                IterKind::Values => Value::from_string(agent, v, gc.nogc()).unbind(),
                IterKind::Entries => {
                    let kv = Value::from_string(agent, k, gc.nogc()).unbind();
                    let vv = Value::from_string(agent, v, gc.nogc()).unbind();
                    let pair_arr = [kv, vv];
                    Value::from(Array::from_slice(agent, &pair_arr, gc.nogc()).unbind())
                }
            };
            let _ = define_value_property(
                agent,
                Object::from(res_scoped.get(agent)),
                "value",
                item_val,
                true,
                &mut gc,
            );
            let _ = define_value_property(
                agent,
                Object::from(res_scoped.get(agent)),
                "done",
                Value::Boolean(false),
                true,
                &mut gc,
            );
        }
    }
    Ok(Value::from(res_scoped.get(agent)).bind(gc.into_nogc()))
}

fn make_search_params_iterator(
    agent: &mut Agent,
    state: Arc<Mutex<SearchParamsState>>,
    kind: IterKind,
    owner: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let owner = owner.scope(agent, gc.nogc());
    let prototype = {
        let host = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host.storage.borrow();
        storage
            .get::<SearchParamsIteratorPrototype>()
            .unwrap()
            .0
            .get(agent, gc.nogc())
            .unbind()
    };
    let iterator = EmbedderObject::new(
        agent,
        SearchParamsIterState {
            state,
            index: 0,
            done: false,
            kind,
        },
        Some(prototype),
        gc.nogc(),
    )
    .unbind();
    iterator.set_internal_value(agent, 0, owner.get(agent));
    Value::from(iterator)
}

#[native_module("andromeda:url")]
pub mod url_module {
    use super::*;

    /// WHATWG URLSearchParams interface for parsing and mutating query strings.
    #[derive(Clone)]
    pub struct URLSearchParams {
        pub(super) state: Arc<Mutex<SearchParamsState>>,
    }

    #[native_class]
    #[js(webidl)]
    #[js(ts_decl = "[Symbol.iterator](): IterableIterator<[string, string]>;")]
    impl URLSearchParams {
        #[constructor]
        #[js(preconvert = "prepare_search_params_arguments")]
        fn new(
            agent: &mut Agent,
            _gc: &mut GcScope<'_, '_>,
            init: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            let list = take_prepared::<PreparedSearchParams>(agent, init.unwrap()).0;
            Ok(Self {
                state: Arc::new(Mutex::new(SearchParamsState { list, url: None })),
            })
        }

        /// Append a new name/value pair to the query string.
        pub fn append(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            name: Value<'static>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let value_scoped = value.scope(agent, gc.nogc());
            let k = to_usv_string(agent, name, gc)?;
            let v = to_usv_string(agent, value_scoped.get(agent), gc)?;
            let mut st = self.state.lock().unwrap();
            st.list.push((k, v));
            st.sync_url_from_params();
            Ok(())
        }

        /// Delete matching entries from the query string.
        pub fn delete(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            name: Value<'static>,
            value: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            let value_scoped = value.map(|v| v.scope(agent, gc.nogc()));
            let k = to_usv_string(agent, name, gc)?;
            let filter = match value_scoped {
                Some(vs) => {
                    let v = vs.get(agent);
                    if v.is_undefined() {
                        None
                    } else {
                        Some(to_usv_string(agent, v, gc)?)
                    }
                }
                None => None,
            };
            let mut st = self.state.lock().unwrap();
            st.list.retain(|(entry_k, entry_v)| {
                entry_k != &k || filter.as_ref().is_some_and(|f| entry_v != f)
            });
            st.sync_url_from_params();
            Ok(())
        }

        /// Return the first value associated with the given search parameter, or null.
        pub fn get(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            name: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let k = to_usv_string(agent, name, gc)?;
            let st = self.state.lock().unwrap();
            match st.list.iter().find(|(entry_k, _)| entry_k == &k) {
                Some((_, v)) => Ok(Value::from_string(agent, v.clone(), gc.nogc()).unbind()),
                None => Ok(Value::Null),
            }
        }

        /// Return all values associated with the given search parameter.
        #[js(name = "getAll")]
        pub fn get_all(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            name: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let k = to_usv_string(agent, name, gc)?;
            let matches: Vec<String> = self
                .state
                .lock()
                .unwrap()
                .list
                .iter()
                .filter(|(entry_k, _)| entry_k == &k)
                .map(|(_, v)| v.clone())
                .collect();
            let vals: Vec<Value<'static>> = matches
                .into_iter()
                .map(|s| Value::from_string(agent, s, gc.nogc()).unbind())
                .collect();
            Ok(Value::from(
                Array::from_slice(agent, &vals, gc.nogc()).unbind(),
            ))
        }

        /// Return whether a matching search parameter exists.
        pub fn has(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            name: Value<'static>,
            value: Option<Value<'static>>,
        ) -> Result<bool, JsError> {
            let value_scoped = value.map(|v| v.scope(agent, gc.nogc()));
            let k = to_usv_string(agent, name, gc)?;
            let filter = match value_scoped {
                Some(vs) => {
                    let v = vs.get(agent);
                    if v.is_undefined() {
                        None
                    } else {
                        Some(to_usv_string(agent, v, gc)?)
                    }
                }
                None => None,
            };
            let st = self.state.lock().unwrap();
            Ok(st.list.iter().any(|(entry_k, entry_v)| {
                entry_k == &k && filter.as_ref().is_none_or(|f| entry_v == f)
            }))
        }

        /// Set the value associated with a search parameter, removing duplicates.
        pub fn set(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            name: Value<'static>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let value_scoped = value.scope(agent, gc.nogc());
            let k = to_usv_string(agent, name, gc)?;
            let v = to_usv_string(agent, value_scoped.get(agent), gc)?;
            let mut st = self.state.lock().unwrap();
            let mut found = false;
            let mut new_list = Vec::with_capacity(st.list.len() + 1);
            for (entry_k, entry_v) in st.list.drain(..) {
                if entry_k == k {
                    if !found {
                        new_list.push((entry_k, v.clone()));
                        found = true;
                    }
                } else {
                    new_list.push((entry_k, entry_v));
                }
            }
            if !found {
                new_list.push((k, v));
            }
            st.list = new_list;
            st.sync_url_from_params();
            Ok(())
        }

        /// Sort all key/value pairs by UTF-16 code units.
        pub fn sort(&self) {
            let mut st = self.state.lock().unwrap();
            st.list
                .sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            st.sync_url_from_params();
        }

        /// Serialize the query parameters in application/x-www-form-urlencoded format.
        #[js(name = "toString")]
        pub fn to_string_js(&self) -> String {
            self.state.lock().unwrap().serialize()
        }

        /// Invoke a callback for each entry in the query string.
        #[js(name = "forEach")]
        pub fn for_each(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            callback: Value<'static>,
            this_arg: Option<Value<'static>>,
            this: Value<'static>,
        ) -> Result<(), JsError> {
            let Ok(cb) = Function::try_from(callback) else {
                return Err(JsError::type_error("Callback must be callable"));
            };
            let cb_scoped = cb.scope(agent, gc.nogc());
            let receiver_scoped = this_arg.unwrap_or(Value::Undefined).scope(agent, gc.nogc());
            let parent_scoped = this.scope(agent, gc.nogc());
            let mut index = 0;
            loop {
                let pair = self.state.lock().unwrap().list.get(index).cloned();
                let Some((k, v)) = pair else { break };
                index += 1;
                let vv = Value::from_string(agent, v, gc.nogc()).unbind();
                let kv = Value::from_string(agent, k, gc.nogc()).unbind();
                let pv = parent_scoped.get(agent);
                let mut call_args = [vv, kv, pv];
                call_function(
                    agent,
                    cb_scoped.get(agent),
                    receiver_scoped.get(agent),
                    Some(ArgumentsList::from_mut_slice(&mut call_args)),
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|e| JsError::value(e.value().unbind()))?;
            }
            Ok(())
        }

        /// Return an iterator over [key, value] pairs.
        #[js(ts_return = "IterableIterator<[string, string]>")]
        pub fn entries(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            make_search_params_iterator(agent, self.state, IterKind::Entries, this, gc)
        }

        /// Return an iterator over parameter keys.
        #[js(ts_return = "IterableIterator<string>")]
        pub fn keys(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            make_search_params_iterator(agent, self.state, IterKind::Keys, this, gc)
        }

        /// Return an iterator over parameter values.
        #[js(ts_return = "IterableIterator<string>")]
        pub fn values(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            make_search_params_iterator(agent, self.state, IterKind::Values, this, gc)
        }

        /// Number of search parameter entries.
        #[getter]
        pub fn size(&self) -> f64 {
            self.state.lock().unwrap().list.len() as f64
        }
    }

    /// WHATWG URL interface for parsing, constructing, and manipulating URLs.
    #[derive(Clone)]
    pub struct URL {
        pub(super) state: Arc<Mutex<UrlState>>,
    }

    #[native_class]
    #[js(webidl)]
    #[js(
        ts_decl = "static parse(url: string | URL, base?: string | URL): URL | null;\nstatic canParse(url: string | URL, base?: string | URL): boolean;\nstatic createObjectURL(object: Blob): string;\nstatic revokeObjectURL(url: string): void;"
    )]
    impl URL {
        #[constructor]
        #[js(preconvert = "prepare_url_arguments")]
        fn new(
            agent: &mut Agent,
            _gc: &mut GcScope<'_, '_>,
            url: Value<'static>,
            _base: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            let prepared = take_prepared::<PreparedUrl>(agent, url);
            let parsed = parse_url_with_optional_base(&prepared.input, prepared.base.as_deref())?;
            Ok(Self {
                state: Arc::new(Mutex::new(UrlState {
                    url: parsed,
                    search_params: None,
                })),
            })
        }

        /// Full serialized URL string.
        #[getter]
        pub fn href(&self) -> String {
            serialize_url(&self.state.lock().unwrap().url)
        }

        #[setter(name = "href")]
        pub fn set_href(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let input = to_usv_string(agent, value, gc)?;
            let parsed = parse_url_with_optional_base(&input, None)?;
            let mut st = self.state.lock().unwrap();
            st.url = parsed;
            st.sync_search_params_from_url();
            Ok(())
        }

        /// Read-only serialization of the URL origin.
        #[getter]
        pub fn origin(&self) -> String {
            self.state.lock().unwrap().url.origin()
        }

        /// URL scheme including the trailing colon.
        #[getter]
        pub fn protocol(&self) -> String {
            self.state.lock().unwrap().url.protocol().to_owned()
        }

        #[setter(name = "protocol")]
        pub fn set_protocol(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_protocol(&val);
            Ok(())
        }

        /// Username component of the URL.
        #[getter]
        pub fn username(&self) -> String {
            self.state.lock().unwrap().url.username().to_string()
        }

        #[setter(name = "username")]
        pub fn set_username(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_username(Some(&val));
            Ok(())
        }

        /// Password component of the URL.
        #[getter]
        pub fn password(&self) -> String {
            self.state.lock().unwrap().url.password().to_owned()
        }

        #[setter(name = "password")]
        pub fn set_password(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_password(Some(&val));
            Ok(())
        }

        /// Hostname and optional port component of the URL.
        #[getter]
        pub fn host(&self) -> String {
            self.state.lock().unwrap().url.host().to_owned()
        }

        #[setter(name = "host")]
        pub fn set_host(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_host(Some(&val));
            Ok(())
        }

        /// Domain or IP address of the URL.
        #[getter]
        pub fn hostname(&self) -> String {
            self.state.lock().unwrap().url.hostname().to_owned()
        }

        #[setter(name = "hostname")]
        pub fn set_hostname(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_hostname(Some(&val));
            Ok(())
        }

        /// Port number string of the URL.
        #[getter]
        pub fn port(&self) -> String {
            self.state.lock().unwrap().url.port().to_owned()
        }

        #[setter(name = "port")]
        pub fn set_port(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_port(Some(&val));
            Ok(())
        }

        /// Path component of the URL.
        #[getter]
        pub fn pathname(&self) -> String {
            self.state.lock().unwrap().url.pathname().to_owned()
        }

        #[setter(name = "pathname")]
        pub fn set_pathname(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            let _ = st.url.set_pathname(Some(&val));
            Ok(())
        }

        /// Query string starting with a question mark when non-empty.
        #[getter]
        pub fn search(&self) -> String {
            self.state.lock().unwrap().url.search().to_owned()
        }

        #[setter(name = "search")]
        pub fn set_search(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            st.url.set_search(Some(&val));
            st.sync_search_params_from_url();
            Ok(())
        }

        /// Fragment identifier starting with a hash when non-empty.
        #[getter]
        pub fn hash(&self) -> String {
            self.state.lock().unwrap().url.hash().to_owned()
        }

        #[setter(name = "hash")]
        pub fn set_hash(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<(), JsError> {
            let val = to_usv_string(agent, value, gc)?;
            let mut st = self.state.lock().unwrap();
            st.url.set_hash(Some(&val));
            Ok(())
        }

        /// Live URLSearchParams view synced with this URL's query string.
        #[getter(name = "searchParams")]
        #[js(ts_return = "URLSearchParams")]
        pub fn search_params(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            let owner = EmbedderObject::try_from(this)
                .unwrap()
                .scope(agent, gc.nogc());
            let existing = owner.get(agent).get_internal_value(agent, 0);
            if !existing.is_undefined() {
                return existing;
            }
            let pairs: Vec<(String, String)> = {
                let st = self.state.lock().unwrap();
                let q = st.url.search().strip_prefix('?').unwrap_or_default();
                url::form_urlencoded::parse(q.as_bytes())
                    .into_owned()
                    .collect()
            };
            let sp_state = Arc::new(Mutex::new(SearchParamsState {
                list: pairs,
                url: Some(Arc::downgrade(&self.state)),
            }));
            self.state.lock().unwrap().search_params = Some(Arc::clone(&sp_state));
            let sp = URLSearchParams { state: sp_state };
            let object = sp.into_embedder_object(agent, gc);
            object.set_internal_value(agent, 0, Value::from(owner.get(agent)));
            let val = Value::from(object);
            owner.get(agent).set_internal_value(agent, 0, val);
            val
        }

        /// Return the serialized URL string.
        #[js(name = "toString")]
        pub fn to_string_js(&self) -> String {
            serialize_url(&self.state.lock().unwrap().url)
        }

        /// Return the serialized URL string for JSON serialization.
        #[js(name = "toJSON")]
        pub fn to_json(&self) -> String {
            serialize_url(&self.state.lock().unwrap().url)
        }
    }

    /// WHATWG URLPattern interface for matching URLs against pattern templates.
    #[derive(Clone)]
    pub struct URLPattern {
        pub(super) pattern: Arc<UrlPattern<PatternRegex>>,
    }

    #[native_class]
    #[js(webidl)]
    impl URLPattern {
        #[constructor]
        #[js(preconvert = "prepare_pattern_arguments")]
        fn new(
            agent: &mut Agent,
            _gc: &mut GcScope<'_, '_>,
            input: Option<Value<'static>>,
            _base_or_options: Option<Value<'static>>,
            _options: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            let prepared = take_prepared::<PreparedPattern>(agent, input.unwrap());
            let pattern = compile_pattern(
                prepared.input,
                prepared.base.as_deref(),
                prepared.ignore_case,
            )?;
            Ok(Self {
                pattern: Arc::new(pattern),
            })
        }

        /// Test whether the given input matches this pattern.
        pub fn test(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            input: Option<Value<'static>>,
            base_url: Option<Value<'static>>,
        ) -> Result<bool, JsError> {
            let base_scoped = base_url.map(|v| v.scope(agent, gc.nogc()));
            let parsed_input = extract_pattern_input(agent, input.unwrap_or(Value::Undefined), gc)?;
            let base = match base_scoped {
                Some(bs) => {
                    let b = bs.get(agent);
                    if b.is_undefined() {
                        None
                    } else {
                        Some(to_usv_string(agent, b, gc)?)
                    }
                }
                None => None,
            };
            match quirks::process_match_input(parsed_input, base.as_deref())
                .map_err(|e| JsError::type_error(e.to_string()))?
            {
                Some((match_input, _)) => self
                    .pattern
                    .test(match_input)
                    .map_err(|e| JsError::type_error(e.to_string())),
                None => Ok(false),
            }
        }

        /// Execute this pattern against an input and return capture groups or null.
        pub fn exec(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            input: Option<Value<'static>>,
            base_url: Option<Value<'static>>,
        ) -> Result<Value<'static>, JsError> {
            let base_scoped = base_url.map(|v| v.scope(agent, gc.nogc()));
            let parsed_input = extract_pattern_input(agent, input.unwrap_or(Value::Undefined), gc)?;
            let base = match base_scoped {
                Some(bs) => {
                    let b = bs.get(agent);
                    if b.is_undefined() {
                        None
                    } else {
                        Some(to_usv_string(agent, b, gc)?)
                    }
                }
                None => None,
            };
            exec_pattern_to_js(&self.pattern, agent, parsed_input, base, gc)
        }

        /// Protocol pattern string.
        #[getter]
        pub fn protocol(&self) -> String {
            self.pattern.protocol.pattern_string.clone()
        }

        /// Username pattern string.
        #[getter]
        pub fn username(&self) -> String {
            self.pattern.username.pattern_string.clone()
        }

        /// Password pattern string.
        #[getter]
        pub fn password(&self) -> String {
            self.pattern.password.pattern_string.clone()
        }

        /// Hostname pattern string.
        #[getter]
        pub fn hostname(&self) -> String {
            self.pattern.hostname.pattern_string.clone()
        }

        /// Port pattern string.
        #[getter]
        pub fn port(&self) -> String {
            self.pattern.port.pattern_string.clone()
        }

        /// Pathname pattern string.
        #[getter]
        pub fn pathname(&self) -> String {
            self.pattern.pathname.pattern_string.clone()
        }

        /// Search pattern string.
        #[getter]
        pub fn search(&self) -> String {
            self.pattern.search.pattern_string.clone()
        }

        /// Hash pattern string.
        #[getter]
        pub fn hash(&self) -> String {
            self.pattern.hash.pattern_string.clone()
        }

        /// Whether any component pattern contains custom regular expression groups.
        #[getter(name = "hasRegExpGroups")]
        pub fn has_regexp_groups(&self) -> bool {
            self.pattern.has_regexp_groups()
        }
    }
}

pub use url_module::{URL, URLPattern, URLSearchParams};

fn url_static_parse<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Not enough arguments",
            gc.into_nogc(),
        ));
    }
    let url_val = args.get(0).unbind();
    let base_val = args.get(1).unbind();
    let base_scoped = base_val.scope(agent, gc.nogc());

    let input = match to_usv_string(agent, url_val, &mut gc) {
        Ok(s) => s,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let b = base_scoped.get(agent);
    let base = if b.is_undefined() {
        None
    } else {
        match to_usv_string(agent, b, &mut gc) {
            Ok(s) => Some(s),
            Err(e) => return Err(e.throw(agent, gc)),
        }
    };

    match parse_url_with_optional_base(&input, base.as_deref()) {
        Ok(parsed) => {
            let instance = URL {
                state: Arc::new(Mutex::new(UrlState {
                    url: parsed,
                    search_params: None,
                })),
            };
            Ok(Value::from(instance.into_embedder_object(agent, &gc)).bind(gc.into_nogc()))
        }
        Err(_) => Ok(Value::Null),
    }
}

fn url_static_can_parse<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Not enough arguments",
            gc.into_nogc(),
        ));
    }
    let url_val = args.get(0).unbind();
    let base_val = args.get(1).unbind();
    let base_scoped = base_val.scope(agent, gc.nogc());

    let input = match to_usv_string(agent, url_val, &mut gc) {
        Ok(s) => s,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let b = base_scoped.get(agent);
    let base = if b.is_undefined() {
        None
    } else {
        match to_usv_string(agent, b, &mut gc) {
            Ok(s) => Some(s),
            Err(e) => return Err(e.throw(agent, gc)),
        }
    };

    Ok(Value::Boolean(
        parse_url_with_optional_base(&input, base.as_deref()).is_ok(),
    ))
}

fn url_static_create_object_url<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let value = args.get(0).unbind();
    let Some(bytes) = andromeda_ext_file::extract_blob_bytes(agent, value) else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Expected a Blob or File",
            gc.into_nogc(),
        ));
    };
    let content_type = andromeda_ext_file::blob_mime_type(agent, value).unwrap_or_default();
    let id = match generate_uuid_v4() {
        Ok(id) => id,
        Err(error) => {
            return Err(agent.throw_exception(
                ExceptionType::Error,
                format!("Could not generate blob URL token {error}"),
                gc.into_nogc(),
            ));
        }
    };
    let url = format!("blob:null/{id}");
    let (owner, partition) = blob_url_owner(agent);
    blob_url_partitions()
        .lock()
        .unwrap()
        .entry(partition)
        .or_default()
        .insert(
            url.clone(),
            BlobUrlEntry {
                owner,
                bytes: Arc::new(bytes),
                content_type,
            },
        );

    Ok(Value::from_string(agent, url, gc.into_nogc()))
}

fn url_static_revoke_object_url<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Not enough arguments",
            gc.into_nogc(),
        ));
    }
    let url_str = match to_usv_string(agent, args.get(0).unbind(), &mut gc) {
        Ok(s) => s,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let key = url_str.split('#').next().unwrap_or(&url_str);
    let (_, partition) = blob_url_owner(agent);
    let mut partitions = blob_url_partitions().lock().unwrap();
    if let Some(entries) = partitions.get_mut(&partition) {
        entries.remove(key);
    }
    Ok(Value::Undefined)
}

fn blob_store_array_buffer<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let environment = EmbedderObject::try_from(this).expect("Blob store closure");
    let bytes = environment.data::<Arc<Vec<u8>>>(agent).unwrap().clone();
    let array = uint8_array_from_slice(agent, &bytes, gc.nogc()).unbind()?;
    let buffer = TypedArray::from(array)
        .get_viewed_array_buffer(agent)
        .unbind();
    let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = capability.promise();
    capability.resolve(agent, Value::from(buffer), gc.reborrow());
    Ok(Value::Promise(promise).bind(gc.into_nogc()))
}

fn blob_store_get<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let key = match to_usv_string(agent, args.get(0).unbind(), &mut gc) {
        Ok(s) => s,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let key = key.split('#').next().unwrap_or(&key);
    let (_, partition) = blob_url_owner(agent);
    let entry = blob_url_partitions()
        .lock()
        .unwrap()
        .get(&partition)
        .and_then(|entries| entries.get(key))
        .map(|entry| (Arc::clone(&entry.bytes), entry.content_type.clone()));
    let Some((bytes, content_type)) = entry else {
        return Ok(Value::Undefined);
    };
    let object = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let object = object.scope(agent, gc.nogc());
    let array_buffer = match create_closure(
        agent,
        "arrayBuffer",
        0,
        blob_store_array_buffer,
        bytes,
        &mut gc,
    ) {
        Ok(value) => value,
        Err(error) => {
            return Err(agent.throw_exception(
                ExceptionType::Error,
                error.to_string(),
                gc.into_nogc(),
            ));
        }
    };
    if let Err(error) = define_value_property(
        agent,
        Object::from(object.get(agent)),
        "arrayBuffer",
        array_buffer,
        true,
        &mut gc,
    ) {
        return Err(agent.throw_exception(ExceptionType::Error, error.to_string(), gc.into_nogc()));
    }
    let content_type = Value::from_string(agent, content_type, gc.nogc()).unbind();
    if let Err(error) = define_value_property(
        agent,
        Object::from(object.get(agent)),
        "type",
        content_type,
        true,
        &mut gc,
    ) {
        return Err(agent.throw_exception(ExceptionType::Error, error.to_string(), gc.into_nogc()));
    }
    Ok(Value::from(object.get(agent)).bind(gc.into_nogc()))
}

fn install_static_fn(
    agent: &mut Agent,
    target: Object<'static>,
    name: &'static str,
    func: for<'gc> fn(
        &mut Agent,
        Value,
        ArgumentsList,
        GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>>,
    length: u32,
    enumerable: bool,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let target_scoped = target.scope(agent, gc.nogc());
    let f = create_builtin_function(
        agent,
        Behaviour::Regular(func),
        BuiltinFunctionArgs::new(length, name),
        gc.nogc(),
    );
    define_value_property(
        agent,
        target_scoped.get(agent),
        name,
        Value::from(f).unbind(),
        enumerable,
        gc,
    )
}

fn init_url_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let partition = andromeda_native::storage_directory()
        .map_err(|error| {
            andromeda_core::RuntimeError::runtime_error(format!(
                "Could not resolve blob URL storage partition {error}"
            ))
        })?
        .to_string_lossy()
        .into_owned();
    let owner_id = NEXT_BLOB_OWNER.fetch_add(1, Ordering::Relaxed);
    let lifetime = EmbedderObject::new(
        agent,
        BlobUrlLifetime {
            owner: owner_id,
            partition: partition.clone(),
        },
        None,
        gc.nogc(),
    )
    .unbind();
    let owner = BlobUrlStore {
        owner: owner_id,
        partition,
        _lifetime: Global::new(agent, lifetime),
    };
    agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap()
        .storage
        .borrow_mut()
        .insert(owner);
    let exports = url_module::init_native_module(agent, gc)?;

    // Wire Symbol.toStringTag on URL, URLSearchParams, and URLPattern prototypes.
    for (proto_opt, tag) in [
        (URL::prototype(agent, gc), "URL"),
        (URLSearchParams::prototype(agent, gc), "URLSearchParams"),
        (URLPattern::prototype(agent, gc), "URLPattern"),
    ] {
        if let Some(proto) = proto_opt {
            let key = PropertyKey::Symbol(WellKnownSymbols::ToStringTag.into());
            let tag_val = Value::from_static_str(agent, tag, gc.nogc()).unbind();
            let _ = proto.internal_define_own_property(
                agent,
                key,
                PropertyDescriptor {
                    value: Some(tag_val),
                    writable: Some(false),
                    enumerable: Some(false),
                    configurable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            );
        }
    }

    // Wire URLSearchParams.prototype[Symbol.iterator].
    if let Some(sp_proto) = URLSearchParams::prototype(agent, gc) {
        let key = PropertyKey::from_static_str(agent, "entries", gc.nogc()).unbind();
        let entries = sp_proto
            .internal_get(agent, key, Value::from(sp_proto), gc.reborrow())
            .unbind()
            .map_err(|_| {
                andromeda_core::RuntimeError::runtime_error(
                    "Could not initialize URLSearchParams iterator",
                )
            })?;
        sp_proto
            .internal_define_own_property(
                agent,
                PropertyKey::Symbol(WellKnownSymbols::Iterator.into()),
                PropertyDescriptor {
                    value: Some(entries),
                    writable: Some(true),
                    enumerable: Some(false),
                    configurable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            )
            .unbind()
            .map_err(|_| {
                andromeda_core::RuntimeError::runtime_error(
                    "Could not initialize URLSearchParams iterator",
                )
            })?;
    }

    let base = agent.iterator_prototype(gc.nogc()).unbind();
    let prototype = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let prototype = prototype.scope(agent, gc.nogc());
    Object::from(prototype.get(agent))
        .internal_set_prototype_of(agent, Some(base), gc.reborrow())
        .unbind()
        .map_err(|_| {
            andromeda_core::RuntimeError::runtime_error(
                "Could not initialize URLSearchParams iterator prototype",
            )
        })?;
    install_static_fn(
        agent,
        Object::from(prototype.get(agent)),
        "next",
        sp_iter_next,
        0,
        true,
        gc,
    )?;
    let tag = Value::from_static_str(agent, "URLSearchParams Iterator", gc.nogc()).unbind();
    Object::from(prototype.get(agent))
        .internal_define_own_property(
            agent,
            PropertyKey::Symbol(WellKnownSymbols::ToStringTag.into()),
            PropertyDescriptor {
                value: Some(tag),
                writable: Some(false),
                enumerable: Some(false),
                configurable: Some(true),
                ..Default::default()
            },
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| {
            andromeda_core::RuntimeError::runtime_error(
                "Could not initialize URLSearchParams iterator prototype",
            )
        })?;
    let prototype = Global::new(agent, Object::from(prototype.get(agent)));
    agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap()
        .storage
        .borrow_mut()
        .insert(SearchParamsIteratorPrototype(prototype));

    // Wire static methods on URL constructor.
    if let Some(&(_, url_ctor_val)) = exports.iter().find(|&&(n, _)| n == "URL")
        && let Ok(url_ctor) = Object::try_from(url_ctor_val)
    {
        let ctor_scoped = url_ctor.scope(agent, gc.nogc());
        install_static_fn(
            agent,
            ctor_scoped.get(agent),
            "parse",
            url_static_parse,
            1,
            true,
            gc,
        )?;
        install_static_fn(
            agent,
            ctor_scoped.get(agent),
            "canParse",
            url_static_can_parse,
            1,
            true,
            gc,
        )?;
        install_static_fn(
            agent,
            ctor_scoped.get(agent),
            "createObjectURL",
            url_static_create_object_url,
            1,
            true,
            gc,
        )?;
        install_static_fn(
            agent,
            ctor_scoped.get(agent),
            "revokeObjectURL",
            url_static_revoke_object_url,
            1,
            true,
            gc,
        )?;
    }

    // Install URL, URLSearchParams, URLPattern on globalThis.
    let global = agent.current_global_object(gc.nogc()).unbind();
    let global_scoped = global.scope(agent, gc.nogc());
    for &(name, val) in &exports {
        define_value_property(agent, global_scoped.get(agent), name, val, false, gc)?;
    }

    // Expose __andromeda_blob_store.get(url) for ext-fetch blob URL resolution.
    let store_obj = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let store_scoped = store_obj.scope(agent, gc.nogc());
    install_static_fn(
        agent,
        Object::from(store_scoped.get(agent)),
        "get",
        blob_store_get,
        1,
        true,
        gc,
    )?;
    define_value_property(
        agent,
        global_scoped.get(agent),
        "__andromeda_blob_store",
        Value::from(store_scoped.get(agent)),
        false,
        gc,
    )?;

    Ok(exports)
}

#[derive(Default)]
pub struct URLExt;

impl URLExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:url",
            dependencies: &[],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const { &[ExtensionModule::native("andromeda:url", init_url_module)] },
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let dts_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        let generated = crate::url_module::DTS;
        if std::fs::read_to_string(&dts_path).ok().as_deref() != Some(generated) {
            std::fs::write(&dts_path, generated).expect("write module.d.ts");
        }
        assert!(generated.contains("declare module \"andromeda:url\""));
        assert!(generated.contains("export class URL"));
        assert!(generated.contains("export class URLSearchParams"));
        assert!(generated.contains("export class URLPattern"));
    }
}

#[cfg(test)]
mod conformance_tests {
    use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile, RuntimeOutput};
    use nova_vm::{
        ecmascript::{InternalMethods, PropertyKey, Value},
        engine::Bindable,
    };
    use std::sync::mpsc;

    fn run(source: &str) -> RuntimeOutput {
        let (sender, receiver) = mpsc::channel();
        let runtime = Runtime::try_new(
            RuntimeConfig {
                files: vec![RuntimeFile::Source {
                    path: "memory:///url-conformance.js".into(),
                    content: source.into(),
                }],
                extensions: vec![
                    andromeda_ext_file::FileExt::new_extension(),
                    super::URLExt::new_extension(),
                ],
                builtins: vec![],
                eventloop_handler: |(), _, _, _| {},
                macro_task_rx: receiver,
                no_strict: false,
                verbose: false,
                import_map: None,
                module_loader: None,
                pre_tick_hook: None,
                jsx_import_source: None,
            },
            HostData::new(sender),
        )
        .unwrap();
        let mut output = runtime.run();
        if let Err(andromeda_core::RuntimeFailure::JavaScript(error)) = output.result {
            let message = output.agent.run_in_realm(&output.realm_root, |agent, gc| {
                error
                    .value()
                    .string_repr(agent, gc)
                    .to_string_lossy(agent)
                    .into_owned()
            });
            panic!("{message}");
        }
        assert!(output.result.is_ok(), "{:?}", output.result);
        output
    }

    #[test]
    fn native_url_contracts() {
        run(include_str!("../tests/native-conformance.js"));
    }

    #[test]
    fn blob_urls_share_bytes_across_agents_and_expire_with_the_owner() {
        let mut owner = run(
            "globalThis.createdURL = URL.createObjectURL(new Blob(['shared'], {type:'text/plain'}));",
        );
        let url = owner
            .agent
            .run_in_realm(&owner.realm_root, |agent, mut gc| {
                let global = agent.current_global_object(gc.nogc()).unbind();
                let key = PropertyKey::from_static_str(agent, "createdURL", gc.nogc()).unbind();
                let value = global
                    .internal_get(agent, key, Value::from(global), gc.reborrow())
                    .unbind()
                    .unwrap();
                value
                    .to_string(agent, gc.reborrow())
                    .unwrap()
                    .to_string_lossy(agent)
                    .into_owned()
            });
        run(&format!(
            r#"
            const snapshot = globalThis.__andromeda_blob_store.get({url:?});
            if (!snapshot || snapshot.type !== 'text/plain') throw new Error('Blob URL was not shared');
            const bytes = new Uint8Array(await snapshot.arrayBuffer());
            if (bytes.length !== 6 || bytes[0] !== 115) throw new Error('Shared bytes were corrupted');
        "#
        ));
        drop(owner);
        run(&format!(
            r#"
            if (globalThis.__andromeda_blob_store.get({url:?}) !== undefined) throw new Error('Owned blob URL survived agent shutdown');
        "#
        ));
    }

    #[test]
    fn blob_urls_can_be_revoked_by_a_different_agent() {
        let mut owner =
            run("globalThis.createdURL = URL.createObjectURL(new Blob(['revocable']));");
        let url = owner
            .agent
            .run_in_realm(&owner.realm_root, |agent, mut gc| {
                let global = agent.current_global_object(gc.nogc()).unbind();
                let key = PropertyKey::from_static_str(agent, "createdURL", gc.nogc()).unbind();
                let value = global
                    .internal_get(agent, key, Value::from(global), gc.reborrow())
                    .unbind()
                    .unwrap();
                value
                    .to_string(agent, gc.reborrow())
                    .unwrap()
                    .to_string_lossy(agent)
                    .into_owned()
            });
        run(&format!("URL.revokeObjectURL({url:?});"));
        run(&format!(
            r#"
            if (globalThis.__andromeda_blob_store.get({url:?}) !== undefined) throw new Error('Revoked blob URL survived');
        "#
        ));
    }
    fn evaluate(output: &mut RuntimeOutput, source: &str) {
        output
            .agent
            .run_in_realm(&output.realm_root, |agent, mut gc| {
                let realm = agent.current_realm(gc.nogc());
                let source = nova_vm::ecmascript::String::from_str(agent, source, gc.nogc());
                let script =
                    nova_vm::ecmascript::parse_script(agent, source, realm, false, None, gc.nogc())
                        .unwrap();
                if let Err(error) =
                    nova_vm::ecmascript::script_evaluation(agent, script.unbind(), gc.reborrow())
                        .unbind()
                {
                    panic!(
                        "{}",
                        error.value().string_repr(agent, gc).to_string_lossy(agent)
                    );
                }
            });
    }

    fn retained_url(
        output: &mut RuntimeOutput,
        iterator: bool,
    ) -> std::sync::Weak<std::sync::Mutex<super::UrlState>> {
        output
            .agent
            .run_in_realm(&output.realm_root, |agent, mut gc| {
                let global = agent.current_global_object(gc.nogc()).unbind();
                let key = PropertyKey::from_static_str(agent, "keep", gc.nogc()).unbind();
                let value = global
                    .internal_get(agent, key, Value::from(global), gc.reborrow())
                    .unbind()
                    .unwrap();
                let mut object = nova_vm::ecmascript::EmbedderObject::try_from(value).unwrap();
                if iterator {
                    object = nova_vm::ecmascript::EmbedderObject::try_from(
                        object.get_internal_value(agent, 0),
                    )
                    .unwrap();
                }
                let owner = nova_vm::ecmascript::EmbedderObject::try_from(
                    object.get_internal_value(agent, 0),
                )
                .unwrap();
                std::sync::Arc::downgrade(&owner.data::<super::URL>(agent).unwrap().state)
            })
    }

    #[test]
    fn url_search_params_cycles_are_traced_and_collectible() {
        let mut output =
            run("globalThis.keep = new URL('https://example.test/?a=1').searchParams;");
        let state = retained_url(&mut output, false);
        output.agent.gc();
        assert!(state.upgrade().is_some(), "Associated URL was not traced");
        evaluate(&mut output, "keep.append('b', '2');");
        assert_eq!(
            state.upgrade().unwrap().lock().unwrap().url.search(),
            "?a=1&b=2"
        );
        evaluate(&mut output, "globalThis.keep = null;");
        output.agent.gc();
        assert!(
            state.upgrade().is_none(),
            "Unreachable URL cycle was retained"
        );
    }

    #[test]
    fn iterators_retain_their_owner_until_exhaustion() {
        let mut output =
            run("globalThis.keep = new URL('https://example.test/?a=1').searchParams.entries();");
        let state = retained_url(&mut output, true);
        output.agent.gc();
        assert!(state.upgrade().is_some(), "Iterator owner was not traced");
        evaluate(
            &mut output,
            r#"
            if (keep.next().value[0] !== 'a') throw new Error('Iterator state was lost');
            if (!keep.next().done) throw new Error('Iterator did not finish');
        "#,
        );
        output.agent.gc();
        assert!(
            state.upgrade().is_none(),
            "Finished iterator retained its owner"
        );
    }
}
