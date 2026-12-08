use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use nova_vm::{
    ecmascript::{AgentOptions, DefaultHostHooks, EmbedderObject, GcAgent, Value},
    engine::{Bindable, Global},
};

struct Probe(Arc<AtomicUsize>);
impl Drop for Probe {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}

#[test]
fn native_internal_references_survive_compaction_and_release_with_the_owner() {
    let drops = Arc::new(AtomicUsize::new(0));
    let mut agent = GcAgent::new(AgentOptions::default(), &DefaultHostHooks);
    let realm = agent.create_default_realm();
    let root = agent.run_in_realm(&realm, |agent, gc| {
        let _garbage = EmbedderObject::new(agent, (), None, gc.nogc());
        let inner = EmbedderObject::new(agent, Probe(drops.clone()), None, gc.nogc());
        let outer = EmbedderObject::new(agent, (), None, gc.nogc());
        outer.set_internal_value(agent, 2, inner.into());
        assert!(outer.get_internal_value(agent, 0).is_undefined());
        Global::new(agent, outer.unbind())
    });
    agent.gc();
    assert_eq!(drops.load(Ordering::Relaxed), 0);
    agent.run_in_realm(&realm, |agent, gc| {
        let owner = root.get(agent, gc.nogc());
        let inner = EmbedderObject::try_from(owner.get_internal_value(agent, 2)).unwrap();
        assert!(inner.has_data::<Probe>(agent));
        owner.set_internal_value(agent, 2, Value::Undefined);
    });
    agent.gc();
    assert_eq!(drops.load(Ordering::Relaxed), 1);
    agent.run_in_realm(&realm, |agent, _gc| {
        root.take(agent);
    });
    agent.gc();
    assert_eq!(drops.load(Ordering::Relaxed), 1);
}
