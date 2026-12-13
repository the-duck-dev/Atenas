# Security Policy

## Local Code Execution Model

Atenas is a **local-first personal study studio**. By design, interactive code blocks (`python`, `cpp`, `lean`, `lean4`) execute directly on the host operating system via a local PTY (`portable-pty`) without container or VM sandboxing.

- **Do not run code blocks from untrusted Markdown vaults or third-party notes** without inspecting them first.
- Background/process resource limits are managed via Win32 Job Objects / OS process controls for stability, not as a security sandbox.

## Credential Storage

- AI provider API keys configured in **Settings → AI** are stored in the **OS Credential Manager** (Windows Credential Manager / macOS Keychain / Linux Secret Service) via the `keyring` crate.
- Non-secret preferences are stored locally in `<vault>/.system/config.toml`.

## Reporting a Vulnerability

If you discover a security vulnerability in Atenas, please report it responsibly by opening a private security advisory on GitHub at [the-duck-dev/Atenas/security/advisories](https://github.com/the-duck-dev/Atenas/security/advisories) rather than posting exploit details in a public issue.
