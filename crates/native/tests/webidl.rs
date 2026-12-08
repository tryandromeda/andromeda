use std::sync::mpsc;

use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_native::{native_class, native_fn, native_module};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, Object, Value},
    engine::GcScope,
};
use std::sync::atomic::{AtomicUsize, Ordering};
static CONSTRUCTIONS: AtomicUsize = AtomicUsize::new(0);

#[native_module("test:webidl")]
mod fixture {
    use super::*;

    #[native_fn]
    pub fn collect(agent: &mut Agent, gc: &mut GcScope<'_, '_>) {
        agent.gc(gc.reborrow());
    }
    #[native_fn]
    pub fn constructions() -> f64 {
        CONSTRUCTIONS.load(Ordering::Relaxed) as f64
    }

    fn prepare_arguments(
        agent: &mut Agent,
        mut args: ArgumentsList,
        gc: &mut GcScope<'_, '_>,
    ) -> Result<Vec<Value<'static>>, andromeda_native::JsError> {
        args.with_scoped(
            agent,
            |agent, args, mut gc| {
                use nova_vm::engine::Bindable;
                let value = args
                    .get(agent, 0, gc.nogc())
                    .unbind()
                    .to_string(agent, gc.reborrow())
                    .unbind()
                    .map_err(|error| andromeda_native::JsError::value(error.value()))?;
                Ok(vec![Value::from(value)])
            },
            gc.reborrow(),
        )
    }
    #[derive(Clone)]

    pub struct Example {
        value: String,
    }

    #[native_class]
    #[js(webidl)]
    impl Example {
        #[constructor]
        #[js(preconvert = "prepare_arguments")]
        pub fn new(value: String) -> Self {
            CONSTRUCTIONS.fetch_add(1, Ordering::Relaxed);
            Self { value }
        }

        #[getter]
        pub fn value(&self) -> String {
            self.value.clone()
        }

        pub fn accept(&self, value: String, optional: Option<String>) -> String {
            format!("{}{}", value, optional.unwrap_or_default())
        }

        pub fn handle(&self, value: Value<'static>, _coercion: String) -> Value<'static> {
            value
        }
        pub fn late_handle(&self, _coercion: String, value: Value<'static>) -> Value<'static> {
            value
        }

        pub fn optional_handle(
            &self,
            value: Option<Object<'static>>,
            _coercion: String,
        ) -> Option<Object<'static>> {
            value
        }

        pub fn index(&self, value: u32) -> f64 {
            f64::from(value)
        }

        pub fn optional_index(&self, value: Option<u32>) -> Option<f64> {
            value.map(f64::from)
        }

        #[js(promise)]
        pub fn promise(&self, value: String) -> Result<(), andromeda_native::JsError> {
            Err(andromeda_native::JsError::type_error(value))
        }

        #[js(instance, required = 1)]
        pub fn echo(_this: Value<'static>, value: String) -> String {
            value
        }
    }
}

#[test]
fn native_webidl_interfaces_preserve_descriptors_arity_and_subclasses() {
    let source = r#"
import { Example, collect, constructions } from 'test:webidl';
function assert(value, message) { if (!value) throw new Error(message); }
function throws(callback) {
    let caught = false;
    try { callback(); } catch (error) { caught = error instanceof TypeError; }
    assert(caught, 'Expected TypeError');
}
class Child extends Example {}
const sample = new Child('hello');
let converted = false;
const beforeConstruction = constructions();
const customPrototype = {};
const NewTarget = function() {}.bind(null);
Object.defineProperty(NewTarget, 'prototype', {
    get() {
        assert(converted, 'Constructor prototype was read before argument conversion');
        assert(constructions() === beforeConstruction, 'Constructor steps ran before prototype lookup');
        collect();
        return customPrototype;
    },
});
const constructed = Reflect.construct(Example, [{ toString() { converted = true; return 'typed'; } }], NewTarget);
assert(Object.getPrototypeOf(constructed) === customPrototype, 'Explicit constructor prototype lost');
let dead = new Example('garbage');
const moving = new Example('alive');
dead = null;
assert(moving.accept({ toString() { collect(); return 'after'; } }) === 'after', 'Receiver was not refreshed after GC during conversion');
let garbage = Array.from({ length: 100 }, () => ({}));
const payload = { marker: 42 };
garbage = null;
const coercion = { toString() { collect(); return 'converted'; } };
assert(sample.handle(payload, coercion) === payload, 'Raw Value argument was not rooted across conversion');
assert(sample.optional_handle(payload, coercion) === payload, 'Optional Object argument was not rooted across conversion');
let laterGarbage = Array.from({ length: 100 }, () => ({}));
const laterPayload = { marker: 73 };
laterGarbage = null;
assert(sample.late_handle(coercion, laterPayload) === laterPayload, 'Unconverted later input was not rooted before earlier coercion');

assert(sample instanceof Child && sample instanceof Example, 'Subclass prototype lost');
assert(sample.value === 'hello', 'Subclass state lost');
assert(Example.length === 1 && Example.prototype.accept.length === 1, 'Incorrect function length');
throws(() => new Example());
throws(() => sample.accept());
assert(sample.accept('a', 'b') === 'ab', 'Optional arguments lost');
assert(sample.accept('x', null) === 'xnull', 'Null was treated as an omitted argument');
assert(sample.index(-1) === 4294967295 && sample.index(4294967297) === 1, 'WebIDL integer conversion must wrap');
assert(sample.optional_index(-1) === 4294967295 && sample.optional_index(null) === 0 && sample.optional_index() === null, 'Optional WebIDL integer conversion must wrap and preserve omission');
assert(sample.echo('echo') === 'echo' && !Object.hasOwn(Example, 'echo'), 'Raw receiver instance method was registered static');
throws(() => sample.echo());
assert(Object.getOwnPropertyDescriptor(Example.prototype, 'value').enumerable, 'Attributes must be enumerable');
assert(Object.getOwnPropertyDescriptor(Example.prototype, 'accept').enumerable, 'Operations must be enumerable');
assert(Object.prototype.toString.call(sample) === '[object Example]', 'Interface tag lost');
const tag = Object.getOwnPropertyDescriptor(Example.prototype, Symbol.toStringTag);
assert(!tag.writable && !tag.enumerable && tag.configurable, 'Incorrect interface tag descriptor');
assert(!Object.getOwnPropertyDescriptor(Example.prototype, 'constructor').enumerable, 'Constructor must not enumerate');
const conversion = sample.promise(Symbol());
assert(conversion instanceof Promise, 'Argument conversion must return a rejected promise');
await conversion.then(() => { throw new Error('Expected rejection'); }, error => assert(error instanceof TypeError, 'Wrong conversion rejection'));
const required = sample.promise();
assert(required instanceof Promise, 'Missing arguments must reject');
await required.catch(error => assert(error instanceof TypeError, 'Wrong missing-argument rejection'));
"#;
    let (sender, receiver) = mpsc::channel::<andromeda_core::MacroTask<()>>();
    let runtime = Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files: vec![RuntimeFile::Source {
                path: "native-webidl.js".into(),
                content: source.into(),
            }],
            verbose: false,
            extensions: vec![fixture::new_extension()],
            builtins: vec![],
            eventloop_handler: |(), _, _, _| {},
            macro_task_rx: receiver,
            import_map: None,
            module_loader: None,
            pre_tick_hook: None,
            jsx_import_source: None,
        },
        HostData::new(sender),
    )
    .unwrap();
    let mut output = runtime.run();
    let result = output.result;
    if let Err(andromeda_core::RuntimeFailure::JavaScript(error)) = result {
        output.agent.run_in_realm(&output.realm_root, |agent, gc| {
            panic!("{}", error.to_string(agent, gc).to_string_lossy(agent))
        });
    }

    assert!(result.is_ok(), "{result:?}");
}
