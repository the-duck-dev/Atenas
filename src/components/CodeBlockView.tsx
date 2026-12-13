import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { api } from "../api";
import { AtenasIcon } from "./AtenasIcon";
import {
  attachTerminalToHost,
  copyTerminalText,
  getOrCreateTerminalSession,
  notifySession,
} from "../editor/terminalStore";

interface Props {
  tabId: string;
  noteId: string;
  relCodePath: string;
  lang: string;
  mode: string;
  flags: string;
}

const codeHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: "#c084fc" },
  { tag: tags.string, color: "#86efac" },
  { tag: tags.number, color: "#fca5a5" },
  { tag: tags.comment, color: "#64748b", fontStyle: "italic" },
  { tag: tags.function(tags.variableName), color: "#38bdf8" },
  { tag: tags.typeName, color: "#fde047" },
]);

const nestedTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#11141c",
      color: "#e2e8f0",
      fontSize: "13px",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    },
    ".cm-content": {
      caretColor: "#38bdf8",
      padding: "8px 0",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeft: "2px solid #38bdf8",
    },
    ".cm-gutters": {
      backgroundColor: "#0e1017",
      color: "#475569",
      borderRight: "1px solid #1e2330",
    },
  },
  { dark: true }
);

export function mountCodeBlockView(el: HTMLElement, props: Props): () => void {
  return render(() => <CodeBlockView {...props} />, el);
}

export function CodeBlockView(props: Props) {
  let editorHost!: HTMLDivElement;
  let termHost!: HTMLDivElement;
  let nestedView: EditorView | undefined;
  let saveTimer: number | undefined;

  const blockId = props.relCodePath;
  const session = getOrCreateTerminalSession(props.tabId, blockId);

  const [mode, setMode] = createSignal(props.mode || "terminal");
  const [running, setRunning] = createSignal(session.running);
  const [showTerm, setShowTerm] = createSignal(session.hasOutput || session.running);
  const [exitCode, setExitCode] = createSignal<number | null>(null);
  const [copiedTerm, setCopiedTerm] = createSignal(false);

  const syncListener = () => {
    setRunning(session.running);
    if (session.hasOutput || session.running) setShowTerm(true);
  };
  session.listeners.add(syncListener);

  const langCompartment = new Compartment();

  onMount(async () => {
    const initialCode = await api.readAuxFile(props.noteId, props.relCodePath);

    const state = EditorState.create({
      doc: initialCode,
      extensions: [
        nestedTheme,
        lineNumbers(),
        history(),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        syntaxHighlighting(codeHighlight),
        langCompartment.of([]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const text = update.state.doc.toString();
            window.clearTimeout(saveTimer);
            saveTimer = window.setTimeout(() => {
              void api.writeAuxFile(props.noteId, props.relCodePath, text);
            }, 250);
          }
        }),
      ],
    });

    nestedView = new EditorView({ state, parent: editorHost });

    const desc = LanguageDescription.matchLanguageName(languages, props.lang, true);
    if (desc) {
      const support = await desc.load();
      nestedView?.dispatch({ effects: langCompartment.reconfigure(support) });
    }

    if (showTerm() && termHost) {
      attachTerm();
    }
  });

  const attachTerm = () => {
    if (!termHost) return;
    attachTerminalToHost(
      session,
      termHost,
      (data) => void api.writePtyInput(props.tabId, blockId, data),
      (cols, rows) => void api.resizePty(props.tabId, blockId, cols, rows)
    );
  };

  async function handleRun() {
    if (nestedView) {
      window.clearTimeout(saveTimer);
      await api.writeAuxFile(
        props.noteId,
        props.relCodePath,
        nestedView.state.doc.toString()
      );
    }

    setExitCode(null);
    session.running = true;
    session.hasOutput = true;
    setRunning(true);
    setShowTerm(true);
    notifySession(session);

    requestAnimationFrame(() => attachTerm());

    session.term.writeln(`\x1b[90m▶ Running ${props.relCodePath} (${mode()})...\x1b[0m`);

    try {
      await api.runCodeBlock(
        {
          tabId: props.tabId,
          blockId,
          noteId: props.noteId,
          relCodePath: props.relCodePath,
          lang: props.lang,
          mode: mode(),
          flags: props.flags || undefined,
        },
        (ev) => {
          if (ev.kind === "Data") {
            session.term.write(new Uint8Array(ev.payload));
          } else if (ev.kind === "Exit") {
            session.running = false;
            setRunning(false);
            setExitCode(ev.payload);
            session.term.writeln(`\r\n\x1b[90m[exited with code ${ev.payload}]\x1b[0m`);
            notifySession(session);
          } else if (ev.kind === "Error") {
            session.running = false;
            setRunning(false);
            session.term.writeln(`\r\n\x1b[31mError: ${ev.payload}\x1b[0m`);
            notifySession(session);
          }
        }
      );
    } catch (err) {
      session.running = false;
      setRunning(false);
      session.term.writeln(`\r\n\x1b[31m${String(err)}\x1b[0m`);
      notifySession(session);
    }
  }

  async function handleStop() {
    await api.stopCodeBlock(props.tabId, blockId);
    session.running = false;
    setRunning(false);
    session.term.writeln("\r\n\x1b[33m[terminated]\x1b[0m");
    notifySession(session);
  }

  onCleanup(() => {
    session.listeners.delete(syncListener);
    window.clearTimeout(saveTimer);
    nestedView?.destroy();
  });

  return (
    <div class="code-widget-card">
      <div class="code-widget-toolbar">
        <div class="code-widget-meta">
          <span class="code-lang-badge">{props.lang.toUpperCase()}</span>
          <span class="code-file-label">{props.relCodePath}</span>
          <Show when={props.flags}>
            <span class="code-flags-label">{props.flags}</span>
          </Show>
        </div>
        <div class="code-widget-actions">
          <button
            class="code-btn"
            title="Toggle terminal / native GUI mode"
            onClick={() => setMode((m) => (m === "terminal" ? "gui" : "terminal"))}
          >
            mode: {mode()}
          </button>
          <Show when={showTerm()}>
            <button
              class="code-btn"
              onClick={() => {
                session.term.clear();
              }}
            >
              Clear
            </button>
          </Show>
          <Show
            when={running()}
            fallback={
              <button class="code-btn code-btn-run" onClick={() => void handleRun()}>
                ▶ Run
              </button>
            }
          >
            <button class="code-btn code-btn-stop" onClick={() => void handleStop()}>
              ■ Stop
            </button>
          </Show>
        </div>
      </div>

      <div class="code-editor-host" ref={editorHost} />

      <Show when={showTerm()}>
        <div class="code-term-header">
          <span>Terminal Output</span>
          <div class="code-widget-actions">
            <button
              type="button"
              class="code-btn"
              title="Copy selected text or full terminal output (Ctrl+C)"
              onClick={() => {
                if (copyTerminalText(session)) {
                  setCopiedTerm(true);
                  window.setTimeout(() => setCopiedTerm(false), 1500);
                }
              }}
            >
              {copiedTerm() ? <><AtenasIcon name="check" size={13} /> Copied</> : <><AtenasIcon name="copy" size={13} /> Copy</>}
            </button>
            <Show when={exitCode() !== null}>
              <span class="code-exit-badge">exit {exitCode()}</span>
            </Show>
          </div>
        </div>
        <div
          class="code-term-host"
          ref={termHost}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (copyTerminalText(session)) {
              setCopiedTerm(true);
              window.setTimeout(() => setCopiedTerm(false), 1500);
            }
          }}
        />
      </Show>
    </div>
  );
}
