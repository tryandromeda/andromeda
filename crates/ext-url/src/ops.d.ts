// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `internal_url_parse` function to parse a URL string.
   */
  export function internal_url_parse(url: string, base: string): string;

  /**
   * The `internal_url_parse_no_base` function to parse a URL string without a base URL.
   */
  export function internal_url_parse_no_base(url: string): string;
  export function internal_url_get_origin(url: string): string;
  export function internal_url_set_hostname(url: string, v: string): string;
  export function internal_url_set_port(url: string, v: string): string;
  export function internal_url_set_pathname(url: string, v: string): string;
  export function internal_url_set_search(url: string, v: string): string;
  export function internal_url_set_hash(url: string, v: string): string;
  export function internal_url_set_username(url: string, v: string): string;
  export function internal_url_set_password(url: string, v: string): string;

  /**
   * The `internal_url_get_protocol` function returns the protocol (scheme) of a URL string.
   */
  export function internal_url_get_protocol(url: string): string;

  /**
   * The `internal_url_get_username` function returns the username of a URL string.
   */
  export function internal_url_get_username(url: string): string;

  /**
   * The `internal_url_get_password` function returns the password of a URL string.
   */
  export function internal_url_get_password(url: string): string;

  /**
   * The `internal_url_get_host` function returns the host of a URL string.
   */
  export function internal_url_get_host(url: string): string;

  /**
   * The `internal_url_get_hostname` function returns the hostname of a URL string.
   */
  export function internal_url_get_hostname(url: string): string;

  /**
   * The `internal_url_get_port` function returns the port of a URL string.
   */
  export function internal_url_get_port(url: string): string;

  /**
   * The `internal_url_get_pathname` function returns the pathname of a URL string.
   */
  export function internal_url_get_pathname(url: string): string;

  /**
   * The `internal_url_get_search` function returns the search of a URL string.
   */
  export function internal_url_get_search(url: string): string;

  /**
   * The `internal_url_get_hash` function returns the hash of a URL string.
   */
  export function internal_url_get_hash(url: string): string;

  export function internal_url_form_parse(query: string): string;
  export function internal_url_form_serialize(pairs: string): string;
  export function internal_url_pattern_parse(input: string): string;
  export function internal_url_pattern_exec(id: number, input: string, test: boolean): string;
  export function internal_url_pattern_release(id: number): void;
}
