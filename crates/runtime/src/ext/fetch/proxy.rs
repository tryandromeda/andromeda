// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::HostData;
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, JsResult, String as NovaString, Value},
    engine::{Bindable, GcScope},
};

use crate::RuntimeMacroTask;

#[derive(Default)]
pub struct FetchProxySettings {
    pub http: Option<String>,
    pub https: Option<String>,
    pub bypass: Vec<String>,
}

#[derive(Default)]
pub enum FetchProxyPolicy {
    #[default]
    Direct,
    Static(FetchProxySettings),
    /// Resolve settings each time Fetch selects a transport.
    Resolver(Box<dyn Fn() -> FetchProxySettings>),
}

impl FetchProxySettings {
    fn proxy_for(&self, protocol: &str, hostname: &str, port: u16) -> Option<&str> {
        let proxy = match protocol {
            "http:" => self.http.as_deref(),
            "https:" => self.https.as_deref(),
            _ => None,
        }?;
        let hostname = hostname.to_ascii_lowercase();
        let host_port = format!("{hostname}:{port}");
        let bypassed = self.bypass.iter().any(|rule| {
            let rule = rule.trim().to_ascii_lowercase();
            !rule.is_empty()
                && (rule == "*"
                    || rule == hostname
                    || rule == host_port
                    || if rule.starts_with('.') {
                        hostname.ends_with(&rule)
                    } else {
                        hostname
                            .strip_suffix(&rule)
                            .is_some_and(|prefix| prefix.ends_with('.'))
                    })
        });
        (!bypassed).then_some(proxy)
    }
}

impl FetchProxyPolicy {
    fn proxy_for(&self, protocol: &str, hostname: &str, port: u16) -> Option<String> {
        match self {
            Self::Direct => None,
            Self::Static(settings) => settings
                .proxy_for(protocol, hostname, port)
                .map(str::to_owned),
            Self::Resolver(resolve) => resolve()
                .proxy_for(protocol, hostname, port)
                .map(str::to_owned),
        }
    }

    pub(crate) fn resolve<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let (Ok(protocol), Ok(hostname), Value::Integer(port)) = (
            NovaString::try_from(args.get(0)),
            NovaString::try_from(args.get(1)),
            args.get(2),
        ) else {
            return Ok(Value::Undefined);
        };
        let Ok(port) = u16::try_from(port.into_i64()) else {
            return Ok(Value::Undefined);
        };
        let proxy = agent
            .get_host_data()
            .downcast_ref::<HostData<RuntimeMacroTask>>()
            .and_then(|host| {
                host.storage.borrow().get::<Self>()?.proxy_for(
                    &protocol.to_string_lossy(agent),
                    &hostname.to_string_lossy(agent),
                    port,
                )
            });
        match proxy {
            Some(proxy) => Ok(Value::from_string(agent, proxy, gc.nogc()).unbind()),
            None => Ok(Value::Undefined),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, rc::Rc};

    use crate::ext::fetch::{FetchProxyPolicy, FetchProxySettings};

    #[test]
    fn selects_proxy_by_protocol_and_respects_bypass_rules() {
        let mut settings = FetchProxySettings {
            http: Some("http://plain.proxy".into()),
            https: Some("http://secure.proxy".into()),
            bypass: vec![
                " example.test ".into(),
                ".internal.test".into(),
                "local.test:8080".into(),
            ],
        };
        assert_eq!(
            settings.proxy_for("http:", "external.test", 80),
            Some("http://plain.proxy")
        );
        assert_eq!(
            settings.proxy_for("https:", "external.test", 443),
            Some("http://secure.proxy")
        );
        assert_eq!(settings.proxy_for("https:", "SUB.EXAMPLE.TEST", 443), None);
        assert_eq!(settings.proxy_for("http:", "sub.internal.test", 80), None);
        assert_eq!(settings.proxy_for("http:", "local.test", 8080), None);
        assert_eq!(
            settings.proxy_for("http:", "local.test", 80),
            Some("http://plain.proxy")
        );
        settings.bypass.push("*".into());
        assert_eq!(settings.proxy_for("http:", "external.test", 80), None);
    }

    #[test]
    fn resolver_observes_host_updates() {
        let proxy = Rc::new(RefCell::new(None));
        let host_proxy = proxy.clone();
        let policy = FetchProxyPolicy::Resolver(Box::new(move || FetchProxySettings {
            http: host_proxy.borrow().clone(),
            ..FetchProxySettings::default()
        }));
        assert_eq!(policy.proxy_for("http:", "external.test", 80), None);
        *proxy.borrow_mut() = Some("http://plain.proxy".into());
        assert_eq!(
            policy.proxy_for("http:", "external.test", 80).as_deref(),
            Some("http://plain.proxy")
        );
    }
}
