import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api";
import type { BrowseCard, DueCard, NoteSummary, SrsStats, TagCount } from "../types";
import { renderMathText } from "../utils/mathText";
import { AtenasIcon } from "./AtenasIcon";

type ReviewTab = "decks" | "study" | "browse" | "stats";

interface Props {
  tags: TagCount[];
  onOpenNote: (filePath: string) => void;
  onClose: () => void;
}

function formatInterval(secs: number): string {
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}m`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h`;
  const days = Math.round(secs / 86400);
  if (days < 30) return `${days}d`;
  if (days < 365) return `${(days / 30).toFixed(1)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

function stateLabel(state: number, suspended: boolean): string {
  if (suspended) return "Suspended";
  if (state === 0) return "New";
  if (state === 1) return "Learning";
  if (state === 2) return "Review";
  return "Relearning";
}

function formatDueRelative(dueSecs: number, nowSecs: number): string {
  const diff = dueSecs - nowSecs;
  if (diff <= 0) return "Due now";
  return `in ${formatInterval(diff)}`;
}

export function ReviewView(props: Props) {
  const [activeTab, setActiveTab] = createSignal<ReviewTab>("decks");
  const [selectedTag, setSelectedTag] = createSignal<string>("");
  const [customTags, setCustomTags] = createSignal<string[]>([]);
  const [studyScopeLabel, setStudyScopeLabel] = createSignal<string>("");
  const [quickTagOpen, setQuickTagOpen] = createSignal(false);
  const [quickTagInput, setQuickTagInput] = createSignal("");

  // Study queue state
  const [queue, setQueue] = createSignal<DueCard[]>([]);
  const [revealed, setRevealed] = createSignal(false);
  const [reviewedCount, setReviewedCount] = createSignal(0);
  let cardShownAt = Date.now();

  // Deck & Card Browser state
  const [allCards, setAllCards] = createSignal<BrowseCard[]>([]);
  const [allNotes, setAllNotes] = createSignal<NoteSummary[]>([]);
  const [tagStatsMap, setTagStatsMap] = createSignal<Record<string, SrsStats>>({});
  const [stats, setStats] = createSignal<SrsStats | null>(null);

  const [searchQuery, setSearchQuery] = createSignal("");
  const [stateFilter, setStateFilter] = createSignal<
    "all" | "due" | "new" | "review" | "suspended"
  >("all");
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [editFront, setEditFront] = createSignal("");
  const [editBack, setEditBack] = createSignal("");
  const [moveTargetId, setMoveTargetId] = createSignal("");
  const [editingStudyCard, setEditingStudyCard] = createSignal(false);
  const [editIsAi, setEditIsAi] = createSignal(false);
  const [aiProvider, setAiProvider] = createSignal("openai");
  const [aiModel, setAiModel] = createSignal("gpt-4o-mini");
  const [aiResponse, setAiResponse] = createSignal("");
  const [aiBusy, setAiBusy] = createSignal(false);
  const [aiError, setAiError] = createSignal("");
  const [statusMsg, setStatusMsg] = createSignal("");

  const current = () => queue()[0] ?? null;

  async function refreshAll(tag = selectedTag()) {
    const tagArg = tag || null;
    const [due, cards, curStats, notes] = await Promise.all([
      api.getDueCards(tagArg),
      api.listAllCards(tagArg),
      api.getSrsStats(tagArg),
      api.listNotes(null),
    ]);
    setQueue(due);
    setAllCards(cards);
    setStats(curStats);
    setAllNotes(notes.sort((a, b) => a.title.localeCompare(b.title)));
    setRevealed(false);
    cardShownAt = Date.now();
  }

  async function refreshDeckSummaries() {
    const entries = await Promise.all(
      props.tags.map(async (t) => [t.tag_path, await api.getSrsStats(t.tag_path)] as const)
    );
    const map: Record<string, SrsStats> = {};
    for (const [k, v] of entries) {
      if (v.total_cards > 0) map[k] = v;
    }
    setTagStatsMap(map);
  }

  async function handleRate(rating: 1 | 2 | 3 | 4) {
    const item = current();
    if (!item) return;
    const durationMs = Date.now() - cardShownAt;
    await api.submitCardReview(item.card.card_id, rating, durationMs);
    setReviewedCount((c) => c + 1);
    setQueue((prev) => prev.slice(1));
    setRevealed(false);
    setQuickTagOpen(false);
    setAiResponse("");
    setAiError("");
    cardShownAt = Date.now();
    // Refresh stats in background
    void api.getSrsStats(selectedTag() || null).then(setStats);
  }

  async function handleExecuteAiCard(promptText: string) {
    setAiBusy(true);
    setAiError("");
    try {
      const resp = await api.runAiPrompt({
        provider: aiProvider(),
        model: aiModel(),
        prompt: promptText,
      });
      setAiResponse(resp);
      setRevealed(true);
    } catch (err) {
      setAiError(String(err));
    } finally {
      setAiBusy(false);
    }
  }

  function handleSkip() {
    const q = queue();
    if (q.length === 0) return;
    if (q.length === 1) {
      setQueue([]);
    } else {
      setQueue([...q.slice(1), q[0]]);
    }
    setRevealed(false);
    setEditingStudyCard(false);
    setQuickTagOpen(false);
    setAiResponse("");
    setAiError("");
    cardShownAt = Date.now();
    setStatusMsg("Card skipped");
  }

  async function startStudyCustomTags() {
    const picked = customTags();
    if (picked.length === 0) return;
    const lists = await Promise.all(picked.map((t) => api.getDueCards(t)));
    const seen = new Set<string>();
    const merged: DueCard[] = [];
    for (const list of lists) {
      for (const item of list) {
        if (!seen.has(item.card.card_id)) {
          seen.add(item.card.card_id);
          merged.push(item);
        }
      }
    }
    setQueue(merged);
    setRevealed(false);
    setStudyScopeLabel(picked.map((t) => `#${t}`).join(" + "));
    setActiveTab("study");
    cardShownAt = Date.now();
  }

  async function startStudySourceNote(filePath: string, noteTitle: string) {
    const due = await api.getDueCards(null);
    const filtered = due.filter((d) => d.file_path === filePath);
    setQueue(filtered);
    setRevealed(false);
    setStudyScopeLabel(`Source: ${noteTitle}`);
    setActiveTab("study");
    cardShownAt = Date.now();
  }

  const noteByPath = createMemo(() => {
    const map = new Map<string, NoteSummary>();
    for (const n of allNotes()) map.set(n.file_path, n);
    return map;
  });

  async function handleAddTagToSourceNote(filePath: string, rawTag: string) {
    const clean = rawTag.trim().replace(/^#/, "").toLowerCase();
    if (!clean) {
      setQuickTagOpen(false);
      return;
    }
    const existing = noteByPath().get(filePath)?.tags ?? [];
    const nextTags = Array.from(new Set([...existing, clean]));
    const updated = await api.updateNoteTags(filePath, nextTags);
    setAllNotes((prev) =>
      prev.map((n) => (n.file_path === filePath ? { ...n, tags: updated.tags } : n))
    );
    setQuickTagInput("");
    setQuickTagOpen(false);
    setStatusMsg(`Added #${clean}`);
    void refreshDeckSummaries();
  }

  function startStudyDeck(tag: string) {
    setSelectedTag(tag);
    setActiveTab("study");
    void refreshAll(tag);
  }

  function openBrowseDeck(tag: string) {
    setSelectedTag(tag);
    setActiveTab("browse");
    void refreshAll(tag);
  }

  function openStatsDeck(tag: string) {
    setSelectedTag(tag);
    setActiveTab("stats");
    void refreshAll(tag);
  }

  function beginEditCard(item: BrowseCard) {
    setEditingId(item.card.card_id);
    setEditFront(item.card.front_md);
    setEditBack(item.card.back_md);
    setMoveTargetId("");
    setStatusMsg("");
  }

  async function saveEditCard(item: BrowseCard, e: Event) {
    e.preventDefault();
    const noteId = item.card.note_id;
    if (!noteId || !item.group_id) return;
    if (!editFront().trim() || !editBack().trim()) return;
    await api.updateCard(
      noteId,
      item.group_id,
      item.card.card_id,
      editFront().trim(),
      editBack().trim()
    );
    setEditingId(null);
    setStatusMsg("Card updated");
    await refreshAll();
    void refreshDeckSummaries();
  }

  async function toggleSuspend(item: BrowseCard) {
    const noteId = item.card.note_id;
    if (!noteId) return;
    await api.setCardSuspended(noteId, item.card.card_id, !item.card.suspended);
    setStatusMsg(item.card.suspended ? "Card unsuspended" : "Card suspended");
    await refreshAll();
    void refreshDeckSummaries();
  }

  async function moveCardToNote(item: BrowseCard) {
    const destId = moveTargetId();
    const fromNoteId = item.card.note_id;
    if (!destId || !fromNoteId || !item.group_id) return;
    const dest = allNotes().find((n) => n.note_id === destId);
    if (!dest) return;
    await api.moveCard(
      fromNoteId,
      item.group_id,
      item.card.card_id,
      dest.note_id,
      dest.file_path
    );
    setEditingId(null);
    setMoveTargetId("");
    setStatusMsg(`Moved card to "${dest.title}"`);
    await refreshAll();
    void refreshDeckSummaries();
  }

  async function deleteCardItem(item: BrowseCard) {
    const noteId = item.card.note_id;
    if (!noteId || !item.group_id) return;
    await api.deleteCard(noteId, item.group_id, item.card.card_id);
    if (editingId() === item.card.card_id) setEditingId(null);
    setStatusMsg("Card suspended/deleted");
    await refreshAll();
    void refreshDeckSummaries();
  }

  const filteredCards = createMemo(() => {
    const nowSecs = Math.floor(Date.now() / 1000);
    const q = searchQuery().trim().toLowerCase();
    const sf = stateFilter();
    return allCards().filter((item) => {
      const c = item.card;
      if (sf === "suspended" && !c.suspended) return false;
      if (sf === "due" && (c.suspended || c.due_timestamp > nowSecs)) return false;
      if (sf === "new" && (c.suspended || c.state !== 0)) return false;
      if (sf === "review" && (c.suspended || c.state !== 2)) return false;
      if (!q) return true;
      return (
        c.front_md.toLowerCase().includes(q) ||
        c.back_md.toLowerCase().includes(q) ||
        item.note_title.toLowerCase().includes(q)
      );
    });
  });

  const noteDecks = createMemo(() => {
    const nowSecs = Math.floor(Date.now() / 1000);
    const map = new Map<
      string,
      { note_title: string; file_path: string; total: number; due: number; suspended: number }
    >();
    for (const item of allCards()) {
      const key = item.file_path;
      const cur = map.get(key) ?? {
        note_title: item.note_title,
        file_path: item.file_path,
        total: 0,
        due: 0,
        suspended: 0,
      };
      cur.total += 1;
      if (item.card.suspended) cur.suspended += 1;
      else if (item.card.due_timestamp <= nowSecs) cur.due += 1;
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => b.due - a.due || b.total - a.total);
  });

  onMount(() => {
    void refreshAll("");
    void refreshDeckSummaries();
    void api.getSettings().then((s) => {
      if (s.ai.provider) setAiProvider(s.ai.provider);
      if (s.ai.model) setAiModel(s.ai.model);
    });
    const onKey = (e: KeyboardEvent) => {
      if (activeTab() !== "study" || !current() || editingStudyCard()) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space" && !revealed()) {
        e.preventDefault();
        setRevealed(true);
      } else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleSkip();
      } else if (revealed() && ["1", "2", "3", "4"].includes(e.key)) {
        void handleRate(Number(e.key) as 1 | 2 | 3 | 4);
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  return (
    <div class="review-pane review-hub">
      {/* Top Hub Navigation Bar */}
      <div class="review-header">
        <div class="review-title-group">
          <h3><AtenasIcon name="review" size={17} /> Review &amp; Decks</h3>
          <div class="segmented-control">
            <button
              class={activeTab() === "decks" ? "active" : ""}
              onClick={() => {
                setActiveTab("decks");
                void refreshAll(selectedTag());
                void refreshDeckSummaries();
              }}
            >
              <AtenasIcon name="book" size={13} /> Decks
            </button>
            <button
              class={activeTab() === "study" ? "active" : ""}
              onClick={() => setActiveTab("study")}
            >
              ▶ Study ({queue().length})
            </button>
            <button
              class={activeTab() === "browse" ? "active" : ""}
              onClick={() => setActiveTab("browse")}
            >
              <AtenasIcon name="cards" size={13} /> Cards ({allCards().length})
            </button>
            <button
              class={activeTab() === "stats" ? "active" : ""}
              onClick={() => {
                setActiveTab("stats");
                void api.getSrsStats(selectedTag() || null).then(setStats);
              }}
            >
              <AtenasIcon name="stats" size={13} /> Statistics
            </button>
          </div>
        </div>

        <div class="review-controls">
          <Show when={statusMsg()}>
            <span class="status-pill">{statusMsg()}</span>
          </Show>
          <select
            class="modal-input"
            value={selectedTag()}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setSelectedTag(v);
              void refreshAll(v);
            }}
          >
            <option value="">All Decks</option>
            <For each={props.tags}>
              {(t) => (
                <option value={t.tag_path}>
                  #{t.tag_path} ({t.count})
                </option>
              )}
            </For>
          </select>
          <button class="btn" onClick={props.onClose}>
            Back to Editor
          </button>
        </div>
      </div>

      {/* === 1. DECKS MENU TAB === */}
      <Show when={activeTab() === "decks"}>
        <div class="review-hub-body">
          <Show when={stats()}>
            {(s) => (
              <div class="review-kpi-strip">
                <div class="kpi-card accent">
                  <div class="kpi-val">{s().due_now}</div>
                  <div class="kpi-lbl">Due Now</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-val">{s().total_cards}</div>
                  <div class="kpi-lbl">Total Cards</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-val">{s().reviews_today}</div>
                  <div class="kpi-lbl">Reviewed Today</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-val">{s().streak_days}d</div>
                  <div class="kpi-lbl">Study Streak</div>
                </div>
                <div class="kpi-card">
                  <div class="kpi-val">
                    {s().total_reviews > 0 ? `${s().retention_rate.toFixed(0)}%` : "—"}
                  </div>
                  <div class="kpi-lbl">Retention</div>
                </div>
              </div>
            )}
          </Show>

          <section class="deck-section">
            <div class="deck-section-head">
              <h4>Virtual Tag Decks</h4>
              <button
                class="btn btn-primary"
                onClick={() => startStudyDeck(selectedTag())}
              >
                ▶ Study Due ({stats()?.due_now ?? 0})
              </button>
            </div>

            <div class="deck-list-table">
              <div class="deck-row deck-row-head">
                <span>Deck</span>
                <span>Due</span>
                <span>New</span>
                <span>Review</span>
                <span>Total</span>
                <span>Actions</span>
              </div>

              <Show when={stats()}>
                {(s) => (
                  <div class="deck-row deck-row-master">
                    <span class="deck-name">🦉 All Cards</span>
                    <span class="deck-num due">{s().due_now}</span>
                    <span class="deck-num new">{s().new_count}</span>
                    <span class="deck-num rev">{s().review_count}</span>
                    <span class="deck-num">{s().total_cards}</span>
                    <div class="deck-row-actions">
                      <button
                        class="code-btn code-btn-run"
                        onClick={() => startStudyDeck("")}
                      >
                        ▶ Study
                      </button>
                      <button class="code-btn" onClick={() => openBrowseDeck("")}>
                        Cards
                      </button>
                      <button class="code-btn" onClick={() => openStatsDeck("")}>
                        Stats
                      </button>
                    </div>
                  </div>
                )}
              </Show>

              <For each={Object.entries(tagStatsMap())}>
                {([tagPath, st]) => (
                  <div class="deck-row">
                    <span class="deck-name">#{tagPath}</span>
                    <span class="deck-num due">{st.due_now}</span>
                    <span class="deck-num new">{st.new_count}</span>
                    <span class="deck-num rev">{st.review_count}</span>
                    <span class="deck-num">{st.total_cards}</span>
                    <div class="deck-row-actions">
                      <button
                        class="code-btn code-btn-run"
                        onClick={() => startStudyDeck(tagPath)}
                      >
                        ▶ Study
                      </button>
                      <button class="code-btn" onClick={() => openBrowseDeck(tagPath)}>
                        Cards
                      </button>
                      <button class="code-btn" onClick={() => openStatsDeck(tagPath)}>
                        Stats
                      </button>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </section>

          <Show when={props.tags.length > 0}>
            <section class="deck-section">
              <div class="deck-section-head">
                <h4>Custom Tag Set Review</h4>
                <button
                  class="btn btn-primary"
                  disabled={customTags().length === 0}
                  onClick={() => void startStudyCustomTags()}
                >
                  ▶ Study Selected Tags ({customTags().length})
                </button>
              </div>
              <div class="custom-tag-chips">
                <For each={props.tags}>
                  {(t) => {
                    const active = () => customTags().includes(t.tag_path);
                    return (
                      <button
                        type="button"
                        class={`custom-tag-chip ${active() ? "selected" : ""}`}
                        onClick={() =>
                          setCustomTags((prev) =>
                            prev.includes(t.tag_path)
                              ? prev.filter((x) => x !== t.tag_path)
                              : [...prev, t.tag_path]
                          )
                        }
                      >
                        <AtenasIcon name={active() ? "checkbox-on" : "checkbox-off"} size={13} /> #{t.tag_path}
                      </button>
                    );
                  }}
                </For>
              </div>
            </section>
          </Show>

          <Show when={noteDecks().length > 0}>
            <section class="deck-section">
              <div class="deck-section-head">
                <h4>Cards by Source Note</h4>
              </div>
              <div class="deck-notes-grid">
                <For each={noteDecks()}>
                  {(nd) => (
                    <div class="deck-note-card">
                      <div class="deck-note-top">
                        <span class="deck-note-title"><AtenasIcon name="note" size={14} /> {nd.note_title}</span>
                        <span class="deck-num due">{nd.due} due</span>
                      </div>
                      <div class="deck-note-meta">
                        {nd.total} cards
                        {nd.suspended > 0 ? ` · ${nd.suspended} suspended` : ""}
                      </div>
                      <div class="deck-note-actions">
                        <button
                          class="code-btn code-btn-run"
                          disabled={nd.due === 0}
                          onClick={() =>
                            void startStudySourceNote(nd.file_path, nd.note_title)
                          }
                        >
                          ▶ Study
                        </button>
                        <button
                          class="code-btn"
                          onClick={() => {
                            setSearchQuery(nd.note_title);
                            setActiveTab("browse");
                          }}
                        >
                          Edit Cards
                        </button>
                        <button
                          class="code-btn"
                          onClick={() => {
                            props.onOpenNote(nd.file_path);
                            props.onClose();
                          }}
                        >
                          Open Note ↗
                        </button>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </section>
          </Show>
        </div>
      </Show>

      {/* === 2. STUDY SESSION TAB === */}
      <Show when={activeTab() === "study"}>
        <Show
          when={current()}
          fallback={
            <div class="review-done">
              <h4>All caught up!</h4>
              <p>
                No due flashcards right now
                {studyScopeLabel()
                  ? ` in ${studyScopeLabel()}`
                  : selectedTag()
                    ? ` in #${selectedTag()}`
                    : ""}
                . Session reviewed: <strong>{reviewedCount()}</strong>.
              </p>
              <div style={{ display: "flex", gap: "8px", "justify-content": "center" }}>
                <button class="btn" onClick={() => setActiveTab("decks")}>
                  Back to Decks
                </button>
                <button class="btn btn-primary" onClick={() => setActiveTab("stats")}>
                  View Statistics
                </button>
              </div>
            </div>
          }
        >
          {(item) => (
            <div class="review-card-stage">
              <div class="review-card-source">
                <button
                  class="crumb-link"
                  onClick={() => {
                    props.onOpenNote(item().file_path);
                    props.onClose();
                  }}
                >
                  Source: {item().note_title} ↗
                </button>
                <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                  <span class="status-pill">
                    S={item().card.stability.toFixed(1)}d · D=
                    {item().card.difficulty.toFixed(1)} · Reps={item().card.reps}
                  </span>
                  <button
                    class="code-btn"
                    title="Skip this card for now (S)"
                    onClick={() => handleSkip()}
                  >
                    ⏭ Skip (S)
                  </button>
                  <button
                    class="code-btn"
                    onClick={() => {
                      if (editingStudyCard()) {
                        setEditingStudyCard(false);
                        return;
                      }
                      setEditFront(item().card.front_md);
                      setEditBack(item().card.back_md);
                      setEditIsAi(Boolean(item().card.is_ai));
                      setMoveTargetId("");
                      setEditingStudyCard(true);
                    }}
                  >
                    {editingStudyCard() ? "Close Editor" : "✎ Edit"}
                  </button>
                </div>
              </div>

              <div class="review-card-tags-row">
                <For each={noteByPath().get(item().file_path)?.tags ?? []}>
                  {(t) => <span class="tag-pill">#{t}</span>}
                </For>
                <Show
                  when={quickTagOpen()}
                  fallback={
                    <button
                      type="button"
                      class="meta-action-btn"
                      onClick={() => {
                        setQuickTagInput("");
                        setQuickTagOpen(true);
                      }}
                    >
                      + Tag
                    </button>
                  }
                >
                  <form
                    class="inline-tag-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleAddTagToSourceNote(item().file_path, quickTagInput());
                    }}
                  >
                    <input
                      class="inline-tag-input"
                      type="text"
                      list="review-vault-tags"
                      placeholder="Add tag..."
                      autofocus
                      value={quickTagInput()}
                      onInput={(e) => setQuickTagInput(e.currentTarget.value)}
                      onKeyDown={(e) => e.key === "Escape" && setQuickTagOpen(false)}
                    />
                    <datalist id="review-vault-tags">
                      <For each={props.tags}>
                        {(t) => <option value={t.tag_path} />}
                      </For>
                    </datalist>
                    <button type="submit" class="code-btn code-btn-run">
                      Add
                    </button>
                  </form>
                </Show>
              </div>

              <Show
                when={!editingStudyCard()}
                fallback={
                  <form
                    class="card-inline-edit-form"
                    style={{ width: "100%" }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const match = allCards().find(
                        (c) => c.card.card_id === item().card.card_id
                      );
                      const noteId = item().card.note_id;
                      const gid = match?.group_id;
                      if (!noteId || !gid || !editFront().trim()) return;
                      if (!editIsAi() && !editBack().trim()) return;
                      await api.updateCard(
                        noteId,
                        gid,
                        item().card.card_id,
                        editFront().trim(),
                        editIsAi() ? "" : editBack().trim(),
                        editIsAi()
                      );
                      setQueue((prev) =>
                        prev.map((q, idx) =>
                          idx === 0
                            ? {
                                ...q,
                                card: {
                                  ...q.card,
                                  front_md: editFront().trim(),
                                  back_md: editIsAi() ? "" : editBack().trim(),
                                  is_ai: editIsAi(),
                                },
                              }
                            : q
                        )
                      );
                      setEditingStudyCard(false);
                      setStatusMsg("Card updated");
                      void api.listAllCards(selectedTag() || null).then(setAllCards);
                    }}
                  >
                    <div class="card-inline-edit-fields">
                      <label class="ai-card-toggle-lbl">
                        <input
                          type="checkbox"
                          checked={editIsAi()}
                          onChange={(e) => setEditIsAi(e.currentTarget.checked)}
                        />
                        <span>🤖 AI Prompt Card (no static back; evaluated live by AI)</span>
                      </label>
                      <label>
                        <span>{editIsAi() ? "AI Prompt (supports $LaTeX$)" : "Front (supports $LaTeX$)"}</span>
                        <textarea
                          class="modal-input card-edit-textarea"
                          rows={3}
                          autofocus
                          value={editFront()}
                          onInput={(e) => setEditFront(e.currentTarget.value)}
                        />
                      </label>
                      <Show when={!editIsAi()}>
                        <label>
                          <span>Back (supports $LaTeX$)</span>
                          <textarea
                            class="modal-input card-edit-textarea"
                            rows={3}
                            value={editBack()}
                            onInput={(e) => setEditBack(e.currentTarget.value)}
                          />
                        </label>
                      </Show>
                    </div>
                    <div class="card-inline-edit-actions">
                      <button
                        type="button"
                        class="code-btn card-btn-danger"
                        onClick={async () => {
                          const match = allCards().find(
                            (c) => c.card.card_id === item().card.card_id
                          );
                          if (match) {
                            await deleteCardItem(match);
                            setEditingStudyCard(false);
                          }
                        }}
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        class="code-btn"
                        onClick={async () => {
                          const match = allCards().find(
                            (c) => c.card.card_id === item().card.card_id
                          );
                          if (match) {
                            await toggleSuspend(match);
                            setEditingStudyCard(false);
                          }
                        }}
                      >
                        Suspend
                      </button>
                      <select
                        class="gallery-ctrl-select"
                        value={moveTargetId()}
                        onChange={(e) => setMoveTargetId(e.currentTarget.value)}
                      >
                        <option value="">Move to note...</option>
                        <For
                          each={allNotes().filter(
                            (n) => n.note_id !== item().card.note_id
                          )}
                        >
                          {(n) => <option value={n.note_id}>{n.title}</option>}
                        </For>
                      </select>
                      <Show when={moveTargetId()}>
                        <button
                          type="button"
                          class="code-btn"
                          onClick={async () => {
                            const match = allCards().find(
                              (c) => c.card.card_id === item().card.card_id
                            );
                            if (match) {
                              await moveCardToNote(match);
                              setEditingStudyCard(false);
                            }
                          }}
                        >
                          Move ↗
                        </button>
                      </Show>
                      <div style={{ flex: 1 }} />
                      <button
                        type="button"
                        class="code-btn"
                        onClick={() => setEditingStudyCard(false)}
                      >
                        Cancel
                      </button>
                      <button type="submit" class="code-btn code-btn-run">
                        Save
                      </button>
                    </div>
                  </form>
                }
              >
                <Show when={item().card.is_ai}>
                  <div class="ai-card-badge"><AtenasIcon name="robot" size={14} /> AI Prompt Card (no fixed back)</div>
                </Show>
                <div
                  class="review-card-front"
                  innerHTML={renderMathText(item().card.front_md)}
                />

              <Show
                when={item().card.is_ai}
                fallback={
                  <Show
                    when={revealed()}
                    fallback={
                      <button
                        class="btn btn-primary review-show-btn"
                        onClick={() => setRevealed(true)}
                      >
                        Show Answer (Space)
                      </button>
                    }
                  >
                    <div
                      class="review-card-back"
                      innerHTML={renderMathText(item().card.back_md)}
                    />
                    <div class="review-rating-bar">
                      <button class="rate-btn rate-again" onClick={() => void handleRate(1)}>
                        <span>1 · Again</span>
                        <small>{formatInterval(item().preview_intervals_secs[0])}</small>
                      </button>
                      <button class="rate-btn rate-hard" onClick={() => void handleRate(2)}>
                        <span>2 · Hard</span>
                        <small>{formatInterval(item().preview_intervals_secs[1])}</small>
                      </button>
                      <button class="rate-btn rate-good" onClick={() => void handleRate(3)}>
                        <span>3 · Good</span>
                        <small>{formatInterval(item().preview_intervals_secs[2])}</small>
                      </button>
                      <button class="rate-btn rate-easy" onClick={() => void handleRate(4)}>
                        <span>4 · Easy</span>
                        <small>{formatInterval(item().preview_intervals_secs[3])}</small>
                      </button>
                    </div>
                  </Show>
                }
              >
                <div class="ai-card-exec-bar">
                  <select
                    class="modal-input"
                    value={aiProvider()}
                    onChange={(e) => {
                      const p = e.currentTarget.value;
                      setAiProvider(p);
                      if (p === "openai") setAiModel("gpt-4o-mini");
                      else if (p === "anthropic") setAiModel("claude-3-5-sonnet-latest");
                      else if (p === "gemini") setAiModel("gemini-2.5-flash");
                    }}
                  >
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Gemini</option>
                    <option value="custom">Custom</option>
                  </select>
                  <input
                    class="modal-input"
                    type="text"
                    placeholder="Model ID..."
                    value={aiModel()}
                    onInput={(e) => setAiModel(e.currentTarget.value)}
                  />
                  <button
                    type="button"
                    class="btn btn-primary"
                    disabled={aiBusy()}
                    onClick={() => void handleExecuteAiCard(item().card.front_md)}
                  >
                    {aiBusy() ? "Awaiting AI..." : <><AtenasIcon name="ai" size={14} /> Execute AI Request</>}
                  </button>
                </div>

                <Show when={aiError()}>
                  <div class="card-widget-error">{aiError()}</div>
                </Show>

                <Show when={revealed() && aiResponse()}>
                  <div
                    class="review-card-back"
                    innerHTML={renderMathText(aiResponse())}
                  />
                  <div class="review-rating-bar">
                    <button class="rate-btn rate-again" onClick={() => void handleRate(1)}>
                      <span>1 · Again</span>
                      <small>{formatInterval(item().preview_intervals_secs[0])}</small>
                    </button>
                    <button class="rate-btn rate-hard" onClick={() => void handleRate(2)}>
                      <span>2 · Hard</span>
                      <small>{formatInterval(item().preview_intervals_secs[1])}</small>
                    </button>
                    <button class="rate-btn rate-good" onClick={() => void handleRate(3)}>
                      <span>3 · Good</span>
                      <small>{formatInterval(item().preview_intervals_secs[2])}</small>
                    </button>
                    <button class="rate-btn rate-easy" onClick={() => void handleRate(4)}>
                      <span>4 · Easy</span>
                      <small>{formatInterval(item().preview_intervals_secs[3])}</small>
                    </button>
                  </div>
                </Show>
              </Show>
              </Show>
            </div>
          )}
        </Show>
      </Show>

      {/* === 3. CARD BROWSER & QUICK EDITOR TAB === */}
      <Show when={activeTab() === "browse"}>
        <div class="review-hub-body">
          <div class="browse-toolbar">
            <input
              class="modal-input browse-search"
              type="text"
              placeholder="Search cards by front, back, or note title..."
              value={searchQuery()}
              onInput={(e) => setSearchQuery(e.currentTarget.value)}
            />
            <div class="segmented-control">
              <button
                class={stateFilter() === "all" ? "active" : ""}
                onClick={() => setStateFilter("all")}
              >
                All
              </button>
              <button
                class={stateFilter() === "due" ? "active" : ""}
                onClick={() => setStateFilter("due")}
              >
                Due
              </button>
              <button
                class={stateFilter() === "new" ? "active" : ""}
                onClick={() => setStateFilter("new")}
              >
                New
              </button>
              <button
                class={stateFilter() === "review" ? "active" : ""}
                onClick={() => setStateFilter("review")}
              >
                Review
              </button>
              <button
                class={stateFilter() === "suspended" ? "active" : ""}
                onClick={() => setStateFilter("suspended")}
              >
                Suspended
              </button>
            </div>
          </div>

          <Show
            when={filteredCards().length > 0}
            fallback={
              <div class="card-empty" style={{ padding: "24px", "text-align": "center" }}>
                No flashcards match this filter.
              </div>
            }
          >
            <div class="browse-card-list">
              <For each={filteredCards()}>
                {(item) => {
                  const isEditing = () => editingId() === item.card.card_id;
                  const nowSecs = Math.floor(Date.now() / 1000);
                  return (
                    <div
                      class={`browse-card-row ${item.card.suspended ? "suspended" : ""}`}
                    >
                      <Show
                        when={isEditing()}
                        fallback={
                          <>
                            <div
                              class="browse-card-main"
                              onClick={() => beginEditCard(item)}
                            >
                              <div class="browse-card-texts">
                                <div
                                  class="card-front"
                                  innerHTML={renderMathText(item.card.front_md)}
                                />
                                <div
                                  class="card-back"
                                  innerHTML={renderMathText(item.card.back_md)}
                                />
                              </div>
                              <div class="browse-card-meta">
                                <span
                                  class={`card-state-badge st-${item.card.suspended ? "susp" : item.card.state}`}
                                >
                                  {stateLabel(item.card.state, item.card.suspended)}
                                </span>
                                <span class="status-pill"><AtenasIcon name="note" size={12} /> {item.note_title}</span>
                                <span class="status-pill">
                                  {item.card.suspended
                                    ? "Paused"
                                    : formatDueRelative(item.card.due_timestamp, nowSecs)}
                                </span>
                                <span class="status-pill">
                                  Reps: {item.card.reps} · Lapses: {item.card.lapses}
                                </span>
                              </div>
                            </div>
                            <div class="browse-card-actions">
                              <button
                                class="code-btn"
                                onClick={() => beginEditCard(item)}
                              >
                                <AtenasIcon name="edit" size={12} /> Edit
                              </button>
                              <button
                                class="code-btn"
                                onClick={() => void toggleSuspend(item)}
                              >
                                {item.card.suspended ? "Resume" : "Suspend"}
                              </button>
                              <button
                                class="code-btn"
                                onClick={() => {
                                  props.onOpenNote(item.file_path);
                                  props.onClose();
                                }}
                              >
                                Note ↗
                              </button>
                            </div>
                          </>
                        }
                      >
                        <form
                          class="card-inline-edit-form"
                          style={{ width: "100%" }}
                          onSubmit={(e) => void saveEditCard(item, e)}
                        >
                          <div class="card-inline-edit-fields">
                            <label>
                              <span>Front (supports $LaTeX$)</span>
                              <textarea
                                class="modal-input card-edit-textarea"
                                rows={2}
                                autofocus
                                value={editFront()}
                                onInput={(e) => setEditFront(e.currentTarget.value)}
                              />
                            </label>
                            <label>
                              <span>Back (supports $LaTeX$)</span>
                              <textarea
                                class="modal-input card-edit-textarea"
                                rows={2}
                                value={editBack()}
                                onInput={(e) => setEditBack(e.currentTarget.value)}
                              />
                            </label>
                          </div>
                          <div class="card-inline-edit-actions">
                            <button
                              type="button"
                              class="code-btn card-btn-danger"
                              onClick={() => void deleteCardItem(item)}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              class="code-btn"
                              onClick={() => void toggleSuspend(item)}
                            >
                              {item.card.suspended ? "Unsuspend" : "Suspend"}
                            </button>
                            <select
                              class="gallery-ctrl-select"
                              value={moveTargetId()}
                              onChange={(e) => setMoveTargetId(e.currentTarget.value)}
                            >
                              <option value="">Move to note...</option>
                              <For
                                each={allNotes().filter(
                                  (n) => n.note_id !== item.card.note_id
                                )}
                              >
                                {(n) => <option value={n.note_id}>{n.title}</option>}
                              </For>
                            </select>
                            <Show when={moveTargetId()}>
                              <button
                                type="button"
                                class="code-btn"
                                onClick={() => void moveCardToNote(item)}
                              >
                                Move ↗
                              </button>
                            </Show>
                            <div style={{ flex: 1 }} />
                            <button
                              type="button"
                              class="code-btn"
                              onClick={() => setEditingId(null)}
                            >
                              Cancel
                            </button>
                            <button type="submit" class="code-btn code-btn-run">
                              Save
                            </button>
                          </div>
                        </form>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>
      </Show>

      {/* === 4. STATISTICS TAB === */}
      <Show when={activeTab() === "stats"}>
        <div class="review-hub-body">
          <Show when={stats()}>
            {(s) => {
              const totalState = () => Math.max(1, s().total_cards);
              const maxDaily = () =>
                Math.max(1, ...s().daily_reviews.map((d) => d.count));
              const maxUpcoming = () =>
                Math.max(1, ...s().upcoming_due.map((d) => d.count));
              const totalRatings = () =>
                Math.max(
                  1,
                  s().rating_counts[0] +
                    s().rating_counts[1] +
                    s().rating_counts[2] +
                    s().rating_counts[3]
                );
              const ratingMeta = [
                { label: "Again", color: "var(--rose)", count: s().rating_counts[0] },
                { label: "Hard", color: "#f59e0b", count: s().rating_counts[1] },
                { label: "Good", color: "var(--sage)", count: s().rating_counts[2] },
                { label: "Easy", color: "#64b5f6", count: s().rating_counts[3] },
              ];

              return (
                <>
                  <div class="review-kpi-strip">
                    <div class="kpi-card accent">
                      <div class="kpi-val">
                        {s().total_reviews > 0
                          ? `${s().retention_rate.toFixed(1)}%`
                          : "—"}
                      </div>
                      <div class="kpi-lbl">Retention Rate</div>
                    </div>
                    <div class="kpi-card">
                      <div class="kpi-val">{s().reviews_today}</div>
                      <div class="kpi-lbl">Reviews Today</div>
                    </div>
                    <div class="kpi-card">
                      <div class="kpi-val">{s().total_reviews}</div>
                      <div class="kpi-lbl">Total Reviews</div>
                    </div>
                    <div class="kpi-card">
                      <div class="kpi-val">{s().streak_days}d</div>
                      <div class="kpi-lbl">Current Streak</div>
                    </div>
                    <div class="kpi-card">
                      <div class="kpi-val">{s().avg_stability_days.toFixed(1)}d</div>
                      <div class="kpi-lbl">Avg Stability</div>
                    </div>
                    <div class="kpi-card">
                      <div class="kpi-val">
                        {s().avg_duration_ms > 0
                          ? `${(s().avg_duration_ms / 1000).toFixed(1)}s`
                          : "—"}
                      </div>
                      <div class="kpi-lbl">Avg Answer Time</div>
                    </div>
                  </div>

                  {/* Card States Stacked Bar */}
                  <section class="stats-panel">
                    <h4>Card Maturity &amp; State Breakdown ({s().total_cards})</h4>
                    <div class="stats-stacked-bar">
                      <div
                        style={{
                          width: `${(s().new_count / totalState()) * 100}%`,
                          background: "#64b5f6",
                        }}
                        title={`New: ${s().new_count}`}
                      />
                      <div
                        style={{
                          width: `${(s().learning_count / totalState()) * 100}%`,
                          background: "#f59e0b",
                        }}
                        title={`Learning: ${s().learning_count}`}
                      />
                      <div
                        style={{
                          width: `${(s().review_count / totalState()) * 100}%`,
                          background: "var(--sage)",
                        }}
                        title={`Review: ${s().review_count}`}
                      />
                      <div
                        style={{
                          width: `${(s().relearning_count / totalState()) * 100}%`,
                          background: "var(--rose)",
                        }}
                        title={`Relearning: ${s().relearning_count}`}
                      />
                      <div
                        style={{
                          width: `${(s().suspended_count / totalState()) * 100}%`,
                          background: "var(--muted)",
                        }}
                        title={`Suspended: ${s().suspended_count}`}
                      />
                    </div>
                    <div class="stats-legend">
                      <span><i style={{ background: "#64b5f6" }} /> New ({s().new_count})</span>
                      <span><i style={{ background: "#f59e0b" }} /> Learning ({s().learning_count})</span>
                      <span><i style={{ background: "var(--sage)" }} /> Review ({s().review_count})</span>
                      <span><i style={{ background: "var(--rose)" }} /> Relearning ({s().relearning_count})</span>
                      <span><i style={{ background: "var(--muted)" }} /> Suspended ({s().suspended_count})</span>
                    </div>
                  </section>

                  <div class="stats-charts-grid">
                    {/* 14-Day Review History */}
                    <section class="stats-panel">
                      <h4>Review Activity (Last 14 Days)</h4>
                      <div class="stats-bar-chart">
                        <For each={s().daily_reviews}>
                          {(d) => (
                            <div class="stats-bar-col" title={`${d.label}: ${d.count}`}>
                              <span class="stats-bar-val">
                                {d.count > 0 ? d.count : ""}
                              </span>
                              <div class="stats-bar-track">
                                <div
                                  class="stats-bar-fill"
                                  style={{
                                    height: `${(d.count / maxDaily()) * 100}%`,
                                  }}
                                />
                              </div>
                              <span class="stats-bar-lbl">{d.label}</span>
                            </div>
                          )}
                        </For>
                      </div>
                    </section>

                    {/* 7-Day Upcoming Forecast */}
                    <section class="stats-panel">
                      <h4>Upcoming Due Forecast (Next 7 Days)</h4>
                      <div class="stats-bar-chart">
                        <For each={s().upcoming_due}>
                          {(d) => (
                            <div class="stats-bar-col" title={`${d.label}: ${d.count}`}>
                              <span class="stats-bar-val">
                                {d.count > 0 ? d.count : ""}
                              </span>
                              <div class="stats-bar-track">
                                <div
                                  class="stats-bar-fill forecast"
                                  style={{
                                    height: `${(d.count / maxUpcoming()) * 100}%`,
                                  }}
                                />
                              </div>
                              <span class="stats-bar-lbl">{d.label}</span>
                            </div>
                          )}
                        </For>
                      </div>
                    </section>
                  </div>

                  {/* Rating Distribution */}
                  <section class="stats-panel">
                    <h4>Answer Rating Distribution</h4>
                    <div class="stats-ratings">
                      <For each={ratingMeta}>
                        {(r) => {
                          const pct = () =>
                            s().total_reviews > 0
                              ? ((r.count / totalRatings()) * 100).toFixed(0)
                              : "0";
                          return (
                            <div class="stats-rating-row">
                              <span class="stats-rating-name">{r.label}</span>
                              <div class="stats-rating-track">
                                <div
                                  class="stats-rating-fill"
                                  style={{
                                    width: `${pct()}%`,
                                    background: r.color,
                                  }}
                                />
                              </div>
                              <span class="stats-rating-val">
                                {r.count} ({pct()}%)
                              </span>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </section>
                </>
              );
            }}
          </Show>
        </div>
      </Show>
    </div>
  );
}
