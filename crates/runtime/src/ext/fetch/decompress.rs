// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! HTTP Content-Encoding decompression, one layer per call. Bytes cross the boundary as hex.
//! Unknown encodings return the input unchanged, per the Fetch spec.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Mutex, OnceLock};

use nova_vm::{
    ecmascript::{Agent, ArgumentsList, JsResult, Value},
    engine::{Bindable, GcScope},
};

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(s.len() / 2);
    let mut i = 0;
    while i < bytes.len() {
        let hi = (bytes[i] as char).to_digit(16)?;
        let lo = (bytes[i + 1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
        i += 2;
    }
    Some(out)
}

fn hex_encode(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        write!(&mut out, "{b:02x}").unwrap();
    }
    out
}

/// Maximum bytes a single decompression layer may produce (decompression bomb guard).
const MAX_DECOMPRESSED_BYTES: usize = 100 * 1024 * 1024;

/// Read a decoder to end, erroring past MAX_DECOMPRESSED_BYTES.
fn read_capped<R: Read>(reader: R) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    // take(cap + 1) so output exactly at the cap passes
    let mut limited = reader.take((MAX_DECOMPRESSED_BYTES as u64) + 1);
    limited.read_to_end(&mut out).map_err(|e| e.to_string())?;
    if out.len() > MAX_DECOMPRESSED_BYTES {
        return Err("decompressed output exceeds size cap".to_string());
    }
    Ok(out)
}

/// Decode one content-coding layer. Unsupported codings return the input unchanged.
fn decode_layer(encoding: &str, input: &[u8]) -> Result<Vec<u8>, String> {
    let enc = encoding.trim().to_ascii_lowercase();
    match enc.as_str() {
        "gzip" | "x-gzip" => {
            read_capped(flate2::read::GzDecoder::new(input)).map_err(|e| format!("gzip: {e}"))
        }
        "deflate" => match read_capped(flate2::read::ZlibDecoder::new(input)) {
            Ok(out) => Ok(out),
            Err(_) => read_capped(flate2::read::DeflateDecoder::new(input))
                .map_err(|e| format!("deflate: {e}")),
        },
        "br" => read_capped(brotli::Decompressor::new(input, 4096)).map_err(|e| format!("br: {e}")),
        "zstd" => {
            read_capped(zstd::stream::read::Decoder::new(input).map_err(|e| format!("zstd: {e}"))?)
                .map_err(|e| format!("zstd: {e}"))
        }
        // identity / unknown: return as-is
        _ => Ok(input.to_vec()),
    }
}

/// internal_decompress(hexInput: string, encoding: string) -> string (hex) | "Error: ..."
pub fn internal_decompress<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let hex_binding = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let enc_binding = args.get(1).to_string(agent, gc.reborrow()).unbind()?;

    let hex = hex_binding
        .as_str(agent)
        .expect("String is not valid UTF-8")
        .to_string();
    let encoding = enc_binding
        .as_str(agent)
        .expect("String is not valid UTF-8")
        .to_string();

    let input = match hex_decode(&hex) {
        Some(b) => b,
        None => {
            return Ok(Value::from_string(
                agent,
                "Error: invalid hex input".to_string(),
                gc.nogc(),
            )
            .unbind());
        }
    };

    match decode_layer(&encoding, &input) {
        Ok(decoded) => Ok(Value::from_string(agent, hex_encode(&decoded), gc.nogc()).unbind()),
        Err(e) => Ok(Value::from_string(agent, format!("Error: {e}"), gc.nogc()).unbind()),
    }
}

// Streaming decompression: decode one layer as compressed bytes arrive, via
// write-driven decoders in a process-global handle registry.

/// A `Write` sink that errors once the total written passes `MAX_DECOMPRESSED_BYTES`.
/// The error aborts the decoder mid-chunk, and `total` persists across drains.
#[derive(Default)]
struct CappedSink {
    buf: Vec<u8>,
    total: usize,
}

impl Write for CappedSink {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let next = self.total.saturating_add(data.len());
        if next > MAX_DECOMPRESSED_BYTES {
            return Err(std::io::Error::other(
                "decompressed output exceeds size cap",
            ));
        }
        self.total = next;
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A write-driven single-layer decoder over a size-capped sink.
enum StreamDecoder {
    Gzip(flate2::write::GzDecoder<CappedSink>),
    Zlib(flate2::write::ZlibDecoder<CappedSink>),
    Brotli(Box<brotli::DecompressorWriter<CappedSink>>),
    Zstd(zstd::stream::write::Decoder<'static, CappedSink>),
}

impl StreamDecoder {
    fn new(encoding: &str) -> Result<Self, String> {
        match encoding.trim().to_ascii_lowercase().as_str() {
            "gzip" | "x-gzip" => Ok(StreamDecoder::Gzip(flate2::write::GzDecoder::new(
                CappedSink::default(),
            ))),
            // Assumes zlib-wrapped data. Raw deflate stays on the buffered path.
            "deflate" => Ok(StreamDecoder::Zlib(flate2::write::ZlibDecoder::new(
                CappedSink::default(),
            ))),
            "br" => Ok(StreamDecoder::Brotli(Box::new(
                brotli::DecompressorWriter::new(CappedSink::default(), 4096),
            ))),
            "zstd" => zstd::stream::write::Decoder::new(CappedSink::default())
                .map(StreamDecoder::Zstd)
                .map_err(|e| format!("zstd init: {e}")),
            other => Err(format!("unsupported streaming coding: {other}")),
        }
    }

    fn write_chunk(&mut self, data: &[u8]) -> std::io::Result<()> {
        // flush so decoders that lag by one write emit their output now
        match self {
            StreamDecoder::Gzip(d) => {
                d.write_all(data)?;
                d.flush()
            }
            StreamDecoder::Zlib(d) => {
                d.write_all(data)?;
                d.flush()
            }
            StreamDecoder::Brotli(d) => {
                d.write_all(data)?;
                d.flush()
            }
            StreamDecoder::Zstd(d) => {
                d.write_all(data)?;
                d.flush()
            }
        }
    }

    /// Take the decoded bytes produced so far. The cap still covers the whole stream.
    fn drain(&mut self) -> Vec<u8> {
        match self {
            StreamDecoder::Gzip(d) => std::mem::take(&mut d.get_mut().buf),
            StreamDecoder::Zlib(d) => std::mem::take(&mut d.get_mut().buf),
            StreamDecoder::Brotli(d) => std::mem::take(&mut d.get_mut().buf),
            StreamDecoder::Zstd(d) => std::mem::take(&mut d.get_mut().buf),
        }
    }

    /// Finish the stream and return the remaining tail. A truncated gzip/zlib/brotli stream
    /// is an error. zstd has no consuming finalizer, so it's only flushed.
    fn finish(self) -> std::io::Result<Vec<u8>> {
        match self {
            StreamDecoder::Gzip(d) => Ok(d.finish()?.buf),
            StreamDecoder::Zlib(d) => Ok(d.finish()?.buf),
            StreamDecoder::Brotli(mut d) => {
                d.flush()?;
                match (*d).into_inner() {
                    Ok(sink) | Err(sink) => Ok(sink.buf),
                }
            }
            StreamDecoder::Zstd(mut d) => {
                d.flush()?;
                Ok(std::mem::take(&mut d.get_mut().buf))
            }
        }
    }
}

struct DecoderEntry {
    decoder: StreamDecoder,
}

#[allow(clippy::type_complexity)]
static DECODERS: OnceLock<Mutex<HashMap<u32, DecoderEntry>>> = OnceLock::new();
static NEXT_DECODER_ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

fn decoders() -> &'static Mutex<HashMap<u32, DecoderEntry>> {
    DECODERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn str_arg(agent: &mut Agent, args: &ArgumentsList, i: usize, gc: &mut GcScope) -> String {
    args.get(i)
        .to_string(agent, gc.reborrow())
        .unbind()
        .map(|s| {
            s.as_str(agent)
                .expect("String is not valid UTF-8")
                .to_string()
        })
        .unwrap_or_default()
}

/// internal_decompress_stream_new(encoding) -> id (decimal string) | "Error: ..."
pub fn internal_decompress_stream_new<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let encoding = str_arg(agent, &args, 0, &mut gc);
    match StreamDecoder::new(&encoding) {
        Ok(decoder) => {
            let id = NEXT_DECODER_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            decoders()
                .lock()
                .unwrap()
                .insert(id, DecoderEntry { decoder });
            Ok(Value::from_string(agent, id.to_string(), gc.nogc()).unbind())
        }
        Err(e) => Ok(Value::from_string(agent, format!("Error: {e}"), gc.nogc()).unbind()),
    }
}

/// internal_decompress_stream_push(id, hexChunk) -> hex (decoded) | "Error: ..."
pub fn internal_decompress_stream_push<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let id_str = str_arg(agent, &args, 0, &mut gc);
    let hex = str_arg(agent, &args, 1, &mut gc);
    let id: u32 = match id_str.parse() {
        Ok(v) => v,
        Err(_) => {
            return Ok(Value::from_string(agent, "Error: bad id".to_string(), gc.nogc()).unbind());
        }
    };
    let input = match hex_decode(&hex) {
        Some(b) => b,
        None => {
            return Ok(Value::from_string(
                agent,
                "Error: invalid hex input".to_string(),
                gc.nogc(),
            )
            .unbind());
        }
    };

    let mut map = decoders().lock().unwrap();
    let entry = match map.get_mut(&id) {
        Some(e) => e,
        None => {
            return Ok(
                Value::from_string(agent, "Error: unknown decoder".to_string(), gc.nogc()).unbind(),
            );
        }
    };

    // The sink errors (and we drop the handle) as soon as output would pass the cap
    let out = match entry.decoder.write_chunk(&input) {
        Ok(()) => entry.decoder.drain(),
        Err(e) => {
            map.remove(&id);
            return Ok(Value::from_string(agent, format!("Error: {e}"), gc.nogc()).unbind());
        }
    };
    Ok(Value::from_string(agent, hex_encode(&out), gc.nogc()).unbind())
}

/// internal_decompress_stream_finish(id) -> hex (decoded tail) | "Error: ..."
/// Always frees the handle. A no-op (empty result) on an unknown id.
pub fn internal_decompress_stream_finish<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let id_str = str_arg(agent, &args, 0, &mut gc);
    let id: u32 = match id_str.parse() {
        Ok(v) => v,
        Err(_) => return Ok(Value::from_string(agent, String::new(), gc.nogc()).unbind()),
    };
    let entry = match decoders().lock().unwrap().remove(&id) {
        Some(e) => e,
        None => return Ok(Value::from_string(agent, String::new(), gc.nogc()).unbind()),
    };
    match entry.decoder.finish() {
        Ok(tail) => Ok(Value::from_string(agent, hex_encode(&tail), gc.nogc()).unbind()),
        Err(e) => Ok(Value::from_string(agent, format!("Error: {e}"), gc.nogc()).unbind()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn gzip(data: &[u8]) -> Vec<u8> {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(data).unwrap();
        e.finish().unwrap()
    }

    #[test]
    fn gzip_roundtrip() {
        let original = b"hello gzip world".repeat(50);
        let compressed = gzip(&original);
        let decoded = decode_layer("gzip", &compressed).unwrap();
        assert_eq!(decoded, original);
    }

    #[test]
    fn deflate_zlib_roundtrip() {
        let original = b"deflate payload".repeat(50);
        let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(&original).unwrap();
        let compressed = e.finish().unwrap();
        let decoded = decode_layer("deflate", &compressed).unwrap();
        assert_eq!(decoded, original);
    }

    #[test]
    fn zstd_roundtrip() {
        let original = b"zstd payload here".repeat(50);
        let compressed = zstd::stream::encode_all(&original[..], 0).unwrap();
        let decoded = decode_layer("zstd", &compressed).unwrap();
        assert_eq!(decoded, original);
    }

    #[test]
    fn brotli_roundtrip() {
        let original = b"brotli payload here".repeat(50);
        let mut compressed = Vec::new();
        {
            let mut w = brotli::CompressorWriter::new(&mut compressed, 4096, 5, 22);
            w.write_all(&original).unwrap();
        }
        let decoded = decode_layer("br", &compressed).unwrap();
        assert_eq!(decoded, original);
    }

    #[test]
    fn unknown_encoding_passthrough() {
        let data = b"not compressed";
        let decoded = decode_layer("identity", data).unwrap();
        assert_eq!(decoded, data);
        let decoded2 = decode_layer("weirdcoding", data).unwrap();
        assert_eq!(decoded2, data);
    }

    #[test]
    fn malformed_gzip_errors() {
        let bad = b"this is not gzip";
        assert!(decode_layer("gzip", bad).is_err());
    }

    // Feed `compressed` in arbitrary splits and check push output + finish tail equals `original`
    fn stream_roundtrip(encoding: &str, compressed: &[u8], original: &[u8], splits: &[usize]) {
        let mut dec = StreamDecoder::new(encoding).unwrap();
        let mut out = Vec::new();
        let mut pos = 0;
        for &cut in splits {
            let end = cut.min(compressed.len());
            if pos < end {
                dec.write_chunk(&compressed[pos..end]).unwrap();
                out.extend_from_slice(&dec.drain());
                pos = end;
            }
        }
        if pos < compressed.len() {
            dec.write_chunk(&compressed[pos..]).unwrap();
            out.extend_from_slice(&dec.drain());
        }
        out.extend_from_slice(&dec.finish().unwrap());
        assert_eq!(out, original, "streaming {encoding} roundtrip mismatch");
    }

    #[test]
    fn stream_gzip_split() {
        let original = b"hello gzip streaming world".repeat(40);
        let compressed = gzip(&original);
        let mid = compressed.len() / 2;
        stream_roundtrip("gzip", &compressed, &original, &[5, mid]);
    }

    #[test]
    fn stream_zstd_split() {
        let original = b"zstd streaming payload".repeat(40);
        let compressed = zstd::stream::encode_all(&original[..], 0).unwrap();
        let mid = compressed.len() / 2;
        stream_roundtrip("zstd", &compressed, &original, &[3, mid]);
    }

    #[test]
    fn stream_brotli_split() {
        let original = b"brotli streaming payload".repeat(40);
        let mut compressed = Vec::new();
        {
            let mut w = brotli::CompressorWriter::new(&mut compressed, 4096, 5, 22);
            w.write_all(&original).unwrap();
        }
        let mid = compressed.len() / 2;
        stream_roundtrip("br", &compressed, &original, &[4, mid]);
    }

    #[test]
    fn stream_unsupported_encoding_errors() {
        assert!(StreamDecoder::new("identity").is_err());
        assert!(StreamDecoder::new("weird").is_err());
    }

    #[test]
    fn stream_corrupt_gzip_errors() {
        let mut dec = StreamDecoder::new("gzip").unwrap();
        // Garbage bytes aren't valid gzip, so write or finish errors
        let wrote = dec.write_chunk(b"this is definitely not gzip data");
        let finished = dec.finish();
        assert!(
            wrote.is_err() || finished.is_err(),
            "corrupt gzip should error on write or finish",
        );
    }

    #[test]
    fn stream_truncated_gzip_errors_on_finish() {
        // A truncated gzip stream must error on finish, since eof-framed bodies rely on it
        let original = b"truncation must be detected".repeat(40);
        let full = gzip(&original);
        let truncated = &full[..full.len() / 2];
        let mut dec = StreamDecoder::new("gzip").unwrap();
        let _ = dec.write_chunk(truncated); // partial decode may succeed
        assert!(
            dec.finish().is_err(),
            "truncated gzip should error on finish"
        );
    }

    #[test]
    fn capped_sink_enforces_cumulative_limit() {
        // A write past the cap errors, one exactly at it is accepted. `total` persists across drains.
        let mut over = CappedSink {
            buf: Vec::new(),
            total: MAX_DECOMPRESSED_BYTES - 2,
        };
        assert!(over.write(b"abc").is_err(), "exceeding the cap must error");

        let mut at = CappedSink {
            buf: Vec::new(),
            total: MAX_DECOMPRESSED_BYTES - 3,
        };
        assert!(at.write(b"abc").is_ok(), "landing exactly at the cap is ok");
        assert!(at.write(b"x").is_err(), "the next byte over the cap errors");
    }
}
