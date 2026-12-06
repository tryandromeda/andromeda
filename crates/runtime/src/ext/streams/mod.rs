// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod codecs;

use andromeda_core::{Extension, ExtensionOp};
use std::sync::LazyLock;

// The files share private state without exposing implementation details globally.
static SOURCE: LazyLock<String> = LazyLock::new(|| {
    [
        include_str!("helpers.ts"),
        include_str!("readable_stream.ts"),
        include_str!("writable_stream.ts"),
        include_str!("readable_pipe.ts"),
        include_str!("transform_stream.ts"),
        include_str!("queuing_strategy.ts"),
        include_str!("codec_stream.ts"),
        include_str!("globals.ts"),
        include_str!("transfer.ts"),
    ]
    .join("\n")
});

#[derive(Default)]
pub struct StreamsExt;

impl StreamsExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            modules: &[],
            name: "streams",
            ops: vec![
                ExtensionOp::new("internal_stream_encoding", codecs::encoding, 1, false),
                ExtensionOp::new("internal_stream_codec_create", codecs::create, 4, false),
                ExtensionOp::new("internal_stream_codec_process", codecs::process, 3, false),
                ExtensionOp::new("internal_stream_codec_release", codecs::release, 1, false),
            ],
            storage: Some(Box::new(|storage| {
                storage.insert(codecs::CodecResources::default());
            })),
            files: vec![SOURCE.as_str()],
        }
    }
}
