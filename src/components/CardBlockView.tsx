import { createSignal, For, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { api } from "../api";
import type { CardItem, NoteSummary } from "../types";
import { renderMathText } from "../utils/mathText";
import { AtenasIcon } from "./AtenasIcon";

interface Props {
  noteId: string;
  filePath: string;
  groupId: string;
}

export function mountCardBlockView(el: HTMLElement, props: Props): () => void {
  return render(() => <CardBlockView {...props} />, el);
}

export function CardBlockView(props: Props) {
  const [cards, setCards] = createSignal<CardItem[]>([]);
  const [stale, setStale] = createSignal(false);
  const [syncing, setSyncing] = createSignal(false);
  const [errMsg, setErrMsg] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [frontInput, setFrontInput] = createSignal("");
  const [backInput, setBackInput] = createSignal("");
  const [isAiInput, setIsAiInput] = createSignal(false);

  // Inline editing & move state for an existing card
  const [editingCardId, setEditingCardId] = createSignal<string | null>(null);
  const [editFront, setEditFront] = createSignal("");
  const [editBack, setEditBack] = createSignal("");
  const [editIsAi, setEditIsAi] = createSignal(false);
  const [otherNotes, setOtherNotes] = createSignal<NoteSummary[]>([]);
  const [moveTargetId, setMoveTargetId] = createSignal("");

  async function loadState() {
    try {
      const state = await api.getCardGroupState(
        props.noteId,
        props.filePath,
        props.groupId
      );
      setCards(state.cards.filter((c) => !c.suspended));
      setStale(state.stale);
    } catch (e) {
      setErrMsg(String(e));
    }
  }

  onMount(() => {
    void loadState();
  });

  async function handleSyncLlm() {
    setSyncing(true);
    setErrMsg("");
    try {
      const state = await api.syncCardGroupLlm(
        props.noteId,
        props.filePath,
        props.groupId
      );
      setCards(state.cards.filter((c) => !c.suspended));
      setStale(state.stale);
    } catch (e) {
      setErrMsg(String(e));
    } finally {
      setSyncing(false);
    }
  }

  async function handleAddManual(e: Event) {
    e.preventDefault();
    if (!frontInput().trim()) return;
    if (!isAiInput() && !backInput().trim()) return;
    try {
      const state = await api.addManualCard(
        props.noteId,
        props.groupId,
        frontInput().trim(),
        isAiInput() ? "" : backInput().trim(),
        isAiInput()
      );
      setCards(state.cards.filter((c) => !c.suspended));
      setFrontInput("");
      setBackInput("");
      setIsAiInput(false);
      setAdding(false);
    } catch (err) {
      setErrMsg(String(err));
    }
  }

  function startEditCard(card: CardItem) {
    setAdding(false);
    setEditingCardId(card.card_id);
    setEditFront(card.front_md);
    setEditBack(card.back_md);
    setEditIsAi(Boolean(card.is_ai));
    setMoveTargetId("");
    setErrMsg("");
    void api.listNotes(null).then((list) => {
      setOtherNotes(
        list
          .filter((n) => n.note_id !== props.noteId)
          .sort((a, b) => a.title.localeCompare(b.title))
      );
    });
  }

  async function handleMoveCard(cardId: string) {
    const destId = moveTargetId();
    if (!destId) return;
    const dest = otherNotes().find((n) => n.note_id === destId);
    if (!dest) return;
    try {
      const state = await api.moveCard(
        props.noteId,
        props.groupId,
        cardId,
        dest.note_id,
        dest.file_path
      );
      setCards(state.cards.filter((c) => !c.suspended));
      setEditingCardId(null);
      setMoveTargetId("");
    } catch (err) {
      setErrMsg(String(err));
    }
  }

  async function handleSaveEdit(e: Event) {
    e.preventDefault();
    const id = editingCardId();
    if (!id || !editFront().trim()) return;
    if (!editIsAi() && !editBack().trim()) return;
    try {
      const state = await api.updateCard(
        props.noteId,
        props.groupId,
        id,
        editFront().trim(),
        editIsAi() ? "" : editBack().trim(),
        editIsAi()
      );
      setCards(state.cards.filter((c) => !c.suspended));
      setEditingCardId(null);
    } catch (err) {
      setErrMsg(String(err));
    }
  }

  async function handleDeleteCard(cardId: string) {
    try {
      const state = await api.deleteCard(props.noteId, props.groupId, cardId);
      setCards(state.cards.filter((c) => !c.suspended));
      if (editingCardId() === cardId) setEditingCardId(null);
    } catch (err) {
      setErrMsg(String(err));
    }
  }

  return (
    <div class="card-widget-box">
      <div class="code-widget-toolbar">
        <div class="code-widget-meta">
          <span class="code-lang-badge">FLASHCARDS</span>
          <span class="code-file-label">
            {props.groupId} ({cards().length})
          </span>
          <Show when={stale()}>
            <span class="stale-badge" title="Note text changed since last LLM sync">
              Stale
            </span>
          </Show>
        </div>
        <div class="code-widget-actions">
          <button
            type="button"
            class="code-btn"
            onClick={() => {
              setEditingCardId(null);
              setAdding((v) => !v);
            }}
          >
            + Card
          </button>
          <button
            type="button"
            class="code-btn code-btn-run"
            disabled={syncing()}
            onClick={() => void handleSyncLlm()}
          >
            {syncing() ? "Syncing..." : "Sync via LLM"}
          </button>
        </div>
      </div>

      <Show when={errMsg()}>
        <div class="card-widget-error">{errMsg()}</div>
      </Show>

      <Show when={adding()}>
        <form class="manual-card-form" onSubmit={(e) => void handleAddManual(e)}>
          <label class="ai-card-toggle-lbl" title="No static back; prompt evaluated live by AI during review">
            <input
              type="checkbox"
              checked={isAiInput()}
              onChange={(e) => setIsAiInput(e.currentTarget.checked)}
            />
            <span><AtenasIcon name="robot" size={13} /> AI Prompt</span>
          </label>
          <input
            class="modal-input"
            type="text"
            autofocus
            placeholder={
              isAiInput()
                ? "AI Prompt (sent to chosen model during review)"
                : "Front (supports $LaTeX$)"
            }
            value={frontInput()}
            onInput={(e) => setFrontInput(e.currentTarget.value)}
          />
          <Show when={!isAiInput()}>
            <input
              class="modal-input"
              type="text"
              placeholder="Back (supports $LaTeX$)"
              value={backInput()}
              onInput={(e) => setBackInput(e.currentTarget.value)}
            />
          </Show>
          <button type="submit" class="code-btn code-btn-run">
            Add
          </button>
          <button
            type="button"
            class="code-btn"
            onClick={() => setAdding(false)}
          >
            Cancel
          </button>
        </form>
      </Show>

      <div class="card-preview-list">
        <Show
          when={cards().length > 0}
          fallback={
            <div
              class="card-empty card-empty-clickable"
              onClick={() => setAdding(true)}
              title="Click to create a flashcard"
            >
              No flashcards yet. Click here or <strong>+ Card</strong> to create one, or{" "}
              <strong>Sync via LLM</strong>.
            </div>
          }
        >
          <For each={cards()}>
            {(card) => (
              <Show
                when={editingCardId() === card.card_id}
                fallback={
                  <div
                    class="card-preview-item card-preview-editable"
                    title="Click to edit flashcard"
                    onClick={() => startEditCard(card)}
                  >
                    <div class="card-front">
                      <Show when={card.is_ai}>
                        <span class="status-pill" style={{ "margin-right": "6px" }}>
                          <AtenasIcon name="robot" size={12} /> AI
                        </span>
                      </Show>
                      <span innerHTML={renderMathText(card.front_md)} />
                    </div>
                    <Show
                      when={!card.is_ai}
                      fallback={
                        <div class="card-back" style={{ opacity: 0.65, "font-style": "italic" }}>
                          Evaluated live by AI during review
                        </div>
                      }
                    >
                      <div class="card-back" innerHTML={renderMathText(card.back_md)} />
                    </Show>
                    <span class="card-edit-hint"><AtenasIcon name="edit" size={12} /> Edit</span>
                  </div>
                }
              >
                <form
                  class="card-inline-edit-form"
                  onSubmit={(e) => void handleSaveEdit(e)}
                >
                  <div class="card-inline-edit-fields">
                    <label class="ai-card-toggle-lbl">
                      <input
                        type="checkbox"
                        checked={editIsAi()}
                        onChange={(e) => setEditIsAi(e.currentTarget.checked)}
                      />
                      <span><AtenasIcon name="robot" size={13} /> AI Prompt Card (no static back)</span>
                    </label>
                    <label>
                      <span>{editIsAi() ? "AI Prompt" : "Front"}</span>
                      <textarea
                        class="modal-input card-edit-textarea"
                        rows={2}
                        autofocus
                        value={editFront()}
                        onInput={(e) => setEditFront(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setEditingCardId(null);
                        }}
                      />
                    </label>
                    <Show when={!editIsAi()}>
                      <label>
                        <span>Back</span>
                        <textarea
                          class="modal-input card-edit-textarea"
                          rows={2}
                          value={editBack()}
                          onInput={(e) => setEditBack(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setEditingCardId(null);
                          }}
                        />
                      </label>
                    </Show>
                  </div>
                  <div class="card-inline-edit-actions">
                    <button
                      type="button"
                      class="code-btn card-btn-danger"
                      onClick={() => void handleDeleteCard(card.card_id)}
                    >
                      Delete
                    </button>
                    <select
                      class="gallery-ctrl-select"
                      value={moveTargetId()}
                      onChange={(e) => setMoveTargetId(e.currentTarget.value)}
                      title="Move this flashcard to another note"
                    >
                      <option value="">Move to note...</option>
                      <For each={otherNotes()}>
                        {(n) => (
                          <option value={n.note_id}>
                            {n.icon ? `${n.icon} ` : ""}
                            {n.title}
                          </option>
                        )}
                      </For>
                    </select>
                    <Show when={moveTargetId()}>
                      <button
                        type="button"
                        class="code-btn"
                        onClick={() => void handleMoveCard(card.card_id)}
                      >
                        Move ↗
                      </button>
                    </Show>
                    <div style={{ flex: 1 }} />
                    <button
                      type="button"
                      class="code-btn"
                      onClick={() => setEditingCardId(null)}
                    >
                      Cancel
                    </button>
                    <button type="submit" class="code-btn code-btn-run">
                      Save
                    </button>
                  </div>
                </form>
              </Show>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
