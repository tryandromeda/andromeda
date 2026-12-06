// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{collections::HashMap, io::Write};

use andromeda_core::HostData;
use encoding_rs::{CoderResult, Decoder, DecoderResult, Encoding, REPLACEMENT};
use flate2::{Decompress, FlushDecompress, Status, write};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, ExceptionType, JsResult, Value, uint8_array_from_slice,
    },
    engine::{Bindable, GcScope},
};

use crate::RuntimeMacroTask;

type BrotliDecoder = brotli::BrotliState<
    brotli::HeapAlloc<u8>,
    brotli::HeapAlloc<u32>,
    brotli::HeapAlloc<brotli::HuffmanCode>,
>;

enum Codec {
    GzipEncoder(write::GzEncoder<Vec<u8>>),
    ZlibEncoder(write::ZlibEncoder<Vec<u8>>),
    DeflateEncoder(write::DeflateEncoder<Vec<u8>>),
    BrotliEncoder(Option<Box<brotli::CompressorWriter<Vec<u8>>>>),
    GzipDecoder(write::GzDecoder<Vec<u8>>),
    DeflateDecoder {
        decoder: Decompress,
        ended: bool,
    },
    BrotliDecoder {
        decoder: Box<BrotliDecoder>,
        ended: bool,
    },
    TextDecoder {
        decoder: Box<Decoder>,
        fatal: bool,
    },
}
#[derive(Default)]
pub(super) struct CodecResources {
    next_id: u32,
    codecs: HashMap<u32, Codec>,
}

enum Output {
    Bytes(Vec<u8>),
    Text(String),
}

impl Codec {
    fn process(&mut self, input: &[u8], finish: bool) -> (Output, bool) {
        let mut output = Vec::new();
        let result = match self {
            Self::GzipEncoder(codec) => {
                let result = codec
                    .write_all(input)
                    .and_then(|()| if finish { codec.try_finish() } else { Ok(()) });
                output = std::mem::take(codec.get_mut());
                result.is_err()
            }
            Self::ZlibEncoder(codec) => {
                let result = codec
                    .write_all(input)
                    .and_then(|()| if finish { codec.try_finish() } else { Ok(()) });
                output = std::mem::take(codec.get_mut());
                result.is_err()
            }
            Self::DeflateEncoder(codec) => {
                let result = codec
                    .write_all(input)
                    .and_then(|()| if finish { codec.try_finish() } else { Ok(()) });
                output = std::mem::take(codec.get_mut());
                result.is_err()
            }
            Self::BrotliEncoder(codec) => {
                let result = codec.as_mut().unwrap().write_all(input);
                output = if finish {
                    (*codec.take().unwrap()).into_inner()
                } else {
                    std::mem::take(codec.as_mut().unwrap().get_mut())
                };
                result.is_err()
            }
            Self::GzipDecoder(codec) => {
                let result = codec
                    .write_all(input)
                    .and_then(|()| codec.flush())
                    .and_then(|()| if finish { codec.try_finish() } else { Ok(()) });
                output = std::mem::take(codec.get_mut());
                if result
                    .as_ref()
                    .is_err_and(|error| error.kind() != std::io::ErrorKind::WriteZero)
                {
                    output.clear();
                }
                result.is_err()
            }
            Self::DeflateDecoder { decoder, ended } => {
                let mut remaining = input;
                let mut invalid = *ended && !remaining.is_empty();
                while !*ended && !invalid {
                    let mut buffer = [0u8; 16384];
                    let before_in = decoder.total_in();
                    let before_out = decoder.total_out();
                    let status = decoder.decompress(
                        remaining,
                        &mut buffer,
                        if finish {
                            FlushDecompress::Finish
                        } else {
                            FlushDecompress::None
                        },
                    );
                    let read = (decoder.total_in() - before_in) as usize;
                    let written = (decoder.total_out() - before_out) as usize;
                    output.extend_from_slice(&buffer[..written]);
                    remaining = &remaining[read..];
                    match status {
                        Err(_) => {
                            output.clear();
                            invalid = true;
                        }
                        Ok(Status::StreamEnd) => {
                            *ended = true;
                            invalid = !remaining.is_empty();
                        }
                        Ok(_) if read == 0 && written == 0 => {
                            invalid = finish;
                            break;
                        }
                        Ok(_) => {}
                    }
                }
                invalid
            }
            Self::BrotliDecoder { decoder, ended } => {
                let mut available_in = input.len();
                let mut offset = 0;
                let mut invalid = *ended && !input.is_empty();
                while !*ended && !invalid {
                    let mut buffer = [0u8; 16384];
                    let mut available_out = buffer.len();
                    let mut written = 0;
                    let mut total_out = 0;
                    let status = brotli::BrotliDecompressStream(
                        &mut available_in,
                        &mut offset,
                        input,
                        &mut available_out,
                        &mut written,
                        &mut buffer,
                        &mut total_out,
                        decoder,
                    );
                    output.extend_from_slice(&buffer[..written]);
                    match status {
                        brotli::BrotliResult::ResultSuccess => {
                            *ended = true;
                            invalid = available_in != 0;
                        }
                        brotli::BrotliResult::ResultFailure => {
                            output.clear();
                            invalid = true;
                        }
                        brotli::BrotliResult::NeedsMoreInput => {
                            invalid = finish;
                            break;
                        }
                        brotli::BrotliResult::NeedsMoreOutput => {}
                    }
                }
                invalid
            }
            Self::TextDecoder { decoder, fatal } => {
                let mut text = String::new();
                let mut remaining = input;
                loop {
                    text.reserve(16384);
                    if *fatal {
                        let (status, read) = decoder
                            .decode_to_string_without_replacement(remaining, &mut text, finish);
                        remaining = &remaining[read..];
                        match status {
                            DecoderResult::InputEmpty => return (Output::Text(text), false),
                            DecoderResult::Malformed(_, _) => {
                                return (Output::Text(String::new()), true);
                            }
                            DecoderResult::OutputFull => {}
                        }
                    } else {
                        let (status, read, _) =
                            decoder.decode_to_string(remaining, &mut text, finish);
                        remaining = &remaining[read..];
                        if status == CoderResult::InputEmpty {
                            return (Output::Text(text), false);
                        }
                    }
                }
            }
        };
        (Output::Bytes(output), result)
    }
}

fn resources(agent: &Agent) -> std::cell::RefMut<'_, CodecResources> {
    let host = agent
        .get_host_data()
        .downcast_ref::<HostData<RuntimeMacroTask>>()
        .unwrap();
    std::cell::RefMut::map(host.storage.borrow_mut(), |storage| {
        storage.get_mut::<CodecResources>().unwrap()
    })
}

pub(super) fn encoding<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let label = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let label = label.to_string_lossy(agent).into_owned();
    let Some(encoding) =
        Encoding::for_label(label.as_bytes()).filter(|encoding| *encoding != REPLACEMENT)
    else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::RangeError,
            "Unknown or unsupported encoding",
            gc.into_nogc(),
        ));
    };
    Ok(Value::from_string(
        agent,
        encoding.name().to_ascii_lowercase(),
        gc.into_nogc(),
    ))
}

pub(super) fn create<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let kind = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let kind = kind.to_string_lossy(agent).into_owned();
    let format = args.get(1).to_string(agent, gc.reborrow()).unbind()?;
    let format = format.to_string_lossy(agent).into_owned();
    let level = flate2::Compression::default();
    let codec = match (kind.as_str(), format.as_str()) {
        ("compress", "gzip") => Codec::GzipEncoder(write::GzEncoder::new(Vec::new(), level)),
        ("compress", "deflate") => Codec::ZlibEncoder(write::ZlibEncoder::new(Vec::new(), level)),
        ("compress", "deflate-raw") => {
            Codec::DeflateEncoder(write::DeflateEncoder::new(Vec::new(), level))
        }
        ("compress", "brotli") => Codec::BrotliEncoder(Some(Box::new(
            brotli::CompressorWriter::new(Vec::new(), 4096, 5, 22),
        ))),
        ("decompress", "gzip") => Codec::GzipDecoder(write::GzDecoder::new(Vec::new())),
        ("decompress", "deflate" | "deflate-raw") => Codec::DeflateDecoder {
            decoder: Decompress::new(format == "deflate"),
            ended: false,
        },
        ("decompress", "brotli") => Codec::BrotliDecoder {
            decoder: Box::new(BrotliDecoder::new_strict(
                Default::default(),
                Default::default(),
                Default::default(),
            )),
            ended: false,
        },
        ("decode", _) => {
            let Some(encoding) =
                Encoding::for_label(format.as_bytes()).filter(|encoding| *encoding != REPLACEMENT)
            else {
                return Err(agent.throw_exception_with_static_message(
                    ExceptionType::RangeError,
                    "Unknown or unsupported encoding",
                    gc.into_nogc(),
                ));
            };
            let decoder = if args.get(3) == Value::Boolean(true) {
                encoding.new_decoder_without_bom_handling()
            } else {
                encoding.new_decoder_with_bom_removal()
            };
            Codec::TextDecoder {
                decoder: Box::new(decoder),
                fatal: args.get(2) == Value::Boolean(true),
            }
        }
        _ => {
            return Err(agent.throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Unsupported compression format",
                gc.into_nogc(),
            ));
        }
    };
    let id = {
        let mut resources = resources(agent);
        resources.next_id += 1;
        let id = resources.next_id;
        resources.codecs.insert(id, codec);
        id
    };
    Ok(Value::from(id))
}

pub(super) fn process<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let id = args.get(0).to_uint32(agent, gc.reborrow()).unbind()?;
    let gc = gc.into_nogc();
    let Value::ArrayBuffer(input) = args.get(1).bind(gc) else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Expected an ArrayBuffer",
            gc,
        ));
    };
    if input.is_detached(agent) {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Detached input buffer",
            gc,
        ));
    }
    let input = input.as_slice(agent).to_vec();
    let finish = args.get(2) == Value::Boolean(true);
    let result = {
        let mut resources = resources(agent);
        let result = resources
            .codecs
            .get_mut(&id)
            .map(|codec| codec.process(&input, finish));
        if finish || result.as_ref().is_some_and(|(_, invalid)| *invalid) {
            resources.codecs.remove(&id);
        }
        result
    };
    let Some((output, invalid)) = result else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Codec is closed",
            gc,
        ));
    };
    let output = match output {
        Output::Bytes(bytes) => Value::from(uint8_array_from_slice(agent, &bytes, gc)?),
        Output::Text(text) => Value::from_string(agent, text, gc),
    };
    Ok(Array::from_slice(agent, &[output, Value::Boolean(invalid)], gc).into())
}

pub(super) fn release<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let id = args.get(0).to_uint32(agent, gc)?;
    resources(agent).codecs.remove(&id);
    Ok(Value::Undefined)
}
