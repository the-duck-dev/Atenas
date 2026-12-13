use crate::error::{AppError, AppResult};
use crate::vault::atomic_write;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

pub const DEFAULT_FSRS5_WEIGHTS: [f64; 19] = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
    1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanguageProfile {
    pub compile_cmd: Option<String>,
    pub run_cmd: String,
    #[serde(default = "default_mode")]
    pub default_mode: String,
    #[serde(default = "default_timeout")]
    pub timeout_sec: u64,
}

fn default_mode() -> String {
    "terminal".to_string()
}

fn default_timeout() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupervisorConfig {
    #[serde(default = "default_throttle_delay")]
    pub background_throttle_delay_sec: u64,
    #[serde(default = "default_cpu_rate")]
    pub background_cpu_rate_percent: u32,
    #[serde(default = "default_max_procs")]
    pub max_concurrent_processes: usize,
}

fn default_throttle_delay() -> u64 {
    15
}

fn default_cpu_rate() -> u32 {
    15
}

fn default_max_procs() -> usize {
    6
}

impl Default for SupervisorConfig {
    fn default() -> Self {
        Self {
            background_throttle_delay_sec: default_throttle_delay(),
            background_cpu_rate_percent: default_cpu_rate(),
            max_concurrent_processes: default_max_procs(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsrsConfig {
    #[serde(default = "default_retention")]
    pub desired_retention: f64,
    #[serde(default = "default_max_interval")]
    pub maximum_interval: i64,
    #[serde(default = "default_weights")]
    pub weights: Vec<f64>,
    #[serde(default = "default_short_term")]
    pub enable_short_term: bool,
}

fn default_retention() -> f64 {
    0.90
}

fn default_max_interval() -> i64 {
    36500
}

fn default_weights() -> Vec<f64> {
    DEFAULT_FSRS5_WEIGHTS.to_vec()
}

fn default_short_term() -> bool {
    true
}

impl Default for FsrsConfig {
    fn default() -> Self {
        Self {
            desired_retention: default_retention(),
            maximum_interval: default_max_interval(),
            weights: default_weights(),
            enable_short_term: default_short_term(),
        }
    }
}

/// Non-secret AI configuration stored in `.system/config.toml`.
/// API keys are NEVER stored here — they live exclusively in the OS Credential Manager (`keyring`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiConfig {
    #[serde(default = "default_ai_provider")]
    pub provider: String, // "openai" | "anthropic" | "gemini" | "custom"
    #[serde(default = "default_ai_model")]
    pub model: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default = "default_ai_prompt")]
    pub system_prompt: String,
    #[serde(default)]
    pub temperature: f64,
}

fn default_ai_provider() -> String {
    "openai".to_string()
}

fn default_ai_model() -> String {
    "gpt-4o-mini".to_string()
}

fn default_ai_prompt() -> String {
    "You are an expert spaced-repetition flashcard author. Given a note excerpt and any existing flashcards, output strict JSON with an `operations` array of `{action: \"keep\"|\"update\"|\"add\"|\"retire\", local_key, front, back}`. Keep questions atomic, conceptual, and use $LaTeX$ where appropriate. Preserve existing `local_key` values when updating.".to_string()
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            provider: default_ai_provider(),
            model: default_ai_model(),
            base_url: String::new(),
            system_prompt: default_ai_prompt(),
            temperature: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfConfig {
    #[serde(default)]
    pub pdfium_lib_path: String,
    #[serde(default)]
    pub ocr_models_dir: String,
    #[serde(default = "default_ocr_engine")]
    pub ocr_engine: String, // "paddleocr" | "marker"
    #[serde(default)]
    pub python_path: String, // path to Python executable / venv; empty = auto-detect
    #[serde(default = "default_ocr_lang")]
    pub ocr_lang: String,
    #[serde(default = "default_ocr_use_gpu")]
    pub ocr_use_gpu: bool,
}

fn default_ocr_engine() -> String {
    "paddleocr".to_string()
}

fn default_ocr_lang() -> String {
    "en".to_string()
}

fn default_ocr_use_gpu() -> bool {
    true
}

impl Default for PdfConfig {
    fn default() -> Self {
        Self {
            pdfium_lib_path: String::new(),
            ocr_models_dir: String::new(),
            ocr_engine: default_ocr_engine(),
            python_path: String::new(),
            ocr_lang: default_ocr_lang(),
            ocr_use_gpu: default_ocr_use_gpu(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VaultConfig {
    #[serde(default)]
    pub languages: HashMap<String, LanguageProfile>,
    #[serde(default)]
    pub supervisor: SupervisorConfig,
    #[serde(default)]
    pub fsrs: FsrsConfig,
    #[serde(default)]
    pub ai: AiConfig,
    #[serde(default)]
    pub pdf: PdfConfig,
}

impl VaultConfig {
    pub fn load(vault_root: &Path) -> AppResult<Self> {
        let config_path = vault_root.join(".system/config.toml");
        let mut cfg = if config_path.exists() {
            let raw = std::fs::read_to_string(&config_path)?;
            toml::from_str::<VaultConfig>(&raw)?
        } else {
            VaultConfig::default()
        };

        cfg.languages.entry("python".into()).or_insert_with(|| LanguageProfile {
            compile_cmd: None,
            run_cmd: "python -u {file}".into(),
            default_mode: "terminal".into(),
            timeout_sec: 60,
        });
        cfg.languages.entry("cpp".into()).or_insert_with(|| LanguageProfile {
            compile_cmd: Some("g++ -O2 -Wall {file} -o {bin}".into()),
            run_cmd: "{bin}".into(),
            default_mode: "terminal".into(),
            timeout_sec: 30,
        });
        cfg.languages.entry("c".into()).or_insert_with(|| LanguageProfile {
            compile_cmd: Some("gcc -O2 -Wall {file} -o {bin}".into()),
            run_cmd: "{bin}".into(),
            default_mode: "terminal".into(),
            timeout_sec: 30,
        });
        cfg.languages.entry("javascript".into()).or_insert_with(|| LanguageProfile {
            compile_cmd: None,
            run_cmd: "node {file}".into(),
            default_mode: "terminal".into(),
            timeout_sec: 30,
        });
        cfg.languages.entry("lean".into()).or_insert_with(|| LanguageProfile {
            compile_cmd: None,
            run_cmd: "lean {file}".into(),
            default_mode: "terminal".into(),
            timeout_sec: 60,
        });

        if cfg.fsrs.weights.len() != 19 {
            cfg.fsrs.weights = DEFAULT_FSRS5_WEIGHTS.to_vec();
        }
        cfg.fsrs.desired_retention = cfg.fsrs.desired_retention.clamp(0.70, 0.99);
        cfg.fsrs.maximum_interval = cfg.fsrs.maximum_interval.clamp(1, 36500);

        Ok(cfg)
    }

    pub fn save(&self, vault_root: &Path) -> AppResult<()> {
        let config_path = vault_root.join(".system/config.toml");
        let body = toml::to_string_pretty(self)
            .map_err(|e| AppError::Runner(format!("Failed to serialize config.toml: {e}")))?;
        atomic_write(&config_path, body.as_bytes())
    }

    pub fn get_language(&self, lang: &str) -> AppResult<&LanguageProfile> {
        let lower = lang.trim().to_lowercase();
        let key = match lower.as_str() {
            "py" => "python",
            "c++" => "cpp",
            "js" => "javascript",
            "lean4" => "lean",
            other => other,
        };
        self.languages
            .get(key)
            .ok_or_else(|| AppError::Runner(format!("No language profile configured for '{lang}'")))
    }
}

/// Parses a command template and optional extra flags with `shlex` into `(program, args)`
/// without ever invoking a shell wrapper (`cmd /C` or `sh -c`).
pub fn build_argv(
    template: &str,
    file: &Path,
    bin: &Path,
    extra_flags: Option<&str>,
) -> AppResult<(String, Vec<String>)> {
    let tokens = shlex::split(template)
        .ok_or_else(|| AppError::Runner(format!("Invalid quoting in command template: {template}")))?;
    if tokens.is_empty() {
        return Err(AppError::Runner("Empty command template".into()));
    }

    let file_str = file.to_string_lossy();
    let bin_str = bin.to_string_lossy();

    let mut expanded: Vec<String> = tokens
        .into_iter()
        .map(|tok| tok.replace("{file}", &file_str).replace("{bin}", &bin_str))
        .collect();

    if let Some(flags) = extra_flags {
        let trimmed = flags.trim();
        if !trimmed.is_empty() {
            let extra = shlex::split(trimmed)
                .ok_or_else(|| AppError::Runner(format!("Invalid quoting in flags: {trimmed}")))?;
            expanded.extend(extra);
        }
    }

    let program = expanded.remove(0);
    Ok((program, expanded))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_direct_argv_with_shlex_without_shell() {
        let (prog, args) = build_argv(
            "g++ -std=c++23 -O2 {file} -o {bin}",
            Path::new("sim.cpp"),
            Path::new("C:/cache/sim.exe"),
            Some("-lSDL2 \"-DNAME=test\""),
        )
        .expect("argv");
        assert_eq!(prog, "g++");
        assert_eq!(
            args,
            vec![
                "-std=c++23",
                "-O2",
                "sim.cpp",
                "-o",
                "C:/cache/sim.exe",
                "-lSDL2",
                "-DNAME=test"
            ]
        );
    }
}
