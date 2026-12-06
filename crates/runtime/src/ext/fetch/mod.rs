// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{Extension, ExtensionOp};

mod decompress;

#[derive(Default)]
pub struct FetchExt;

impl FetchExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            name: "fetch",
            ops: vec![
                // Content-Encoding decompression, one layer per call
                ExtensionOp::new(
                    "internal_decompress",
                    decompress::internal_decompress,
                    2,
                    false,
                ),
                // Streaming decompression with a per-handle decoder
                ExtensionOp::new(
                    "internal_decompress_stream_new",
                    decompress::internal_decompress_stream_new,
                    1,
                    false,
                ),
                ExtensionOp::new(
                    "internal_decompress_stream_push",
                    decompress::internal_decompress_stream_push,
                    2,
                    false,
                ),
                ExtensionOp::new(
                    "internal_decompress_stream_finish",
                    decompress::internal_decompress_stream_finish,
                    1,
                    false,
                ),
            ],
            storage: None,
            files: vec![
                include_str!("./body/inner_body.ts"),
                include_str!("./body/extract.ts"),
                include_str!("./body/consume.ts"),
                include_str!("./body/body_mixin.ts"),
                include_str!("./headers.ts"),
                include_str!("./cors.ts"),
                include_str!("./response_filter.ts"),
                include_str!("./corp.ts"),
                include_str!("./mixed_content.ts"),
                include_str!("./sri.ts"),
                include_str!("./auth.ts"),
                include_str!("./cookies.ts"),
                include_str!("./http_cache.ts"),
                include_str!("./conn_pool.ts"),
                include_str!("./request.ts"),
                include_str!("./response.ts"),
                include_str!("./fetch.ts"),
            ],
        }
    }
}
