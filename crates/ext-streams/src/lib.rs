// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod codecs;

use andromeda_core::{Extension, ExtensionOp};

#[derive(Default)]
pub struct StreamsExt;

impl StreamsExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            modules: &[],
            id: "andromeda:streams",
            dependencies: &["andromeda:web"],
            ops: vec![
                ExtensionOp::new("internal_stream_encoding", codecs::encoding, 1, false),
                ExtensionOp::new("internal_stream_codec_create", codecs::create, 4, false),
                ExtensionOp::new("internal_stream_codec_process", codecs::process, 3, false),
                ExtensionOp::new("internal_stream_codec_release", codecs::release, 1, false),
            ],
            storage: Some(Box::new(|storage| {
                storage.insert(codecs::CodecResources::default());
            })),
            // The files share private state without exposing implementation details globally.
            files: vec![concat!(
                include_str!("helpers.ts"),
                "\n",
                include_str!("readable_stream.ts"),
                "\n",
                include_str!("writable_stream.ts"),
                "\n",
                include_str!("readable_pipe.ts"),
                "\n",
                include_str!("transform_stream.ts"),
                "\n",
                include_str!("queuing_strategy.ts"),
                "\n",
                include_str!("codec_stream.ts"),
                "\n",
                include_str!("globals.ts"),
                "\n",
                include_str!("transfer.ts"),
            )],
        }
    }
}
