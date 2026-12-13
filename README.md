# Atenas

A local-first Zettelkasten, block-based knowledge workspace, FSRS spaced-repetition studio, PDF viewer with OCR, and interactive code runner (Python, C++, Lean 4).

## Features

- **Local-First Markdown Vault:** Notes, backlinks, graph view, canvas boards, and SQLite-backed indexing stored locally in your vault.
- **Block Workspace & Rich Editor:** CodeMirror 6 live markdown preview, KaTeX math rendering, tables, callouts, and embedded cards.
- **Spaced Repetition (FSRS):** Integrated flashcard generation, review queue, and FSRS-5 scheduling.
- **PDF Studio & OCR:** Native PDF rendering via PDFium, annotations, region OCR (PDFium text extraction + optional Cloud Vision LLM), and optional local full-PDF OCR (PaddleOCR or Marker).
- **Interactive Code Blocks:** Execute Python, C++, and Lean 4 (including Mathlib) blocks directly from notes via an integrated PTY terminal.

## Download & Installation (Windows)

### Option 1: Customizable Downloader (Recommended)

Download **`Atenas-Downloader.exe`** from the [GitHub Releases](https://github.com/the-duck-dev/Atenas/releases) page. The downloader lets you customize your installation:

- **Atenas Core App** (required): Downloads and runs the latest Windows installer (`Atenas_<version>_x64-setup.exe`).
- **Local Full-PDF OCR** (optional):
  - *None* (uses built-in PDFium text extraction and optional Cloud Vision API)
  - *PaddleOCR* (fast, lightweight local OCR)
  - *Marker* (layout-aware PDF-to-Markdown)
  - *Both*
- **Lean 4** (optional):
  - *None*
  - *Lean 4 (`elan`)* (installs the `elan` toolchain manager and default Lean 4)
  - *Lean 4 + Mathlib* (installs `elan`, initializes a Lake + Mathlib workspace in `<vault>/.system/lean/mathlib_env`, and fetches prebuilt `.olean` cache)

### Option 2: Direct Installer

Download `Atenas_<version>_x64-setup.exe` (NSIS) or `Atenas_<version>_x64_en-US.msi` directly from [Releases](https://github.com/the-duck-dev/Atenas/releases).

## Building from Source

### Prerequisites

- **Node.js** (v20+) & `npm`
- **Rust** (stable toolchain via `rustup`)
- **Windows:** WebView2 Runtime (bundled via Tauri bootstrapper)

### Commands

```bash
# Install frontend dependencies
npm install

# Run in development mode
npm run tauri dev

# Typecheck and build frontend
npm run build

# Build Windows installers (NSIS & MSI)
npm run build:exe
```

Built installers are output to `src-tauri/target/release/bundle/`.

## Security & Privacy

- **Local Execution:** Executable code blocks (`python`, `cpp`, `lean`) run directly on your machine via PTY without container/VM sandboxing. Only run code blocks from notes you trust. See [SECURITY.md](SECURITY.md) for details.
- **API Keys:** Optional AI provider keys (OpenAI, Anthropic, Gemini, Custom) are stored exclusively in your OS Credential Manager (`keyring`), never in plain-text config files.

## License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [LICENSE](LICENSE) for details.
