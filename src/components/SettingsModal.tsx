import { createSignal, For, onMount, Show } from "solid-js";
import { api } from "../api";
import type { AiConfig, FsrsConfig, PdfConfig, PdfOcrEnvStatus } from "../types";
import { AtenasIcon } from "./AtenasIcon";
import {
  COLOR_PALETTES,
  DEFAULT_UI_SETTINGS,
  eventToShortcutString,
  MONO_FONT_OPTIONS,
  UI_FONT_OPTIONS,
  type ShortcutSettings,
  type UiSettings,
} from "../uiSettings";

const DEFAULT_WEIGHTS = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655,
  0.6621,
];

const CUSTOMIZABLE_SHORTCUT_ROWS: {
  key: keyof ShortcutSettings;
  label: string;
  description: string;
}[] = [
  { key: "newTab", label: "New Empty Tab", description: "Open a launcher tab to pick a note, PDF, or view" },
  { key: "closeTab", label: "Close Active Tab", description: "Close the currently focused tab" },
  { key: "focusLastTab", label: "Focus Last Tab", description: "Jump to the rightmost open tab" },
  { key: "newNote", label: "Create New Page", description: "Open the New Page dialog" },
  { key: "focusSearch", label: "Search Vault", description: "Focus the global vault search bar" },
  { key: "toggleSource", label: "Toggle Live / Source", description: "Switch between Live Preview and raw Markdown" },
  { key: "openSettings", label: "Open Settings", description: "Open or close the Settings dialog" },
];

const BUILTIN_SHORTCUTS: { keys: string; action: string; context: string }[] = [
  { keys: "Ctrl + 1 … 9", action: "Focus tab at position 1–9", context: "Tabs" },
  { keys: "Ctrl + 0", action: "Focus rightmost (last) tab", context: "Tabs" },
  { keys: "Ctrl + B / Ctrl + I", action: "Bold / Italic selection", context: "Editor" },
  { keys: "Tab / Shift + Tab", action: "Indent / outdent lists & blocks (4 spaces)", context: "Editor" },
  { keys: "Ctrl + Z / Ctrl + Y", action: "Undo / Redo edits", context: "Editor" },
  { keys: "Ctrl + V", action: "Paste clipboard image as WebP asset", context: "Editor" },
  { keys: "Space / Enter", action: "Reveal flashcard answer", context: "FSRS Review" },
  { keys: "1 / 2 / 3 / 4", action: "Rate card: Again / Hard / Good / Easy", context: "FSRS Review" },
  { keys: "Right-Click", action: "Contextual menu (Explorer, Tabs, Note)", context: "Global" },
];

const MARKDOWN_CHEATSHEET: { syntax: string; result: string }[] = [
  { syntax: "# Heading 1  …  ###### H6", result: "Collapsible headings (click ▾ to fold section)" },
  { syntax: "**bold**  /  *italic*  /  ~~strike~~", result: "Inline text emphasis" },
  { syntax: "`inline code`", result: "Monospace code span" },
  { syntax: "- Item  (Tab for sublist)", result: "Collapsible bullet lists & nested sublists" },
  { syntax: "- [ ] Task  /  - [x] Done", result: "Interactive clickable checkboxes" },
  { syntax: "> Blockquote", result: "Styled callout / quote line" },
  { syntax: "$E = mc^2$  /  $$\\int f(x)dx$$", result: "Inline & display KaTeX math formulas" },
  { syntax: "[[Page Title]]", result: "Wiki-link to another note (creates if missing)" },
  { syntax: "[[book.pdf#p=42]]", result: "Deep-link directly to page 42 of a PDF" },
  { syntax: "![[code:aux/script.py | lang=python]]", result: "Embedded runnable code & interactive terminal" },
  { syntax: "![[card:group_id | strategy=cloze_conceptual]]", result: "Embedded FSRS-5 flashcard block" },
  { syntax: "![[gallery:all | cols=3, rows=2]]", result: "Configurable Notion-style page gallery" },
  { syntax: "![[pdf:book.pdf | page=12, rect=...]]", result: "Embedded cropped figure from a PDF" },
];

interface Props {
  uiSettings: UiSettings;
  onUpdateUiSettings: (next: UiSettings) => void;
  onClose: () => void;
}

export function SettingsModal(props: Props) {
  const [tab, setTab] = createSignal<"styles" | "shortcuts" | "ai" | "fsrs" | "pdf">("styles");
  const [status, setStatus] = createSignal("");
  const [capturingKey, setCapturingKey] = createSignal<keyof ShortcutSettings | null>(null);

  // AI settings (non-secret)
  const [provider, setProvider] = createSignal("openai");
  const [model, setModel] = createSignal("gpt-4o-mini");
  const [baseUrl, setBaseUrl] = createSignal("");
  const [systemPrompt, setSystemPrompt] = createSignal("");
  const [temperature, setTemperature] = createSignal(0.0);

  // Write-only API key input — never loaded back from backend
  const [keyConfigured, setKeyConfigured] = createSignal(false);
  const [apiKeyDraft, setApiKeyDraft] = createSignal("");

  // FSRS settings
  const [retention, setRetention] = createSignal(0.9);
  const [maxInterval, setMaxInterval] = createSignal(36500);
  const [shortTerm, setShortTerm] = createSignal(true);
  const [weightsText, setWeightsText] = createSignal(DEFAULT_WEIGHTS.join(", "));

  // PDF & Local OCR settings
  const [ocrEngine, setOcrEngine] = createSignal<"paddleocr" | "marker">("paddleocr");
  const [pythonPath, setPythonPath] = createSignal("");
  const [ocrLang, setOcrLang] = createSignal("en");
  const [ocrUseGpu, setOcrUseGpu] = createSignal(true);
  const [ocrModelsDir, setOcrModelsDir] = createSignal("");
  const [pdfiumLibPath, setPdfiumLibPath] = createSignal("");
  const [ocrEnvStatus, setOcrEnvStatus] = createSignal<PdfOcrEnvStatus | null>(null);
  const [checkingEnv, setCheckingEnv] = createSignal(false);

  onMount(async () => {
    try {
      const s = await api.getSettings();
      setProvider(s.ai.provider);
      setModel(s.ai.model);
      setBaseUrl(s.ai.base_url);
      setSystemPrompt(s.ai.system_prompt);
      setTemperature(s.ai.temperature);
      setKeyConfigured(s.key_configured);

      setRetention(s.fsrs.desired_retention);
      setMaxInterval(s.fsrs.maximum_interval);
      setShortTerm(s.fsrs.enable_short_term);
      setWeightsText(s.fsrs.weights.join(", "));

      if (s.pdf) {
        setOcrEngine(s.pdf.ocr_engine === "marker" ? "marker" : "paddleocr");
        setPythonPath(s.pdf.python_path || "");
        setOcrLang(s.pdf.ocr_lang || "en");
        setOcrUseGpu(s.pdf.ocr_use_gpu ?? true);
        setOcrModelsDir(s.pdf.ocr_models_dir || "");
        setPdfiumLibPath(s.pdf.pdfium_lib_path || "");
      }
    } catch (e) {
      setStatus(`Failed to load settings: ${String(e)}`);
    }
  });

  function updateAppearance(patch: Partial<UiSettings["appearance"]>) {
    props.onUpdateUiSettings({
      ...props.uiSettings,
      appearance: {
        ...props.uiSettings.appearance,
        ...patch,
      },
    });
  }

  function updateShortcut(key: keyof ShortcutSettings, combo: string) {
    props.onUpdateUiSettings({
      ...props.uiSettings,
      shortcuts: {
        ...props.uiSettings.shortcuts,
        [key]: combo,
      },
    });
  }

  async function handleProviderChange(next: string) {
    setProvider(next);
    setApiKeyDraft("");
    setKeyConfigured(await api.getAiKeyStatus(next));
    if (next === "openai" && !model()) setModel("gpt-4o-mini");
    if (next === "anthropic" && model().startsWith("gpt")) setModel("claude-3-5-sonnet-latest");
    if (next === "gemini" && !model().includes("gemini")) setModel("gemini-2.5-flash");
  }

  async function handleSaveKey() {
    const raw = apiKeyDraft().trim();
    if (!raw) return;
    try {
      const ok = await api.setAiApiKey(provider(), raw);
      // Immediately wipe secret from JS memory
      setApiKeyDraft("");
      setKeyConfigured(ok);
      setStatus("API key securely stored in OS Credential Manager.");
    } catch (e) {
      setStatus(`Keyring error: ${String(e)}`);
    }
  }

  async function handleRemoveKey() {
    await api.deleteAiApiKey(provider());
    setApiKeyDraft("");
    setKeyConfigured(false);
    setStatus("API key removed from OS Credential Manager.");
  }

  async function handleSaveConfig(e: Event) {
    e.preventDefault();
    const parsedWeights = weightsText()
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (parsedWeights.length !== 19) {
      setStatus("FSRS-5 requires exactly 19 numeric weights.");
      return;
    }
    const fsrs: FsrsConfig = {
      desired_retention: Math.min(0.99, Math.max(0.7, retention())),
      maximum_interval: Math.max(1, Math.round(maxInterval())),
      weights: parsedWeights,
      enable_short_term: shortTerm(),
    };
    const ai: AiConfig = {
      provider: provider(),
      model: model().trim(),
      base_url: baseUrl().trim(),
      system_prompt: systemPrompt(),
      temperature: temperature(),
    };
    const pdf: PdfConfig = {
      pdfium_lib_path: pdfiumLibPath().trim(),
      ocr_models_dir: ocrModelsDir().trim(),
      ocr_engine: ocrEngine(),
      python_path: pythonPath().trim(),
      ocr_lang: ocrLang().trim() || "en",
      ocr_use_gpu: ocrUseGpu(),
    };
    try {
      await api.saveSettings(fsrs, ai, pdf);
      setStatus("Settings saved & FSRS schedules updated.");
    } catch (err) {
      setStatus(`Save failed: ${String(err)}`);
    }
  }

  async function handleCheckOcrEnv() {
    setCheckingEnv(true);
    setOcrEnvStatus(null);
    try {
      const res = await api.checkPdfOcrEnv(pythonPath().trim() || undefined);
      setOcrEnvStatus(res);
    } catch (err) {
      setStatus(`Environment check failed: ${String(err)}`);
    } finally {
      setCheckingEnv(false);
    }
  }

  return (
    <div class="modal-backdrop" onClick={props.onClose}>
      <div class="settings-modal settings-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div class="settings-header">
          <h3>Settings</h3>
          <button class="tab-close" onClick={props.onClose}>
            ×
          </button>
        </div>

        <div class="settings-tabs">
          <button
            class={tab() === "styles" ? "active" : ""}
            onClick={() => setTab("styles")}
          >
            <AtenasIcon name="palette" size={14} /> Styles &amp; Fonts
          </button>
          <button
            class={tab() === "shortcuts" ? "active" : ""}
            onClick={() => setTab("shortcuts")}
          >
            <AtenasIcon name="sliders" size={14} /> Shortcuts &amp; Markdown
          </button>
          <button
            class={tab() === "ai" ? "active" : ""}
            onClick={() => setTab("ai")}
          >
            <AtenasIcon name="lock" size={14} /> AI &amp; Keychain
          </button>
          <button
            class={tab() === "fsrs" ? "active" : ""}
            onClick={() => setTab("fsrs")}
          >
            <AtenasIcon name="review" size={14} /> FSRS-5 Scheduler
          </button>
          <button
            class={tab() === "pdf" ? "active" : ""}
            onClick={() => setTab("pdf")}
          >
            <AtenasIcon name="pdf" size={14} /> PDF &amp; OCR
          </button>
        </div>

        <form class="settings-body" onSubmit={(e) => void handleSaveConfig(e)}>
          {/* --- STYLES & FONTS TAB --- */}
          <Show when={tab() === "styles"}>
            <div class="settings-field">
              <div class="settings-label-row">
                <label>Color Palette</label>
                <button
                  type="button"
                  class="meta-action-btn"
                  onClick={() =>
                    props.onUpdateUiSettings({
                      ...props.uiSettings,
                      appearance: { ...DEFAULT_UI_SETTINGS.appearance },
                    })
                  }
                >
                  Reset Styles
                </button>
              </div>
              <div class="palette-grid">
                <For each={COLOR_PALETTES}>
                  {(p) => {
                    const active = () => props.uiSettings.appearance.paletteId === p.id;
                    return (
                      <button
                        type="button"
                        class={`palette-card ${active() ? "active" : ""}`}
                        onClick={() =>
                          updateAppearance({ paletteId: p.id, customAccent: null })
                        }
                      >
                        <div class="palette-swatches">
                          <span style={{ background: p.vars.bg }} />
                          <span style={{ background: p.vars.bgCard }} />
                          <span style={{ background: p.vars.accent }} />
                          <span style={{ background: p.vars.sage }} />
                        </div>
                        <div class="palette-name">{p.name}</div>
                        <div class="palette-desc">{p.description}</div>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>

            <div class="settings-row-2">
              <div class="settings-field">
                <label>Custom Accent Color</label>
                <div class="accent-picker-row">
                  <input
                    type="color"
                    class="accent-color-input"
                    value={
                      props.uiSettings.appearance.customAccent ||
                      (COLOR_PALETTES.find(
                        (p) => p.id === props.uiSettings.appearance.paletteId
                      )?.vars.accent ?? "#e08a5e")
                    }
                    onInput={(e) =>
                      updateAppearance({ customAccent: e.currentTarget.value })
                    }
                  />
                  <span class="accent-hex">
                    {props.uiSettings.appearance.customAccent || "Palette default"}
                  </span>
                  <Show when={props.uiSettings.appearance.customAccent}>
                    <button
                      type="button"
                      class="meta-action-btn"
                      onClick={() => updateAppearance({ customAccent: null })}
                    >
                      Clear
                    </button>
                  </Show>
                </div>
              </div>

              <div class="settings-field">
                <label>
                  Editor Font Size: <strong>{props.uiSettings.appearance.editorFontSize}px</strong>
                </label>
                <input
                  type="range"
                  min="13"
                  max="20"
                  step="1"
                  value={props.uiSettings.appearance.editorFontSize}
                  onInput={(e) =>
                    updateAppearance({ editorFontSize: Number(e.currentTarget.value) })
                  }
                />
              </div>
            </div>

            <div class="settings-row-3">
              <div class="settings-field">
                <label>Interface Font</label>
                <select
                  class="modal-input"
                  value={props.uiSettings.appearance.uiFontId}
                  onChange={(e) => updateAppearance({ uiFontId: e.currentTarget.value })}
                >
                  <For each={UI_FONT_OPTIONS}>
                    {(f) => <option value={f.id}>{f.label}</option>}
                  </For>
                </select>
              </div>

              <div class="settings-field">
                <label>Editor / Note Font</label>
                <select
                  class="modal-input"
                  value={props.uiSettings.appearance.editorFontId}
                  onChange={(e) =>
                    updateAppearance({ editorFontId: e.currentTarget.value })
                  }
                >
                  <For each={UI_FONT_OPTIONS}>
                    {(f) => <option value={f.id}>{f.label}</option>}
                  </For>
                </select>
              </div>

              <div class="settings-field">
                <label>Code / Monospace Font</label>
                <select
                  class="modal-input"
                  value={props.uiSettings.appearance.monoFontId}
                  onChange={(e) => updateAppearance({ monoFontId: e.currentTarget.value })}
                >
                  <For each={MONO_FONT_OPTIONS}>
                    {(f) => <option value={f.id}>{f.label}</option>}
                  </For>
                </select>
              </div>
            </div>
          </Show>

          {/* --- SHORTCUTS & MARKDOWN REFERENCE TAB --- */}
          <Show when={tab() === "shortcuts"}>
            <div class="settings-field">
              <div class="settings-label-row">
                <label>Keyboard Shortcuts (click a key to customize)</label>
                <button
                  type="button"
                  class="meta-action-btn"
                  onClick={() =>
                    props.onUpdateUiSettings({
                      ...props.uiSettings,
                      shortcuts: { ...DEFAULT_UI_SETTINGS.shortcuts },
                    })
                  }
                >
                  Reset Shortcuts
                </button>
              </div>
              <div class="shortcut-table">
                <For each={CUSTOMIZABLE_SHORTCUT_ROWS}>
                  {(row) => {
                    const isCapturing = () => capturingKey() === row.key;
                    return (
                      <div class="shortcut-row">
                        <div class="shortcut-info">
                          <span class="shortcut-name">{row.label}</span>
                          <span class="shortcut-desc">{row.description}</span>
                        </div>
                        <button
                          type="button"
                          class={`shortcut-key-btn ${isCapturing() ? "capturing" : ""}`}
                          onClick={() =>
                            setCapturingKey(isCapturing() ? null : row.key)
                          }
                          onKeyDown={(e) => {
                            if (!isCapturing()) return;
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.key === "Escape") {
                              setCapturingKey(null);
                              return;
                            }
                            const combo = eventToShortcutString(e);
                            if (combo) {
                              updateShortcut(row.key, combo);
                              setCapturingKey(null);
                            }
                          }}
                          onBlur={() => {
                            if (isCapturing()) setCapturingKey(null);
                          }}
                        >
                          {isCapturing()
                            ? "Press keys..."
                            : props.uiSettings.shortcuts[row.key]}
                        </button>
                      </div>
                    );
                  }}
                </For>
              </div>
            </div>

            <div class="settings-field">
              <label>Built-in Navigation &amp; Editor Shortcuts</label>
              <div class="shortcut-table">
                <For each={BUILTIN_SHORTCUTS}>
                  {(item) => (
                    <div class="shortcut-row">
                      <div class="shortcut-info">
                        <span class="shortcut-name">{item.action}</span>
                        <span class="shortcut-desc">{item.context}</span>
                      </div>
                      <kbd class="shortcut-kbd">{item.keys}</kbd>
                    </div>
                  )}
                </For>
              </div>
            </div>

            <div class="settings-field">
              <label>Markdown &amp; Atenas Syntax Summary</label>
              <div class="md-ref-table">
                <For each={MARKDOWN_CHEATSHEET}>
                  {(item) => (
                    <div class="md-ref-row">
                      <code class="md-ref-syntax">{item.syntax}</code>
                      <span class="md-ref-desc">{item.result}</span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>

          {/* --- AI & KEYCHAIN TAB --- */}
          <Show when={tab() === "ai"}>
            <div class="settings-field">
              <label>Provider</label>
              <select
                class="modal-input"
                value={provider()}
                onChange={(e) => void handleProviderChange(e.currentTarget.value)}
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Google Gemini</option>
                <option value="custom">Custom (OpenAI-Compatible / Local)</option>
              </select>
            </div>

            <div class="settings-field">
              <label>Model ID</label>
              <input
                class="modal-input"
                type="text"
                value={model()}
                onInput={(e) => setModel(e.currentTarget.value)}
                placeholder="e.g. gpt-4o-mini, gemini-2.5-flash, claude-3-5-sonnet-latest"
              />
            </div>

            <Show when={provider() === "custom"}>
              <div class="settings-field">
                <label>Base URL</label>
                <input
                  class="modal-input"
                  type="text"
                  value={baseUrl()}
                  onInput={(e) => setBaseUrl(e.currentTarget.value)}
                  placeholder="e.g. http://localhost:11434/v1"
                />
              </div>
            </Show>

            <div class="security-box">
              <div class="security-box-head">
                <span>API Key (Write-Only OS Credential Manager)</span>
                <span class={`key-badge ${keyConfigured() ? "ok" : ""}`}>
                  {keyConfigured() ? "Stored in Keychain" : "Not set"}
                </span>
              </div>
              <p class="security-note">
                Keys are written directly to Windows Credential Manager / OS Keychain and
                never saved in <code>config.toml</code>, vault files, or browser storage.
                Once saved, the key cannot be read back by the UI or external tools.
              </p>
              <div class="security-row">
                <input
                  class="modal-input"
                  type="password"
                  autocomplete="off"
                  spellcheck={false}
                  placeholder="Enter new API key..."
                  value={apiKeyDraft()}
                  onInput={(e) => setApiKeyDraft(e.currentTarget.value)}
                />
                <button
                  type="button"
                  class="btn btn-primary"
                  onClick={() => void handleSaveKey()}
                >
                  Store Key
                </button>
                <Show when={keyConfigured()}>
                  <button
                    type="button"
                    class="btn"
                    onClick={() => void handleRemoveKey()}
                  >
                    Remove
                  </button>
                </Show>
              </div>
            </div>

            <div class="settings-field">
              <label>Flashcard System Prompt</label>
              <textarea
                class="modal-input settings-textarea"
                rows={4}
                value={systemPrompt()}
                onInput={(e) => setSystemPrompt(e.currentTarget.value)}
              />
            </div>
          </Show>

          {/* --- FSRS-5 TAB --- */}
          <Show when={tab() === "fsrs"}>
            <div class="settings-field">
              <label>
                Desired Retention: <strong>{(retention() * 100).toFixed(0)}%</strong>
              </label>
              <input
                type="range"
                min="0.70"
                max="0.98"
                step="0.01"
                value={retention()}
                onInput={(e) => setRetention(Number(e.currentTarget.value))}
              />
            </div>

            <div class="settings-field">
              <label>Maximum Interval (days)</label>
              <input
                class="modal-input"
                type="number"
                min="1"
                max="36500"
                value={maxInterval()}
                onInput={(e) => setMaxInterval(Number(e.currentTarget.value))}
              />
            </div>

            <div class="settings-field settings-checkbox">
              <label>
                <input
                  type="checkbox"
                  checked={shortTerm()}
                  onChange={(e) => setShortTerm(e.currentTarget.checked)}
                />
                Enable same-day short-term FSRS-5 scheduling
              </label>
            </div>

            <div class="settings-field">
              <div class="settings-label-row">
                <label>FSRS-5 Weights (19 comma-separated values)</label>
                <button
                  type="button"
                  class="meta-action-btn"
                  onClick={() => setWeightsText(DEFAULT_WEIGHTS.join(", "))}
                >
                  Reset Defaults
                </button>
              </div>
              <textarea
                class="modal-input settings-textarea"
                rows={3}
                value={weightsText()}
                onInput={(e) => setWeightsText(e.currentTarget.value)}
              />
            </div>
          </Show>

          {/* --- PDF & OCR TAB --- */}
          <Show when={tab() === "pdf"}>
            <div class="settings-field">
              <label>Default Full-PDF OCR Engine</label>
              <select
                class="modal-input"
                value={ocrEngine()}
                onChange={(e) =>
                  setOcrEngine(e.currentTarget.value === "marker" ? "marker" : "paddleocr")
                }
              >
                <option value="paddleocr">PaddleOCR (fast per-page spans &amp; text)</option>
                <option value="marker">Marker (structured Markdown, tables &amp; LaTeX)</option>
              </select>
            </div>

            <div class="settings-field">
              <div class="settings-label-row">
                <label>Python Executable / Venv Path (empty = auto-detect)</label>
                <button
                  type="button"
                  class="meta-action-btn"
                  disabled={checkingEnv()}
                  onClick={() => void handleCheckOcrEnv()}
                >
                  {checkingEnv() ? "Checking..." : "Test Environment"}
                </button>
              </div>
              <input
                class="modal-input"
                value={pythonPath()}
                onInput={(e) => setPythonPath(e.currentTarget.value)}
                placeholder="e.g. C:\Users\...\ocr-venv\Scripts\python.exe"
              />
              <Show when={ocrEnvStatus()}>
                {(env) => (
                  <div class="settings-hint" style={{ "margin-top": "6px" }}>
                    <Show
                      when={!env().error}
                      fallback={<span style={{ color: "var(--danger, #f87171)" }}>{env().error}</span>}
                    >
                      Python {env().python_version} ({env().python_executable}) — PaddleOCR:{" "}
                      <strong>{env().paddleocr_available ? "Installed" : "Missing"}</strong>, Marker:{" "}
                      <strong>{env().marker_available ? "Installed" : "Missing"}</strong>
                    </Show>
                  </div>
                )}
              </Show>
            </div>

            <div class="settings-field">
              <label>PaddleOCR Language Code</label>
              <input
                class="modal-input"
                value={ocrLang()}
                onInput={(e) => setOcrLang(e.currentTarget.value)}
                placeholder="en, pt, ch, fr, de..."
              />
            </div>

            <div class="settings-field settings-checkbox">
              <label>
                <input
                  type="checkbox"
                  checked={ocrUseGpu()}
                  onChange={(e) => setOcrUseGpu(e.currentTarget.checked)}
                />
                Use GPU acceleration when available (CUDA / DirectML)
              </label>
            </div>

            <div class="settings-field">
              <label>OCR Models Cache Directory (optional)</label>
              <input
                class="modal-input"
                value={ocrModelsDir()}
                onInput={(e) => setOcrModelsDir(e.currentTarget.value)}
                placeholder="Leave blank for default (~/.cache / ~/.paddleocr)"
              />
            </div>

            <div class="settings-field">
              <label>Custom PDFium Library Path (optional)</label>
              <input
                class="modal-input"
                value={pdfiumLibPath()}
                onInput={(e) => setPdfiumLibPath(e.currentTarget.value)}
                placeholder="Leave blank to use bundled pdfium.dll"
              />
            </div>
          </Show>

          <Show when={status()}>
            <div class="settings-status">{status()}</div>
          </Show>

          <div class="modal-actions">
            <button type="button" class="btn" onClick={props.onClose}>
              Close
            </button>
            <Show when={tab() === "ai" || tab() === "fsrs" || tab() === "pdf"}>
              <button type="submit" class="btn btn-primary">
                Save Settings
              </button>
            </Show>
          </div>
        </form>
      </div>
    </div>
  );
}
