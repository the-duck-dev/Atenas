import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import type { IDisposable } from "@xterm/xterm";

export interface TerminalSession {
  key: string;
  tabId: string;
  blockId: string;
  term: Terminal;
  fit: FitAddon;
  container: HTMLDivElement;
  opened: boolean;
  running: boolean;
  hasOutput: boolean;
  onDataDisp?: IDisposable;
  onResizeDisp?: IDisposable;
  listeners: Set<() => void>;
}

const sessions = new Map<string, TerminalSession>();

export function makeTerminalKey(tabId: string, blockId: string): string {
  return `${tabId}::${blockId}`;
}

export function getOrCreateTerminalSession(
  tabId: string,
  blockId: string
): TerminalSession {
  const key = makeTerminalKey(tabId, blockId);
  const existing = sessions.get(key);
  if (existing) return existing;

  const term = new Terminal({
    cursorBlink: true,
    fontSize: 12.5,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    scrollback: 2000,
    theme: {
      background: "#0b0d12",
      foreground: "#e2e8f0",
      cursor: "#38bdf8",
      selectionBackground: "rgba(56, 189, 248, 0.25)",
    },
    rows: 12,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);

  // Enable Ctrl+C (when text is selected) and Ctrl+Shift+C to copy from xterm.js
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type === "keydown" && (ev.ctrlKey || ev.metaKey)) {
      const k = ev.key.toLowerCase();
      if (k === "c" && (term.hasSelection() || ev.shiftKey)) {
        const text = term.hasSelection() ? term.getSelection() : readAllBufferText(term);
        if (text) {
          void navigator.clipboard.writeText(text);
        }
        return false;
      }
    }
    return true;
  });

  const container = document.createElement("div");
  container.className = "xterm-container";

  const session: TerminalSession = {
    key,
    tabId,
    blockId,
    term,
    fit,
    container,
    opened: false,
    running: false,
    hasOutput: false,
    listeners: new Set(),
  };
  sessions.set(key, session);
  return session;
}

export function readAllBufferText(term: Terminal): string {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    if (line) lines.push(line.translateToString(true));
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  return lines.join("\n");
}

export function copyTerminalText(session: TerminalSession): boolean {
  const text = session.term.hasSelection()
    ? session.term.getSelection()
    : readAllBufferText(session.term);
  if (!text) return false;
  void navigator.clipboard.writeText(text);
  return true;
}

export function notifySession(session: TerminalSession) {
  for (const cb of session.listeners) cb();
}

export function attachTerminalToHost(
  session: TerminalSession,
  hostEl: HTMLElement,
  onInput: (data: string) => void,
  onResize: (cols: number, rows: number) => void
) {
  if (session.container.parentElement !== hostEl) {
    hostEl.innerHTML = "";
    hostEl.appendChild(session.container);
  }
  if (!session.opened) {
    session.term.open(session.container);
    session.opened = true;
  }

  session.onDataDisp?.dispose();
  session.onDataDisp = session.term.onData(onInput);

  session.onResizeDisp?.dispose();
  session.onResizeDisp = session.term.onResize(({ cols, rows }) =>
    onResize(cols, rows)
  );

  requestAnimationFrame(() => {
    try {
      session.fit.fit();
    } catch {
      // Ignore if container is currently hidden
    }
  });
}

export function disposeTabTerminals(tabId: string) {
  for (const [key, session] of sessions.entries()) {
    if (session.tabId === tabId) {
      session.onDataDisp?.dispose();
      session.onResizeDisp?.dispose();
      session.term.dispose();
      sessions.delete(key);
    }
  }
}
