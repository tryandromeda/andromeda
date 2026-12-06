// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  type Rid = string;

  export function internal_tls_connect(
    host: string,
    port: number,
  ): Promise<Rid>;
  export function internal_tls_close(rid: Rid): Promise<string>;
  export function internal_tls_read(rid: Rid, len: number): Promise<string>;
  export function internal_tls_write(rid: Rid, data: string): Promise<string>;
  export function internal_tls_get_peer_certificate(rid: Rid): Promise<string>;
}
