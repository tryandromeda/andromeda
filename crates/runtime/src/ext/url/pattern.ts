// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type PatternComponent =
  | "protocol"
  | "username"
  | "password"
  | "hostname"
  | "port"
  | "pathname"
  | "search"
  | "hash";
const patternComponents: PatternComponent[] = [
  "protocol",
  "username",
  "password",
  "hostname",
  "port",
  "pathname",
  "search",
  "hash",
];
const patternDictionaryMembers = [
  "baseURL",
  "hash",
  "hostname",
  "password",
  "pathname",
  "port",
  "protocol",
  "search",
  "username",
];
type PatternState = { data: any };
const collectedPatterns = new FinalizationRegistry<number>((id) =>
  __andromeda__.internal_url_pattern_release(id)
);
const patterns = new WeakMap<object, PatternState>();
function patternState(value: any): PatternState {
  const state = urlObject(value) ? patterns.get(value) : undefined;
  if (!state) throw new TypeError("Illegal invocation");
  return state;
}
function patternInput(value: any): any {
  if (value == null) return {};
  if (!urlObject(value)) return urlString(value);
  const init: Record<string, string> = {};
  for (const name of patternDictionaryMembers) {
    const member = value[name];
    if (member !== undefined) init[name] = urlString(member);
  }
  return init;
}
function patternOptions(value: any): boolean {
  if (value != null && !urlObject(value)) {
    throw new TypeError("Expected URLPatternOptions");
  }
  return Boolean(value?.ignoreCase);
}
function patternMatch(
  receiver: any,
  inputValue: any,
  base: any,
  groups: boolean,
): any {
  const state = patternState(receiver);
  const input = patternInput(inputValue);
  const baseURL = base === undefined ? undefined : urlString(base);
  const value = urlParseJSON(
    __andromeda__.internal_url_pattern_exec(
      state.data.id,
      urlStringifyJSON({ input, baseURL }),
      !groups,
    ),
  );
  if (!groups) return value;
  if (value === null) return null;
  const result: any = {
    inputs: baseURL === undefined ? [input] : [input, baseURL],
  };
  for (const component of patternComponents) {
    const captures = {};
    for (const name of state.data[component].groupNameList) {
      Object.defineProperty(captures, name, {
        value: value[component].groups[name] ?? undefined,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    result[component] = { input: value[component].input, groups: captures };
  }
  return result;
}

class URLPattern {
  constructor(
    input: any = undefined,
    baseOrOptions: any = undefined,
    options: any = undefined,
  ) {
    input = patternInput(input);
    let baseURL: string | undefined;
    let settings = options;
    if (
      arguments.length < 3 &&
      (baseOrOptions == null || urlObject(baseOrOptions))
    ) {
      settings = baseOrOptions;
    } else baseURL = urlString(baseOrOptions);
    const ignoreCase = patternOptions(settings);
    const data = urlParseJSON(
      __andromeda__.internal_url_pattern_parse(
        urlStringifyJSON({ input, baseURL, ignoreCase }),
      ),
    );
    const state = { data };
    patterns.set(this, state);
    collectedPatterns.register(state, data.id, state);
  }
  test(input: any = undefined, baseURL: any = undefined): boolean {
    return patternMatch(this, input, baseURL, false);
  }
  exec(input: any = undefined, baseURL: any = undefined): any {
    return patternMatch(this, input, baseURL, true);
  }
  get protocol(): string {
    return patternState(this).data.protocol.patternString;
  }
  get username(): string {
    return patternState(this).data.username.patternString;
  }
  get password(): string {
    return patternState(this).data.password.patternString;
  }
  get hostname(): string {
    return patternState(this).data.hostname.patternString;
  }
  get port(): string {
    return patternState(this).data.port.patternString;
  }
  get pathname(): string {
    return patternState(this).data.pathname.patternString;
  }
  get search(): string {
    return patternState(this).data.search.patternString;
  }
  get hash(): string {
    return patternState(this).data.hash.patternString;
  }
  get hasRegExpGroups(): boolean {
    return patternState(this).data.hasRegexpGroups;
  }
}
webidl.configureInterface(URLPattern);
Object.defineProperty(globalThis, "URLPattern", {
  value: URLPattern,
  writable: true,
  configurable: true,
});
