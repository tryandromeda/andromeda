// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::HostData;
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, JsResult, Value, uint8_array_copy_to_vec},
    engine::{Bindable, GcScope},
};
use rand::SecureRandom;
use ring::{aead, digest, hmac, pbkdf2, rand};
use std::collections::HashMap;

use crate::RuntimeMacroTask;

pub struct CryptoExtResources {
    pub key_storage: HashMap<u64, SimpleCryptoKey>,
    pub key_id_counter: u64,
}

/// Represents supported cryptographic algorithms
#[derive(Debug, Clone)]
#[allow(dead_code)]
enum CryptoAlgorithm {
    // Hash algorithms
    Sha1,
    Sha256,
    Sha384,
    Sha512,

    AesGcm {
        length: u32,
        iv: Vec<u8>,
        iv_length: Option<u32>,
        additional_data: Option<Vec<u8>>,
        tag_length: Option<u32>,
    },
    AesCbc {
        length: u32,
        iv: Vec<u8>,
    },
    AesCtr {
        length: u32,
        counter: Vec<u8>,
        counter_length: u32,
    },
    AesKw {
        length: u32,
    },

    RsaOaep {
        modulus_length: u32,
        public_exponent: Vec<u8>,
        hash: String,
        label: Option<Vec<u8>>,
    },
    RsaPss {
        modulus_length: u32,
        public_exponent: Vec<u8>,
        hash: String,
        salt_length: u32,
    },
    RsaPkcs1v15 {
        modulus_length: u32,
        public_exponent: Vec<u8>,
        hash: String,
    },

    // HMAC
    Hmac {
        hash: String,
        length: Option<u32>,
    },

    // Elliptic Curve Digital Signature Algorithm
    Ecdsa {
        named_curve: String,
        hash: String,
    },

    // Elliptic Curve Diffie-Hellman
    Ecdh {
        named_curve: String,
        public_key: Option<Vec<u8>>,
    },

    // Edwards Curve Digital Signature Algorithm
    Ed25519,

    // X25519 key agreement
    X25519,

    // Key Derivation Functions
    Hkdf {
        hash: String,
        salt: Vec<u8>,
        info: Vec<u8>,
    },
    Pbkdf2 {
        hash: String,
        salt: Vec<u8>,
        iterations: u32,
    },
}

/// Simple representation of a CryptoKey for internal use
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct SimpleCryptoKey {
    algorithm: CryptoAlgorithm,
    extractable: bool,
    key_usages: Vec<String>,
    key_data: Vec<u8>,
    key_type: String, // "secret", "private", "public"
}

/// SubtleCrypto implementation following the Web Crypto API
pub struct SubtleCrypto;

impl SubtleCrypto {
    /// Store a CryptoKey and return its ID
    fn store_crypto_key(agent: &Agent, key: SimpleCryptoKey) -> u64 {
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let mut storage = host_data.storage.borrow_mut();
        let resources: &mut CryptoExtResources = storage.get_mut().unwrap();

        let id = resources.key_id_counter;
        resources.key_id_counter += 1;
        resources.key_storage.insert(id, key);
        id
    }

    /// Retrieve a CryptoKey by ID
    fn get_crypto_key(agent: &Agent, id: u64) -> Option<SimpleCryptoKey> {
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let storage = host_data.storage.borrow();
        let resources: &CryptoExtResources = storage.get().unwrap();
        resources.key_storage.get(&id).cloned()
    }

    /// Extract key ID from a CryptoKey JavaScript object
    fn extract_key_id_from_value(
        agent: &mut Agent,
        key_value: Value,
        gc: GcScope<'_, '_>,
    ) -> Result<u64, String> {
        // Parse the JSON string representation of the CryptoKey
        if let Ok(key_str) = key_value.to_string(agent, gc) {
            let key_string = key_str.as_str(agent).ok_or("Invalid key string")?;

            // Parse JSON to extract keyId
            let key_json: serde_json::Value =
                serde_json::from_str(key_string).map_err(|_| "Invalid key JSON format")?;

            if let Some(key_id) = key_json.get("keyId").and_then(|v| v.as_u64()) {
                Ok(key_id)
            } else {
                Err("Key ID not found in CryptoKey object".to_string())
            }
        } else {
            Err("Key value is not a string".to_string())
        }
    }

    /// Helper function to extract bytes from a Value (Uint8Array or similar)
    /// Unsupported values are an error, not a stringified fallback.
    fn extract_bytes_from_value(
        agent: &mut Agent,
        value: Value,
        _gc: GcScope<'_, '_>,
    ) -> Result<Vec<u8>, String> {
        match value {
            Value::Uint8Array(ta) => Ok(uint8_array_copy_to_vec(agent, ta)),
            Value::ArrayBuffer(ab) => Ok(ab.as_slice(agent).to_vec()),
            _ => Err("Expected a Uint8Array or ArrayBuffer; other views must be \
                 converted to a Uint8Array first"
                .to_string()),
        }
    }

    /// Helper function to parse algorithm from JS value
    fn parse_algorithm(
        agent: &mut Agent,
        algo_value: Value,
        gc: GcScope<'_, '_>,
    ) -> Result<CryptoAlgorithm, String> {
        if let Ok(algorithm_str) = algo_value.to_string(agent, gc) {
            let algorithm_name = algorithm_str
                .as_str(agent)
                .expect("String is not valid UTF-8");

            match algorithm_name {
                "SHA-1" => Ok(CryptoAlgorithm::Sha1),
                "SHA-256" => Ok(CryptoAlgorithm::Sha256),
                "SHA-384" => Ok(CryptoAlgorithm::Sha384),
                "SHA-512" => Ok(CryptoAlgorithm::Sha512),
                "HMAC" => Ok(CryptoAlgorithm::Hmac {
                    hash: "SHA-256".to_string(),
                    length: None,
                }),
                "AES-GCM" => Ok(CryptoAlgorithm::AesGcm {
                    length: 256,
                    iv: vec![0u8; 12], // Placeholder IV
                    iv_length: Some(12),
                    additional_data: None,
                    tag_length: Some(16),
                }),
                "AES-CBC" => Ok(CryptoAlgorithm::AesCbc {
                    length: 256,
                    iv: vec![0u8; 16], // Placeholder IV
                }),
                "AES-CTR" => Ok(CryptoAlgorithm::AesCtr {
                    length: 256,
                    counter: vec![0u8; 16], // Placeholder counter
                    counter_length: 64,
                }),
                _ => Err(format!("Unsupported algorithm: {algorithm_name}")),
            }
        } else {
            // TODO Handle algorithm objects with a name property.
            Err("Algorithm must be a string or object with name property".to_string())
        }
    }
    pub fn digest<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let algorithm_value = args[0];
        let data_value = args[1];

        let algorithm = match Self::parse_algorithm(agent, algorithm_value, gc.reborrow()) {
            Ok(algo) => algo,
            Err(_err) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid algorithm",
                        gc,
                    )
                    .unbind());
            }
        };

        // Extract data (placeholder for now)
        let data = match Self::extract_bytes_from_value(agent, data_value, gc.reborrow()) {
            Ok(bytes) => bytes,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Failed to extract data",
                        gc,
                    )
                    .unbind());
            }
        };

        let digest_result = match algorithm {
            CryptoAlgorithm::Sha1 => digest::digest(&digest::SHA1_FOR_LEGACY_USE_ONLY, &data),
            CryptoAlgorithm::Sha256 => digest::digest(&digest::SHA256, &data),
            CryptoAlgorithm::Sha384 => digest::digest(&digest::SHA384, &data),
            CryptoAlgorithm::Sha512 => digest::digest(&digest::SHA512, &data),
            _ => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Unsupported digest algorithm",
                        gc,
                    )
                    .unbind());
            }
        }; // Return digest result
        let result_bytes = digest_result.as_ref().to_vec();

        let base64_string = base64_simd::STANDARD.encode_to_string(&result_bytes);

        Ok(
            nova_vm::ecmascript::String::from_string(agent, base64_string, gc.nogc())
                .unbind()
                .into(),
        )
    }
    pub fn generate_key<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let algorithm_value = args[0];
        let extractable_value = args[1];
        let _key_usages_value = args[2];

        // Parse extractable parameter
        let extractable = match extractable_value {
            Value::Boolean(b) => b,
            Value::Undefined | Value::Null => false,
            Value::Integer(i) => i.into_i64() != 0,
            _ => true, // Default to true for other values
        };

        let (algorithm_name, key_length) =
            if let Ok(algorithm_str) = algorithm_value.to_string(agent, gc.reborrow()) {
                // Simple string form
                let name = algorithm_str
                    .as_str(agent)
                    .expect("String is not valid UTF-8");
                (name.to_string(), 256) // Default to 256-bit keys
            } else {
                // TODO Parse algorithm object with name and parameters
                ("".to_string(), 256)
            };

        let rng = rand::SystemRandom::new();

        match algorithm_name.as_str() {
            "AES-GCM" | "AES-CBC" | "AES-CTR" | "AES-KW" => {
                // Generate AES key (128, 192, or 256 bits)
                let key_size = match key_length {
                    128 => 16,
                    192 => 24,
                    256 => 32,
                    _ => 32, // Default to 256-bit
                };

                let mut key_bytes = vec![0u8; key_size];
                if rng.fill(&mut key_bytes).is_err() {
                    let gc = gc.into_nogc();
                    return Err(agent
                        .throw_exception_with_static_message(
                            nova_vm::ecmascript::ExceptionType::Error,
                            "Failed to generate random key",
                            gc,
                        )
                        .unbind());
                }

                // Create algorithm based on name
                let algorithm = match algorithm_name.as_str() {
                    "AES-GCM" => CryptoAlgorithm::AesGcm {
                        length: key_length,
                        iv: vec![0u8; 12], // Placeholder IV
                        iv_length: Some(12),
                        additional_data: None,
                        tag_length: Some(16),
                    },
                    "AES-CBC" => CryptoAlgorithm::AesCbc {
                        length: key_length,
                        iv: vec![0u8; 16], // Placeholder IV
                    },
                    "AES-CTR" => CryptoAlgorithm::AesCtr {
                        length: key_length,
                        counter: vec![0u8; 16], // Placeholder counter
                        counter_length: 64,
                    },
                    "AES-KW" => CryptoAlgorithm::AesKw { length: key_length },
                    _ => unreachable!(),
                };

                let crypto_key = SimpleCryptoKey {
                    algorithm,
                    extractable,
                    key_usages: vec!["encrypt".to_string(), "decrypt".to_string()],
                    key_data: key_bytes,
                    key_type: "secret".to_string(),
                };

                let key_id = Self::store_crypto_key(agent, crypto_key.clone());

                // Create the key object JSON representation directly
                let key_object = serde_json::json!({
                    "type": crypto_key.key_type,
                    "extractable": crypto_key.extractable,
                    "algorithm": format!("{:?}", crypto_key.algorithm),
                    "usages": crypto_key.key_usages,
                    "keyId": key_id
                });

                Ok(nova_vm::ecmascript::String::from_string(
                    agent,
                    key_object.to_string(),
                    gc.nogc(),
                )
                .unbind()
                .into())
            }
            "HMAC" => {
                // Generate HMAC key (default 256-bit)
                let key_size = match key_length {
                    256 => 32,
                    384 => 48,
                    512 => 64,
                    _ => 32, // Default to SHA-256
                };

                let mut key_bytes = vec![0u8; key_size];
                if rng.fill(&mut key_bytes).is_err() {
                    let gc = gc.into_nogc();
                    return Err(agent
                        .throw_exception_with_static_message(
                            nova_vm::ecmascript::ExceptionType::Error,
                            "Failed to generate random key",
                            gc,
                        )
                        .unbind());
                }

                let algorithm = CryptoAlgorithm::Hmac {
                    hash: "SHA-256".to_string(),
                    length: Some(key_length),
                };

                let crypto_key = SimpleCryptoKey {
                    algorithm,
                    extractable,
                    key_usages: vec!["sign".to_string(), "verify".to_string()],
                    key_data: key_bytes,
                    key_type: "secret".to_string(),
                };

                let key_id = Self::store_crypto_key(agent, crypto_key.clone());

                // Create the key object JSON representation directly
                let key_object = serde_json::json!({
                    "type": crypto_key.key_type,
                    "extractable": crypto_key.extractable,
                    "algorithm": format!("{:?}", crypto_key.algorithm),
                    "usages": crypto_key.key_usages,
                    "keyId": key_id
                });

                Ok(nova_vm::ecmascript::String::from_string(
                    agent,
                    key_object.to_string(),
                    gc.nogc(),
                )
                .unbind()
                .into())
            }
            "RSA-PSS" | "RSA-OAEP" | "RSASSA-PKCS1-v1_5" => {
                // Generate RSA key pair
                // For now, return a placeholder structure indicating key pair generation
                let key_pair_info = format!(
                    "{{\"type\":\"keypair\",\"algorithm\":\"{algorithm_name}\",\"extractable\":{extractable},\"modulusLength\":{},\"publicExponent\":\"AQAB\"}}",
                    key_length.max(2048) // RSA keys should be at least 2048 bits
                );

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, key_pair_info, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            "ECDSA" | "ECDH" => {
                // Generate EC key pair
                let curve = match key_length {
                    256 => "P-256",
                    384 => "P-384",
                    521 => "P-521",
                    _ => "P-256", // Default curve
                };

                let key_pair_info = format!(
                    "{{\"type\":\"keypair\",\"algorithm\":\"{algorithm_name}\",\"extractable\":{extractable},\"namedCurve\":\"{curve}\"}}"
                );

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, key_pair_info, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            "Ed25519" | "Ed448" | "X25519" | "X448" => {
                // Generate EdDSA/ECDH key pair
                let key_pair_info = format!(
                    "{{\"type\":\"keypair\",\"algorithm\":\"{algorithm_name}\",\"extractable\":{extractable}}}"
                );

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, key_pair_info, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            "HKDF" | "PBKDF2" => {
                // These algorithms don't generate keys, they derive them
                let gc = gc.into_nogc();
                Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Key derivation algorithms cannot generate keys",
                        gc,
                    )
                    .unbind())
            }
            _ => {
                let gc = gc.into_nogc();
                Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Unsupported key generation algorithm",
                        gc,
                    )
                    .unbind())
            }
        }
    }

    pub fn import_key<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let format_value = args[0];
        let key_data_value = args[1];
        let algorithm_value = args[2];
        let extractable_value = args[3];
        let _key_usages_value = args[4];

        // Parse format
        let format = if let Ok(format_str) = format_value.to_string(agent, gc.reborrow()) {
            format_str.as_str(agent).unwrap_or("").to_string()
        } else {
            return Err(agent
                .throw_exception_with_static_message(
                    nova_vm::ecmascript::ExceptionType::Error,
                    "Invalid key format",
                    gc.nogc(),
                )
                .unbind());
        };

        // Parse extractable
        let extractable = match extractable_value {
            Value::Boolean(b) => b,
            _ => true,
        };

        // Parse algorithm
        let algorithm = match Self::parse_algorithm(agent, algorithm_value, gc.reborrow()) {
            Ok(alg) => alg,
            Err(_) => {
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Unsupported algorithm",
                        gc.nogc(),
                    )
                    .unbind());
            }
        };

        // For now, support "raw" format for symmetric keys
        match format.as_str() {
            "raw" => {
                // Extract key data
                let key_data =
                    match Self::extract_bytes_from_value(agent, key_data_value, gc.reborrow()) {
                        Ok(bytes) => bytes,
                        Err(_) => {
                            return Err(agent
                                .throw_exception_with_static_message(
                                    nova_vm::ecmascript::ExceptionType::Error,
                                    "Invalid key data",
                                    gc.nogc(),
                                )
                                .unbind());
                        }
                    };

                // Create CryptoKey based on algorithm
                let key_type = match &algorithm {
                    CryptoAlgorithm::Hmac { .. } => "secret",
                    CryptoAlgorithm::AesGcm { .. }
                    | CryptoAlgorithm::AesCbc { .. }
                    | CryptoAlgorithm::AesCtr { .. } => "secret",
                    _ => "secret",
                };

                let crypto_key = SimpleCryptoKey {
                    algorithm,
                    extractable,
                    key_usages: vec!["sign".to_string(), "verify".to_string()], // Default usages
                    key_data,
                    key_type: key_type.to_string(),
                };

                let key_id = Self::store_crypto_key(agent, crypto_key);
                let key_json = serde_json::json!({
                    "keyId": key_id,
                    "type": key_type,
                    "algorithm": "imported",
                    "extractable": extractable
                });

                Ok(
                    nova_vm::ecmascript::String::from_string(
                        agent,
                        key_json.to_string(),
                        gc.nogc(),
                    )
                    .unbind()
                    .into(),
                )
            }
            _ => {
                // TODO Implement other formats (spki, pkcs8, jwk)
                Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Unsupported key format",
                        gc.nogc(),
                    )
                    .unbind())
            }
        }
    }

    pub fn export_key<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let format_value = args[0];
        let key_value = args[1];

        // Parse format
        let format = if let Ok(format_str) = format_value.to_string(agent, gc.reborrow()) {
            format_str.as_str(agent).unwrap_or("").to_string()
        } else {
            return Err(agent
                .throw_exception_with_static_message(
                    nova_vm::ecmascript::ExceptionType::Error,
                    "Invalid key format",
                    gc.nogc(),
                )
                .unbind());
        };

        // Extract key ID from CryptoKey object
        let key_id = match Self::extract_key_id_from_value(agent, key_value, gc.reborrow()) {
            Ok(id) => id,
            Err(_) => {
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid key object",
                        gc.nogc(),
                    )
                    .unbind());
            }
        };

        let crypto_key = match Self::get_crypto_key(agent, key_id) {
            Some(key) => key,
            None => {
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Key not found",
                        gc.nogc(),
                    )
                    .unbind());
            }
        };

        // Check if key is extractable
        if !crypto_key.extractable {
            return Err(agent
                .throw_exception_with_static_message(
                    nova_vm::ecmascript::ExceptionType::Error,
                    "Key is not extractable",
                    gc.nogc(),
                )
                .unbind());
        }

        match format.as_str() {
            "raw" => {
                // Return raw key data as base64 string
                let key_data_base64 = base64_simd::STANDARD.encode_to_string(&crypto_key.key_data);
                Ok(
                    nova_vm::ecmascript::String::from_string(agent, key_data_base64, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            "jwk" => {
                // Return JWK format
                let jwk = match &crypto_key.algorithm {
                    CryptoAlgorithm::Hmac { hash, .. } => {
                        serde_json::json!({
                            "kty": "oct",
                            "k": base64_simd::STANDARD.encode_to_string(&crypto_key.key_data),
                            "alg": format!("HS{}", match hash.as_str() {
                                "SHA-1" => "1",
                                "SHA-256" => "256",
                                "SHA-384" => "384",
                                "SHA-512" => "512",
                                _ => "256"
                            }),
                            "use": "sig",
                            "ext": crypto_key.extractable
                        })
                    }
                    _ => {
                        return Err(agent
                            .throw_exception_with_static_message(
                                nova_vm::ecmascript::ExceptionType::Error,
                                "JWK export not supported for this algorithm",
                                gc.nogc(),
                            )
                            .unbind());
                    }
                };

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, jwk.to_string(), gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            _ => Err(agent
                .throw_exception_with_static_message(
                    nova_vm::ecmascript::ExceptionType::Error,
                    "Unsupported export format",
                    gc.nogc(),
                )
                .unbind()),
        }
    }

    pub fn encrypt<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let algorithm_value = args[0];
        let key_value = args[1];
        let data_value = args[2];

        // Parse algorithm
        let algorithm = match Self::parse_algorithm(agent, algorithm_value, gc.reborrow()) {
            Ok(alg) => alg,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid algorithm parameter",
                        gc,
                    )
                    .unbind());
            }
        };

        // Extract key from CryptoKey object
        let key_id = match Self::extract_key_id_from_value(agent, key_value, gc.reborrow()) {
            Ok(id) => id,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid key parameter",
                        gc,
                    )
                    .unbind());
            }
        };

        let crypto_key = match Self::get_crypto_key(agent, key_id) {
            Some(key) => key,
            None => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Key not found",
                        gc,
                    )
                    .unbind());
            }
        };

        // Extract plaintext data
        let plaintext = match Self::extract_bytes_from_value(agent, data_value, gc.reborrow()) {
            Ok(bytes) => bytes,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid data parameter",
                        gc,
                    )
                    .unbind());
            }
        };

        // Perform encryption based on algorithm
        let result = match algorithm {
            CryptoAlgorithm::AesGcm { iv, .. } => {
                Self::encrypt_aes_gcm(&crypto_key.key_data, &plaintext, &iv)
            }
            CryptoAlgorithm::AesCbc { iv, .. } => {
                Self::encrypt_aes_cbc(&crypto_key.key_data, &plaintext, &iv)
            }
            CryptoAlgorithm::AesCtr { counter, .. } => {
                Self::encrypt_aes_ctr(&crypto_key.key_data, &plaintext, &counter)
            }
            _ => Err("Unsupported encryption algorithm".to_string()),
        };

        match result {
            Ok(ciphertext) => {
                // Return as base64 string for ArrayBuffer compatibility
                let base64_result = base64_simd::STANDARD.encode_to_string(&ciphertext);

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, base64_result, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            Err(_) => {
                let gc = gc.into_nogc();
                Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Encryption failed",
                        gc,
                    )
                    .unbind())
            }
        }
    }

    /// Perform AES-GCM encryption
    fn encrypt_aes_gcm(key_data: &[u8], plaintext: &[u8], iv: &[u8]) -> Result<Vec<u8>, String> {
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, key_data)
            .map_err(|_| "Invalid key for AES-GCM")?;
        let key = aead::LessSafeKey::new(key);

        // Use provided IV or generate random nonce if IV is empty
        let nonce_bytes = if iv.is_empty() {
            let rng = rand::SystemRandom::new();
            let mut bytes = [0u8; 12];
            rng.fill(&mut bytes)
                .map_err(|_| "Failed to generate nonce")?;
            bytes
        } else if iv.len() == 12 {
            let mut bytes = [0u8; 12];
            bytes.copy_from_slice(iv);
            bytes
        } else {
            return Err("Invalid IV length for AES-GCM (must be 12 bytes)".to_string());
        };

        let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);

        // Prepare plaintext for in-place encryption
        let mut in_out = plaintext.to_vec();
        in_out.extend_from_slice(&[0u8; 16]); // Add space for authentication tag

        // Encrypt in place
        let tag = key
            .seal_in_place_separate_tag(nonce, aead::Aad::empty(), &mut in_out[..plaintext.len()])
            .map_err(|_| "Encryption failed")?;

        // Combine nonce + ciphertext + tag
        let mut result = Vec::new();
        result.extend_from_slice(&nonce_bytes);
        result.extend_from_slice(&in_out[..plaintext.len()]);
        result.extend_from_slice(tag.as_ref());

        Ok(result)
    }

    fn encrypt_aes_cbc(_key_data: &[u8], _plaintext: &[u8], _iv: &[u8]) -> Result<Vec<u8>, String> {
        // TODO Implement AES-CBC encryption using ring or another crate
        // Ring doesn't provide AES-CBC, so we'd need another dependency
        Err("AES-CBC encryption not yet implemented".to_string())
    }

    fn encrypt_aes_ctr(
        _key_data: &[u8],
        _plaintext: &[u8],
        _counter: &[u8],
    ) -> Result<Vec<u8>, String> {
        // TODO Implement AES-CTR encryption using ring or another crate
        // Ring doesn't provide AES-CTR, so we'd need another dependency
        Err("AES-CTR encryption not yet implemented".to_string())
    }

    pub fn decrypt<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let algorithm_value = args[0];
        let key_value = args[1];
        let data_value = args[2];

        // Parse algorithm
        let algorithm = match Self::parse_algorithm(agent, algorithm_value, gc.reborrow()) {
            Ok(alg) => alg,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid algorithm parameter",
                        gc,
                    )
                    .unbind());
            }
        };

        // Extract key from CryptoKey object
        let key_id = match Self::extract_key_id_from_value(agent, key_value, gc.reborrow()) {
            Ok(id) => id,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid key parameter",
                        gc,
                    )
                    .unbind());
            }
        };

        let crypto_key = match Self::get_crypto_key(agent, key_id) {
            Some(key) => key,
            None => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Key not found",
                        gc,
                    )
                    .unbind());
            }
        };

        // Extract ciphertext data
        let ciphertext = match Self::extract_bytes_from_value(agent, data_value, gc.reborrow()) {
            Ok(bytes) => bytes,
            Err(_) => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Invalid data parameter",
                        gc,
                    )
                    .unbind());
            }
        };

        // Perform decryption based on algorithm
        let result = match algorithm {
            CryptoAlgorithm::AesGcm { .. } => {
                Self::decrypt_aes_gcm(&crypto_key.key_data, &ciphertext)
            }
            CryptoAlgorithm::AesCbc { .. } => {
                Self::decrypt_aes_cbc(&crypto_key.key_data, &ciphertext)
            }
            CryptoAlgorithm::AesCtr { .. } => {
                Self::decrypt_aes_ctr(&crypto_key.key_data, &ciphertext)
            }
            _ => Err("Unsupported decryption algorithm".to_string()),
        };

        match result {
            Ok(plaintext) => {
                // Return as base64 string for ArrayBuffer compatibility
                let base64_result = base64_simd::STANDARD.encode_to_string(&plaintext);

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, base64_result, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            Err(_) => {
                let gc = gc.into_nogc();
                Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "Decryption failed",
                        gc,
                    )
                    .unbind())
            }
        }
    }

    /// Perform AES-GCM decryption
    fn decrypt_aes_gcm(key_data: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        if ciphertext.len() < 28 {
            return Err("Ciphertext too short for AES-GCM".to_string());
        }

        let key = aead::UnboundKey::new(&aead::AES_256_GCM, key_data)
            .map_err(|_| "Invalid key for AES-GCM")?;
        let key = aead::LessSafeKey::new(key);

        // Extract components
        let nonce_bytes = &ciphertext[0..12];
        let ciphertext_len = ciphertext.len() - 28;
        let encrypted_data = &ciphertext[12..12 + ciphertext_len];
        let tag_bytes = &ciphertext[12 + ciphertext_len..];

        let nonce =
            aead::Nonce::try_assume_unique_for_key(nonce_bytes).map_err(|_| "Invalid nonce")?;

        // Prepare data for in-place decryption
        let mut in_out = encrypted_data.to_vec();
        in_out.extend_from_slice(tag_bytes);

        // Decrypt in place
        let plaintext = key
            .open_in_place(nonce, aead::Aad::empty(), &mut in_out)
            .map_err(|_| "Decryption failed")?;

        Ok(plaintext.to_vec())
    }

    fn decrypt_aes_cbc(_key_data: &[u8], _ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        // TODO Implement AES-CBC decryption using ring or another crate
        // Ring doesn't provide AES-CBC, so we'd need another dependency
        Err("AES-CBC decryption not yet implemented".to_string())
    }

    fn decrypt_aes_ctr(_key_data: &[u8], _ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        // TODO Implement AES-CTR decryption using ring or another crate
        // Ring doesn't provide AES-CTR, so we'd need another dependency
        Err("AES-CTR decryption not yet implemented".to_string())
    }

    pub fn sign<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let algorithm_value = args[0];
        let _key_value = args[1];
        let data_value = args[2];

        // Parse algorithm
        let algorithm = match Self::parse_algorithm(agent, algorithm_value, gc.reborrow()) {
            Ok(alg) => alg,
            Err(_) => {
                return Ok(nova_vm::ecmascript::String::from_string(
                    agent,
                    "error_unsupported_algorithm".to_string(),
                    gc.nogc(),
                )
                .unbind()
                .into());
            }
        };

        // Extract data
        let data = match Self::extract_bytes_from_value(agent, data_value, gc.reborrow()) {
            Ok(bytes) => bytes,
            Err(_) => {
                return Ok(nova_vm::ecmascript::String::from_string(
                    agent,
                    "error_invalid_data".to_string(),
                    gc.nogc(),
                )
                .unbind()
                .into());
            }
        };

        // For HMAC operations
        match algorithm {
            CryptoAlgorithm::Hmac { ref hash, .. } => {
                // TODO Retrieve the actual key instead of using the test-key fallback.
                let key_data = if let Ok(key_str) = _key_value.to_string(agent, gc.reborrow()) {
                    let key_string = key_str.as_str(agent).unwrap_or("");
                    // Try to parse as JSON to get key ID
                    if let Ok(key_json) = serde_json::from_str::<serde_json::Value>(key_string) {
                        if let Some(key_id) = key_json.get("keyId").and_then(|v| v.as_u64()) {
                            if let Some(crypto_key) = Self::get_crypto_key(agent, key_id) {
                                crypto_key.key_data
                            } else {
                                b"test_hmac_key".to_vec()
                            }
                        } else {
                            b"test_hmac_key".to_vec()
                        }
                    } else {
                        b"test_hmac_key".to_vec()
                    }
                } else {
                    b"test_hmac_key".to_vec()
                };

                let signature_result = match hash.as_str() {
                    "SHA-1" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &key_data);
                        hmac::sign(&key, &data)
                    }
                    "SHA-256" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA256, &key_data);
                        hmac::sign(&key, &data)
                    }
                    "SHA-384" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA384, &key_data);
                        hmac::sign(&key, &data)
                    }
                    "SHA-512" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA512, &key_data);
                        hmac::sign(&key, &data)
                    }
                    _ => {
                        return Ok(nova_vm::ecmascript::String::from_string(
                            agent,
                            "error_unsupported_hash".to_string(),
                            gc.nogc(),
                        )
                        .unbind()
                        .into());
                    }
                };

                let signature_bytes = signature_result.as_ref().to_vec();
                let signature_base64 = base64_simd::STANDARD.encode_to_string(&signature_bytes);

                Ok(
                    nova_vm::ecmascript::String::from_string(agent, signature_base64, gc.nogc())
                        .unbind()
                        .into(),
                )
            }
            _ => {
                // TODO Implement RSA signatures and ECDSA
                Ok(nova_vm::ecmascript::String::from_string(
                    agent,
                    "error_algorithm_not_implemented".to_string(),
                    gc.nogc(),
                )
                .unbind()
                .into())
            }
        }
    }

    pub fn verify<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let algorithm_value = args[0];
        let _key_value = args[1];
        let signature_value = args[2];
        let data_value = args[3];

        // Parse algorithm
        let algorithm = match Self::parse_algorithm(agent, algorithm_value, gc.reborrow()) {
            Ok(alg) => alg,
            Err(_) => return Ok(Value::Boolean(false)),
        };

        // Extract data
        let data = match Self::extract_bytes_from_value(agent, data_value, gc.reborrow()) {
            Ok(bytes) => bytes,
            Err(_) => return Ok(Value::Boolean(false)),
        };

        // Extract signature
        let signature = match Self::extract_bytes_from_value(agent, signature_value, gc.reborrow())
        {
            Ok(bytes) => bytes,
            Err(_) => return Ok(Value::Boolean(false)),
        };

        match algorithm {
            CryptoAlgorithm::Hmac { ref hash, .. } => {
                // TODO Extract key ID from _key_value and retrieve actual key
                let test_key = b"test_hmac_key";

                let verification_result = match hash.as_str() {
                    "SHA-1" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, test_key);
                        hmac::verify(&key, &data, &signature)
                    }
                    "SHA-256" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA256, test_key);
                        hmac::verify(&key, &data, &signature)
                    }
                    "SHA-384" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA384, test_key);
                        hmac::verify(&key, &data, &signature)
                    }
                    "SHA-512" => {
                        let key = hmac::Key::new(hmac::HMAC_SHA512, test_key);
                        hmac::verify(&key, &data, &signature)
                    }
                    _ => return Ok(Value::Boolean(false)),
                };

                Ok(Value::Boolean(verification_result.is_ok()))
            }
            _ => {
                // TODO Implement RSA and ECDSA verification
                Ok(Value::Boolean(false))
            }
        }
    }

    pub fn derive_key<'gc>(
        agent: &mut Agent,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        // TODO Implement key derivation functionality
        let gc = gc.into_nogc();
        Err(agent
            .throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::Error,
                "deriveKey not yet implemented",
                gc,
            )
            .unbind())
    }

    pub fn derive_bits<'gc>(
        agent: &mut Agent,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        // CryptoKey plumbing is still a JSON-string stand-in. PBKDF2 deriveBits goes through `pbkdf2`.
        let gc = gc.into_nogc();
        Err(agent
            .throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::Error,
                "deriveBits is only implemented for PBKDF2; other algorithms are not yet supported",
                gc,
            )
            .unbind())
    }

    /// PBKDF2 on flat arguments, so password hashing runs in one native call.
    ///
    /// Arguments are `(hash, passwordBase64, saltBase64, iterations, byteLength)`.
    pub fn pbkdf2<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        fn to_usize(agent: &mut Agent, value: Value, gc: GcScope<'_, '_>) -> Option<usize> {
            if let Value::Integer(i) = value {
                let n = i.into_i64();
                return if n > 0 { Some(n as usize) } else { None };
            }
            // Any other numeric representation: go through its string form
            let text = value.to_string(agent, gc).ok()?;
            let text = text.as_str(agent)?;
            text.parse::<f64>()
                .ok()
                .filter(|n| n.is_finite() && *n >= 1.0)
                .map(|n| n as usize)
        }

        let hash_value = args[0];
        let password_value = args[1];
        let salt_value = args[2];
        let iterations_value = args[3];
        let length_value = args[4];

        let hash_name = match hash_value.to_string(agent, gc.reborrow()) {
            Ok(s) => s.as_str(agent).unwrap_or("").to_string(),
            Err(_) => String::new(),
        };
        let algorithm = match hash_name.as_str() {
            "SHA-1" => pbkdf2::PBKDF2_HMAC_SHA1,
            "SHA-256" => pbkdf2::PBKDF2_HMAC_SHA256,
            "SHA-384" => pbkdf2::PBKDF2_HMAC_SHA384,
            "SHA-512" => pbkdf2::PBKDF2_HMAC_SHA512,
            _ => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "PBKDF2 hash must be SHA-1, SHA-256, SHA-384 or SHA-512",
                        gc,
                    )
                    .unbind());
            }
        };

        let mut decode = |value: Value, gc: GcScope<'_, '_>| -> Option<Vec<u8>> {
            let text = value.to_string(agent, gc).ok()?;
            let text = text.as_str(agent)?.to_string();
            base64_simd::STANDARD.decode_to_vec(text.as_bytes()).ok()
        };

        let password = decode(password_value, gc.reborrow());
        let salt = decode(salt_value, gc.reborrow());
        let (password, salt) = match (password, salt) {
            (Some(p), Some(s)) => (p, s),
            _ => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "PBKDF2 password and salt must be base64",
                        gc,
                    )
                    .unbind());
            }
        };

        let iterations = to_usize(agent, iterations_value, gc.reborrow());
        let byte_length = to_usize(agent, length_value, gc.reborrow());
        // ring panics on zero iterations or zero-length output; also cap the length
        let (iterations, byte_length) = match (iterations, byte_length) {
            (Some(i), Some(l)) if l <= 1024 => (i, l),
            _ => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "PBKDF2 iterations must be >= 1 and length must be 1..=1024 bytes",
                        gc,
                    )
                    .unbind());
            }
        };
        let iterations = match std::num::NonZeroU32::new(iterations.min(u32::MAX as usize) as u32) {
            Some(n) => n,
            None => {
                let gc = gc.into_nogc();
                return Err(agent
                    .throw_exception_with_static_message(
                        nova_vm::ecmascript::ExceptionType::Error,
                        "PBKDF2 iterations must be >= 1",
                        gc,
                    )
                    .unbind());
            }
        };

        let mut out = vec![0u8; byte_length];
        pbkdf2::derive(algorithm, iterations, &salt, &password, &mut out);

        let base64_string = base64_simd::STANDARD.encode_to_string(&out);
        Ok(
            nova_vm::ecmascript::String::from_string(agent, base64_string, gc.nogc())
                .unbind()
                .into(),
        )
    }

    /// Stateless byte operations for the JS-side raw keys (HMAC, AES-CTR, Ed25519, X25519).
    /// Arguments are strings (base64 for bytes). Returns base64, or "1"/"0" for verify ops.
    pub fn raw_op<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let text_args = Self::raw_op_args(agent, &args, gc.reborrow());
        let result = Self::run_raw_op(&text_args);
        match result {
            Ok(text) => Ok(
                nova_vm::ecmascript::String::from_string(agent, text, gc.nogc())
                    .unbind()
                    .into(),
            ),
            Err(message) => {
                let gc = gc.into_nogc();
                Err(agent
                    .throw_exception(nova_vm::ecmascript::ExceptionType::Error, message, gc)
                    .unbind())
            }
        }
    }

    /// The op's arguments as strings. Byte arguments are base64-encoded natively since JS is too slow.
    fn raw_op_args(
        agent: &mut Agent,
        args: &ArgumentsList,
        mut gc: GcScope<'_, '_>,
    ) -> Vec<String> {
        let mut text_args = Vec::with_capacity(5);
        for index in 0..5 {
            let value = args.get(index);
            let text = if value.is_undefined() {
                String::new()
            } else if let Value::Uint8Array(array) = value {
                base64_simd::STANDARD
                    .encode_to_string(nova_vm::ecmascript::uint8_array_copy_to_vec(agent, array))
            } else {
                match value.to_string(agent, gc.reborrow()) {
                    Ok(s) => s.as_str(agent).unwrap_or("").to_string(),
                    Err(_) => String::new(),
                }
            };
            text_args.push(text);
        }
        text_args
    }

    /// Like `raw_op`, for ops that produce bytes: returns a Uint8Array.
    pub fn raw_op_bytes<'gc>(
        agent: &mut Agent,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let text_args = Self::raw_op_args(agent, &args, gc.reborrow());
        let result = Self::run_raw_op(&text_args).and_then(|text| {
            base64_simd::STANDARD
                .decode_to_vec(text.as_bytes())
                .map_err(|_| "internal error: op result isn't bytes".to_string())
        });
        match result {
            Ok(bytes) => {
                let array = nova_vm::ecmascript::uint8_array_from_slice(agent, &bytes, gc.nogc())
                    .map_err(|error| error.unbind())?;
                Ok(Value::from(array).unbind())
            }
            Err(message) => {
                let gc = gc.into_nogc();
                Err(agent
                    .throw_exception(nova_vm::ecmascript::ExceptionType::Error, message, gc)
                    .unbind())
            }
        }
    }

    fn run_raw_op(args: &[String]) -> Result<String, String> {
        fn bytes(text: &str, what: &str) -> Result<Vec<u8>, String> {
            base64_simd::STANDARD
                .decode_to_vec(text.as_bytes())
                .map_err(|_| format!("{what} must be base64"))
        }
        fn array32(data: Vec<u8>, what: &str) -> Result<[u8; 32], String> {
            data.try_into()
                .map_err(|_| format!("{what} must be exactly 32 bytes"))
        }
        fn hmac_algorithm(hash: &str) -> Result<hmac::Algorithm, String> {
            match hash {
                "SHA-1" => Ok(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY),
                "SHA-256" => Ok(hmac::HMAC_SHA256),
                "SHA-384" => Ok(hmac::HMAC_SHA384),
                "SHA-512" => Ok(hmac::HMAC_SHA512),
                _ => Err(format!("Unsupported HMAC hash: {hash}")),
            }
        }
        let encode = |data: &[u8]| base64_simd::STANDARD.encode_to_string(data);
        let flag = |ok: bool| if ok { "1" } else { "0" }.to_string();

        match args[0].as_str() {
            "hmac-sign" => {
                let key = hmac::Key::new(hmac_algorithm(&args[1])?, &bytes(&args[2], "key")?);
                Ok(encode(hmac::sign(&key, &bytes(&args[3], "data")?).as_ref()))
            }
            "hmac-verify" => {
                let key = hmac::Key::new(hmac_algorithm(&args[1])?, &bytes(&args[2], "key")?);
                // ring compares in constant time.
                Ok(flag(
                    hmac::verify(&key, &bytes(&args[3], "data")?, &bytes(&args[4], "mac")?).is_ok(),
                ))
            }
            "aes-ctr" => {
                let length: u32 = args[4]
                    .parse()
                    .map_err(|_| "AES-CTR length must be a number".to_string())?;
                let counter = array16(bytes(&args[2], "counter")?)?;
                let output = aes_ctr(
                    &bytes(&args[1], "key")?,
                    counter,
                    length,
                    &bytes(&args[3], "data")?,
                )?;
                Ok(encode(&output))
            }
            "ed25519-public" => {
                let seed = bytes(&args[1], "seed")?;
                let pair = ring::signature::Ed25519KeyPair::from_seed_unchecked(&seed)
                    .map_err(|_| "Invalid Ed25519 private key".to_string())?;
                use ring::signature::KeyPair;
                Ok(encode(pair.public_key().as_ref()))
            }
            "ed25519-sign" => {
                let seed = bytes(&args[1], "seed")?;
                let pair = ring::signature::Ed25519KeyPair::from_seed_unchecked(&seed)
                    .map_err(|_| "Invalid Ed25519 private key".to_string())?;
                Ok(encode(pair.sign(&bytes(&args[2], "data")?).as_ref()))
            }
            "ed25519-verify" => {
                let public = bytes(&args[1], "public key")?;
                let key =
                    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, public);
                Ok(flag(
                    key.verify(&bytes(&args[2], "data")?, &bytes(&args[3], "signature")?)
                        .is_ok(),
                ))
            }
            "x25519-public" => {
                let secret = x25519_dalek::StaticSecret::from(array32(
                    bytes(&args[1], "private key")?,
                    "An X25519 private key",
                )?);
                Ok(encode(x25519_dalek::PublicKey::from(&secret).as_bytes()))
            }
            "x25519-derive" => {
                let secret = x25519_dalek::StaticSecret::from(array32(
                    bytes(&args[1], "private key")?,
                    "An X25519 private key",
                )?);
                let public = x25519_dalek::PublicKey::from(array32(
                    bytes(&args[2], "public key")?,
                    "An X25519 public key",
                )?);
                Ok(encode(secret.diffie_hellman(&public).as_bytes()))
            }
            "p256-public" => {
                let secret = p256_secret(&bytes(&args[1], "private key")?)?;
                Ok(encode(
                    secret.public_key().to_encoded_point(false).as_bytes(),
                ))
            }
            "p256-normalize-public" => {
                let public = p256_public(&bytes(&args[1], "public key")?)?;
                Ok(encode(public.to_encoded_point(false).as_bytes()))
            }
            "p256-pkcs8-decode" => {
                use p256::pkcs8::DecodePrivateKey;
                let secret = p256::SecretKey::from_pkcs8_der(&bytes(&args[1], "key")?)
                    .map_err(|_| "Invalid P-256 PKCS #8 key".to_string())?;
                Ok(encode(&secret.to_bytes()))
            }
            "p256-pkcs8-encode" => {
                use p256::pkcs8::EncodePrivateKey;
                let secret = p256_secret(&bytes(&args[1], "private key")?)?;
                let der = secret
                    .to_pkcs8_der()
                    .map_err(|_| "Could not encode the P-256 key".to_string())?;
                Ok(encode(der.as_bytes()))
            }
            "p256-spki-decode" => {
                use p256::pkcs8::DecodePublicKey;
                let public = p256::PublicKey::from_public_key_der(&bytes(&args[1], "key")?)
                    .map_err(|_| "Invalid P-256 SubjectPublicKeyInfo".to_string())?;
                Ok(encode(public.to_encoded_point(false).as_bytes()))
            }
            "p256-spki-encode" => {
                use p256::pkcs8::EncodePublicKey;
                let public = p256_public(&bytes(&args[1], "public key")?)?;
                let der = public
                    .to_public_key_der()
                    .map_err(|_| "Could not encode the P-256 key".to_string())?;
                Ok(encode(der.as_bytes()))
            }
            "ecdsa-p256-sign" => {
                use p256::ecdsa::signature::hazmat::PrehashSigner;
                let secret = p256_secret(&bytes(&args[2], "private key")?)?;
                let digest = sha_digest(&args[1], &bytes(&args[3], "data")?)?;
                let signature: p256::ecdsa::Signature = p256::ecdsa::SigningKey::from(secret)
                    .sign_prehash(&digest)
                    .map_err(|_| "ECDSA signing failed".to_string())?;
                Ok(encode(&signature.to_bytes()))
            }
            "ecdsa-p256-verify" => {
                use p256::ecdsa::signature::hazmat::PrehashVerifier;
                let public = p256_public(&bytes(&args[2], "public key")?)?;
                let digest = sha_digest(&args[1], &bytes(&args[3], "data")?)?;
                // A signature of the wrong length is simply invalid, not an error.
                let valid = p256::ecdsa::Signature::from_slice(&bytes(&args[4], "signature")?)
                    .map(|signature| {
                        p256::ecdsa::VerifyingKey::from(public)
                            .verify_prehash(&digest, &signature)
                            .is_ok()
                    })
                    .unwrap_or(false);
                Ok(flag(valid))
            }
            "ecdh-p256-derive" => {
                let secret = p256_secret(&bytes(&args[1], "private key")?)?;
                let public = p256_public(&bytes(&args[2], "public key")?)?;
                let shared =
                    p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), public.as_affine());
                Ok(encode(shared.raw_secret_bytes()))
            }
            "aes-gcm-encrypt" | "aes-gcm-decrypt" => {
                use ring::aead;
                let key_bytes = bytes(&args[1], "key")?;
                let algorithm = match key_bytes.len() {
                    16 => &aead::AES_128_GCM,
                    32 => &aead::AES_256_GCM,
                    _ => {
                        return Err(
                            "NotSupportedError: AES-GCM supports 128 and 256 bit keys".to_string()
                        );
                    }
                };
                let nonce = aead::Nonce::try_assume_unique_for_key(&bytes(&args[2], "iv")?)
                    .map_err(|_| "NotSupportedError: AES-GCM needs a 96 bit iv".to_string())?;
                let key = aead::LessSafeKey::new(
                    aead::UnboundKey::new(algorithm, &key_bytes)
                        .map_err(|_| "Invalid AES-GCM key".to_string())?,
                );
                let aad = bytes(&args[4], "additional data")?;
                let mut data = bytes(&args[3], "data")?;
                if args[0] == "aes-gcm-encrypt" {
                    key.seal_in_place_append_tag(nonce, aead::Aad::from(&aad), &mut data)
                        .map_err(|_| "OperationError: AES-GCM encryption failed".to_string())?;
                    Ok(encode(&data))
                } else {
                    let plaintext = key
                        .open_in_place(nonce, aead::Aad::from(&aad), &mut data)
                        .map_err(|_| "OperationError: AES-GCM decryption failed".to_string())?;
                    Ok(encode(plaintext))
                }
            }
            other => Err(format!("Unknown crypto operation: {other}")),
        }
    }

    pub fn wrap_key<'gc>(
        agent: &mut Agent,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        // TODO Implement key wrapping functionality
        let gc = gc.into_nogc();
        Err(agent
            .throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::Error,
                "wrapKey not yet implemented",
                gc,
            )
            .unbind())
    }

    pub fn unwrap_key<'gc>(
        agent: &mut Agent,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        // TODO Implement key unwrapping functionality
        let gc = gc.into_nogc();
        Err(agent
            .throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::Error,
                "unwrapKey not yet implemented",
                gc,
            )
            .unbind())
    }
}

use p256::elliptic_curve::sec1::ToEncodedPoint;

fn p256_secret(data: &[u8]) -> Result<p256::SecretKey, String> {
    if data.len() != 32 {
        return Err("A P-256 private key must be 32 bytes".to_string());
    }
    p256::SecretKey::from_bytes(p256::FieldBytes::from_slice(data))
        .map_err(|_| "Invalid P-256 private key".to_string())
}

fn p256_public(data: &[u8]) -> Result<p256::PublicKey, String> {
    p256::PublicKey::from_sec1_bytes(data).map_err(|_| "Invalid P-256 public key".to_string())
}

fn sha_digest(hash: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let algorithm = match hash {
        "SHA-1" => &ring::digest::SHA1_FOR_LEGACY_USE_ONLY,
        "SHA-256" => &ring::digest::SHA256,
        "SHA-384" => &ring::digest::SHA384,
        "SHA-512" => &ring::digest::SHA512,
        _ => return Err(format!("Unsupported hash: {hash}")),
    };
    Ok(ring::digest::digest(algorithm, data).as_ref().to_vec())
}

fn array16(data: Vec<u8>) -> Result<[u8; 16], String> {
    data.try_into()
        .map_err(|_| "The AES-CTR counter must be exactly 16 bytes".to_string())
}

/// AES-CTR as WebCrypto defines it: the rightmost `length` bits of the counter block are the counter.
fn aes_ctr(key: &[u8], counter: [u8; 16], length: u32, data: &[u8]) -> Result<Vec<u8>, String> {
    use aes::cipher::{BlockEncrypt, KeyInit, generic_array::GenericArray};

    if length == 0 || length > 128 {
        return Err("AES-CTR length must be between 1 and 128".to_string());
    }
    // Refuse to reuse keystream: the counter bits must not wrap within one call
    let blocks = data.len().div_ceil(16) as u128;
    if length < 128 && blocks > (1u128 << length) {
        return Err("AES-CTR data is too long for the counter length".to_string());
    }

    enum Cipher {
        Aes128(aes::Aes128),
        Aes192(aes::Aes192),
        Aes256(aes::Aes256),
    }
    let cipher = match key.len() {
        16 => Cipher::Aes128(aes::Aes128::new(GenericArray::from_slice(key))),
        24 => Cipher::Aes192(aes::Aes192::new(GenericArray::from_slice(key))),
        32 => Cipher::Aes256(aes::Aes256::new(GenericArray::from_slice(key))),
        _ => return Err("AES keys must be 16, 24 or 32 bytes".to_string()),
    };

    let mask: u128 = if length == 128 {
        u128::MAX
    } else {
        (1u128 << length) - 1
    };
    let start = u128::from_be_bytes(counter);
    let nonce = start & !mask;
    let mut count = start & mask;
    let mut output = Vec::with_capacity(data.len());
    for chunk in data.chunks(16) {
        let mut block = GenericArray::clone_from_slice(&(nonce | count).to_be_bytes());
        match &cipher {
            Cipher::Aes128(c) => c.encrypt_block(&mut block),
            Cipher::Aes192(c) => c.encrypt_block(&mut block),
            Cipher::Aes256(c) => c.encrypt_block(&mut block),
        }
        output.extend(chunk.iter().zip(block.iter()).map(|(a, b)| a ^ b));
        count = count.wrapping_add(1) & mask;
    }
    Ok(output)
}
