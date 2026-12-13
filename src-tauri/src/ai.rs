use crate::config::AiConfig;
use crate::error::{AppError, AppResult};
use crate::srs::CardItemFile;
use base64::Engine;
use keyring::Entry;
use serde::{Deserialize, Serialize};
use serde_json::json;

const KEYRING_SERVICE: &str = "com.atenas.app";

fn keyring_account(provider: &str) -> String {
    format!("ai_api_key_{}", provider.trim().to_lowercase())
}

/// Stores an API key directly in the OS Credential Manager (write-only; never written to disk or logged).
pub fn set_api_key(provider: &str, api_key: &str) -> AppResult<()> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return delete_api_key(provider);
    }
    let entry = Entry::new(KEYRING_SERVICE, &keyring_account(provider))
        .map_err(|e| AppError::Runner(format!("Keyring init failed: {e}")))?;
    entry
        .set_password(trimmed)
        .map_err(|e| AppError::Runner(format!("Keyring save failed: {e}")))?;
    Ok(())
}

/// Returns ONLY whether a key is stored in the OS Credential Manager (never returns the secret).
pub fn has_api_key(provider: &str) -> bool {
    let Ok(entry) = Entry::new(KEYRING_SERVICE, &keyring_account(provider)) else {
        return false;
    };
    match entry.get_password() {
        Ok(pw) => !pw.trim().is_empty(),
        Err(_) => false,
    }
}

pub fn delete_api_key(provider: &str) -> AppResult<()> {
    let entry = Entry::new(KEYRING_SERVICE, &keyring_account(provider))
        .map_err(|e| AppError::Runner(format!("Keyring init failed: {e}")))?;
    let _ = entry.delete_credential();
    Ok(())
}

/// Private internal loader — never exposed via IPC.
fn load_api_key(provider: &str) -> AppResult<String> {
    let entry = Entry::new(KEYRING_SERVICE, &keyring_account(provider))
        .map_err(|e| AppError::Runner(format!("Keyring init failed: {e}")))?;
    let secret = entry.get_password().map_err(|_| {
        AppError::Runner(format!(
            "No API key configured for provider '{provider}'. Add it in Settings → AI."
        ))
    })?;
    if secret.trim().is_empty() {
        return Err(AppError::Runner(format!(
            "API key for '{provider}' is empty. Add it in Settings → AI."
        )));
    }
    Ok(secret)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardSyncOperation {
    pub action: String, // "keep" | "update" | "add" | "retire"
    pub local_key: String,
    #[serde(default)]
    pub front: String,
    #[serde(default)]
    pub back: String,
}

#[derive(Debug, Deserialize)]
struct LlmCardSyncResponse {
    #[serde(default)]
    operations: Vec<CardSyncOperation>,
}

/// Calls the configured LLM provider using the key from OS Credential Manager
/// and returns diff-aware flashcard patch operations (`keep | update | add | retire`).
pub async fn request_diff_card_sync(
    ai_cfg: &AiConfig,
    note_excerpt: &str,
    existing_cards: &[CardItemFile],
) -> AppResult<Vec<CardSyncOperation>> {
    let provider = ai_cfg.provider.trim().to_lowercase();
    let existing_json = serde_json::to_string_pretty(
        &existing_cards
            .iter()
            .filter(|c| !c.suspended)
            .map(|c| {
                json!({
                    "local_key": c.local_key,
                    "front": c.front_md,
                    "back": c.back_md
                })
            })
            .collect::<Vec<_>>(),
    )
    .unwrap_or_else(|_| "[]".to_string());

    let user_prompt = format!(
        "Note content:\n---\n{note_excerpt}\n---\n\nExisting flashcards (JSON):\n{existing_json}\n\nReturn ONLY a valid JSON object matching {{\"operations\": [{{\"action\": \"keep\"|\"update\"|\"add\"|\"retire\", \"local_key\": \"snake_case_id\", \"front\": \"...\", \"back\": \"...\"}}]}}."
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| AppError::Runner(format!("HTTP client error: {e}")))?;

    let raw_content = match provider.as_str() {
        "anthropic" => {
            let api_key = load_api_key("anthropic")?;
            let url = if ai_cfg.base_url.trim().is_empty() {
                "https://api.anthropic.com/v1/messages".to_string()
            } else {
                ai_cfg.base_url.trim().to_string()
            };
            let resp = client
                .post(&url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": ai_cfg.model,
                    "max_tokens": 2048,
                    "temperature": ai_cfg.temperature,
                    "system": ai_cfg.system_prompt,
                    "messages": [{"role": "user", "content": user_prompt}]
                }))
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Anthropic request failed: {e}")))?;

            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid Anthropic JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!(
                    "Anthropic API error ({status}): {body}"
                )));
            }
            body["content"][0]["text"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
        "gemini" => {
            let api_key = load_api_key("gemini")?;
            let url = if ai_cfg.base_url.trim().is_empty() {
                format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                    ai_cfg.model.trim()
                )
            } else {
                ai_cfg.base_url.trim().to_string()
            };
            let resp = client
                .post(&url)
                .header("x-goog-api-key", api_key)
                .json(&json!({
                    "systemInstruction": { "parts": [{"text": ai_cfg.system_prompt}] },
                    "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                    "generationConfig": {
                        "temperature": ai_cfg.temperature,
                        "responseMimeType": "application/json"
                    }
                }))
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Gemini request failed: {e}")))?;

            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid Gemini JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("Gemini API error ({status}): {body}")));
            }
            body["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
        _ => {
            // "openai" or "custom" OpenAI-compatible endpoint (e.g. Ollama / LiteLLM / OpenRouter)
            let url = if ai_cfg.base_url.trim().is_empty() {
                "https://api.openai.com/v1/chat/completions".to_string()
            } else {
                let base = ai_cfg.base_url.trim().trim_end_matches('/');
                if base.ends_with("/chat/completions") {
                    base.to_string()
                } else {
                    format!("{base}/chat/completions")
                }
            };
            let mut req = client.post(&url).json(&json!({
                "model": ai_cfg.model,
                "temperature": ai_cfg.temperature,
                "response_format": { "type": "json_object" },
                "messages": [
                    {"role": "system", "content": ai_cfg.system_prompt},
                    {"role": "user", "content": user_prompt}
                ]
            }));
            if provider == "openai" {
                let api_key = load_api_key("openai")?;
                req = req.bearer_auth(api_key);
            } else if let Ok(api_key) = load_api_key("custom") {
                req = req.bearer_auth(api_key);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("LLM request failed: {e}")))?;

            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid LLM JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("LLM API error ({status}): {body}")));
            }
            body["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
    };

    let cleaned = extract_json_object(&raw_content);
    let parsed: LlmCardSyncResponse = serde_json::from_str(cleaned)
        .map_err(|e| AppError::Runner(format!("Failed to parse LLM card JSON: {e}")))?;
    Ok(parsed.operations)
}

fn extract_json_object(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if end >= start {
            return &trimmed[start..=end];
        }
    }
    trimmed
}

/// Vision-capable LLM OCR for scanned PDF text or mathematical equations (`mode = "text" | "latex"`).
/// Uses the API key stored exclusively in the OS Credential Manager.
pub async fn request_vision_ocr(
    ai_cfg: &AiConfig,
    png_bytes: &[u8],
    mode: &str,
) -> AppResult<String> {
    let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
    let prompt = if mode == "latex" {
        "Transcribe the mathematical equation(s) in this cropped textbook image into clean LaTeX. Return ONLY the LaTeX expression wrapped in $$...$$ (for display math) or $...$ (for inline math), with no explanation or markdown code fences."
    } else {
        "Transcribe the exact text in this cropped document image cleanly. Use $LaTeX$ for any inline mathematical symbols. Return ONLY the transcribed text."
    };

    let provider = ai_cfg.provider.trim().to_lowercase();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| AppError::Runner(format!("HTTP client error: {e}")))?;

    let text = match provider.as_str() {
        "anthropic" => {
            let api_key = load_api_key("anthropic")?;
            let url = if ai_cfg.base_url.trim().is_empty() {
                "https://api.anthropic.com/v1/messages".to_string()
            } else {
                ai_cfg.base_url.trim().to_string()
            };
            let resp = client
                .post(&url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": ai_cfg.model,
                    "max_tokens": 1024,
                    "temperature": 0.0,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": "image/png",
                                    "data": b64
                                }
                            },
                            { "type": "text", "text": prompt }
                        ]
                    }]
                }))
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Anthropic OCR failed: {e}")))?;
            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid Anthropic JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("Anthropic OCR error ({status}): {body}")));
            }
            body["content"][0]["text"].as_str().unwrap_or("").to_string()
        }
        "gemini" => {
            let api_key = load_api_key("gemini")?;
            let url = if ai_cfg.base_url.trim().is_empty() {
                format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                    ai_cfg.model.trim()
                )
            } else {
                ai_cfg.base_url.trim().to_string()
            };
            let resp = client
                .post(&url)
                .header("x-goog-api-key", api_key)
                .json(&json!({
                    "contents": [{
                        "role": "user",
                        "parts": [
                            { "inlineData": { "mimeType": "image/png", "data": b64 } },
                            { "text": prompt }
                        ]
                    }],
                    "generationConfig": { "temperature": 0.0 }
                }))
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Gemini OCR failed: {e}")))?;
            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid Gemini JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("Gemini OCR error ({status}): {body}")));
            }
            body["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
        _ => {
            let url = if ai_cfg.base_url.trim().is_empty() {
                "https://api.openai.com/v1/chat/completions".to_string()
            } else {
                let base = ai_cfg.base_url.trim().trim_end_matches('/');
                if base.ends_with("/chat/completions") {
                    base.to_string()
                } else {
                    format!("{base}/chat/completions")
                }
            };
            let mut req = client.post(&url).json(&json!({
                "model": ai_cfg.model,
                "temperature": 0.0,
                "messages": [{
                    "role": "user",
                    "content": [
                        { "type": "text", "text": prompt },
                        {
                            "type": "image_url",
                            "image_url": { "url": format!("data:image/png;base64,{b64}") }
                        }
                    ]
                }]
            }));
            if provider == "openai" {
                let api_key = load_api_key("openai")?;
                req = req.bearer_auth(api_key);
            } else if let Ok(api_key) = load_api_key("custom") {
                req = req.bearer_auth(api_key);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Vision OCR failed: {e}")))?;
            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid OCR JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("Vision OCR error ({status}): {body}")));
            }
            body["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
    };

    Ok(text.trim().to_string())
}

/// Executes a general markdown text/review request against the selected provider & model
/// using the API key already registered in the OS Credential Manager.
pub async fn request_chat_completion(
    provider: &str,
    model: &str,
    base_url: &str,
    system_prompt: &str,
    user_prompt: &str,
    temperature: f64,
) -> AppResult<String> {
    let prov = provider.trim().to_lowercase();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| AppError::Runner(format!("HTTP client error: {e}")))?;

    let text = match prov.as_str() {
        "anthropic" => {
            let api_key = load_api_key("anthropic")?;
            let url = if base_url.trim().is_empty() {
                "https://api.anthropic.com/v1/messages".to_string()
            } else {
                base_url.trim().to_string()
            };
            let mut payload = json!({
                "model": model.trim(),
                "max_tokens": 4096,
                "temperature": temperature,
                "messages": [{"role": "user", "content": user_prompt}]
            });
            if !system_prompt.trim().is_empty() {
                payload["system"] = json!(system_prompt);
            }
            let resp = client
                .post(&url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Anthropic request failed: {e}")))?;
            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid Anthropic JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!(
                    "Anthropic API error ({status}): {body}"
                )));
            }
            body["content"][0]["text"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
        "gemini" => {
            let api_key = load_api_key("gemini")?;
            let url = if base_url.trim().is_empty() {
                format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                    model.trim()
                )
            } else {
                base_url.trim().to_string()
            };
            let mut payload = json!({
                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                "generationConfig": { "temperature": temperature }
            });
            if !system_prompt.trim().is_empty() {
                payload["systemInstruction"] = json!({ "parts": [{"text": system_prompt}] });
            }
            let resp = client
                .post(&url)
                .header("x-goog-api-key", api_key)
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("Gemini request failed: {e}")))?;
            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid Gemini JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("Gemini API error ({status}): {body}")));
            }
            body["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
        _ => {
            let url = if base_url.trim().is_empty() {
                "https://api.openai.com/v1/chat/completions".to_string()
            } else {
                let base = base_url.trim().trim_end_matches('/');
                if base.ends_with("/chat/completions") {
                    base.to_string()
                } else {
                    format!("{base}/chat/completions")
                }
            };
            let mut messages = Vec::new();
            if !system_prompt.trim().is_empty() {
                messages.push(json!({"role": "system", "content": system_prompt}));
            }
            messages.push(json!({"role": "user", "content": user_prompt}));

            let mut req = client.post(&url).json(&json!({
                "model": model.trim(),
                "temperature": temperature,
                "messages": messages
            }));
            if prov == "openai" {
                let api_key = load_api_key("openai")?;
                req = req.bearer_auth(api_key);
            } else if let Ok(api_key) = load_api_key("custom") {
                req = req.bearer_auth(api_key);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::Runner(format!("LLM request failed: {e}")))?;
            let status = resp.status();
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::Runner(format!("Invalid LLM JSON: {e}")))?;
            if !status.is_success() {
                return Err(AppError::Runner(format!("LLM API error ({status}): {body}")));
            }
            body["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("")
                .to_string()
        }
    };

    Ok(text.trim().to_string())
}
