import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { api } from "../api";
import type { AiAgent, HiddenAiReview } from "../types";
import { renderMathText } from "../utils/mathText";
import { AtenasIcon } from "./AtenasIcon";

const MODEL_SUGGESTIONS: Record<string, string[]> = {
  openai: ["gpt-4o-mini", "gpt-4o", "o3-mini"],
  anthropic: ["claude-3-5-sonnet-latest", "claude-3-7-sonnet-latest", "claude-3-5-haiku-latest"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
  custom: [],
};

interface Props {
  noteId: string;
  filePath: string;
  noteTitle: string;
  selectedExcerpt: string;
  initialTab?: "activate" | "agents" | "hidden";
  onInsertIntoNote: (snippet: string) => void;
  onReviewsChanged?: (count: number) => void;
  onClose: () => void;
}

export function AiNoteReviewModal(props: Props) {
  const [tab, setTab] = createSignal<"activate" | "agents" | "hidden">(
    props.initialTab ?? "activate"
  );
  const [agents, setAgents] = createSignal<AiAgent[]>([]);
  const [reviews, setReviews] = createSignal<HiddenAiReview[]>([]);
  const [selectedAgentId, setSelectedAgentId] = createSignal<string>("");
  const [scope, setScope] = createSignal<"full" | "selection">(
    props.selectedExcerpt.trim() ? "selection" : "full"
  );
  const [instructions, setInstructions] = createSignal("");
  const [running, setRunning] = createSignal(false);
  const [errorMsg, setErrorMsg] = createSignal("");

  // Agent creation/editing form
  const [editId, setEditId] = createSignal("");
  const [editName, setEditName] = createSignal("");
  const [editProvider, setEditProvider] = createSignal("openai");
  const [editModel, setEditModel] = createSignal("gpt-4o-mini");
  const [editPrompt, setEditPrompt] = createSignal("");

  onMount(async () => {
    try {
      const [agentList, revList, settings] = await Promise.all([
        api.listAiAgents(),
        api.listHiddenAiReviews(props.noteId),
        api.getSettings(),
      ]);
      setAgents(agentList);
      if (agentList.length > 0) {
        setSelectedAgentId(agentList[0].id);
      }
      setReviews(revList);
      props.onReviewsChanged?.(revList.length);
      setEditProvider(settings.ai.provider || "openai");
      setEditModel(settings.ai.model || "gpt-4o-mini");
    } catch (e) {
      setErrorMsg(String(e));
    }
  });

  const activeAgent = createMemo(
    () => agents().find((a) => a.id === selectedAgentId()) ?? null
  );

  async function handleRunReview(e: Event) {
    e.preventDefault();
    const ag = activeAgent();
    if (!ag) return;
    setRunning(true);
    setErrorMsg("");
    try {
      const created = await api.runAiNoteReview({
        noteId: props.noteId,
        filePath: props.filePath,
        agentId: ag.id,
        instructions: instructions(),
        excerpt: scope() === "selection" ? props.selectedExcerpt : null,
      });
      const next = [created, ...reviews()];
      setReviews(next);
      props.onReviewsChanged?.(next.length);
      setTab("hidden");
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setRunning(false);
    }
  }

  function startNewAgent() {
    setEditId("");
    setEditName("");
    setEditPrompt(
      "Review this note for conceptual gaps, logical errors, and missing edge cases. Respond in clean Markdown + $LaTeX$."
    );
  }

  function loadAgentIntoEditor(ag: AiAgent) {
    setEditId(ag.id);
    setEditName(ag.name);
    setEditProvider(ag.provider);
    setEditModel(ag.model);
    setEditPrompt(ag.prompt);
  }

  async function handleSaveAgent(e: Event) {
    e.preventDefault();
    setErrorMsg("");
    try {
      const updated = await api.saveAiAgent({
        id: editId(),
        name: editName().trim(),
        provider: editProvider(),
        model: editModel().trim(),
        prompt: editPrompt().trim(),
      });
      setAgents(updated);
      if (!selectedAgentId() && updated.length > 0) {
        setSelectedAgentId(updated[0].id);
      }
      startNewAgent();
    } catch (err) {
      setErrorMsg(String(err));
    }
  }

  async function handleDeleteAgent(id: string) {
    try {
      const updated = await api.deleteAiAgent(id);
      setAgents(updated);
      if (selectedAgentId() === id) {
        setSelectedAgentId(updated[0]?.id ?? "");
      }
      if (editId() === id) startNewAgent();
    } catch (err) {
      setErrorMsg(String(err));
    }
  }

  async function handleDeleteReview(reviewId: string) {
    try {
      const updated = await api.deleteHiddenAiReview(props.noteId, reviewId);
      setReviews(updated);
      props.onReviewsChanged?.(updated.length);
    } catch (err) {
      setErrorMsg(String(err));
    }
  }

  return (
    <div class="modal-backdrop" onClick={props.onClose}>
      <div class="modal-card ai-review-modal" onClick={(e) => e.stopPropagation()}>
        <div class="settings-header">
          <div>
            <h3><AtenasIcon name="robot" size={16} /> AI Note Review — {props.noteTitle}</h3>
            <div class="modal-subtitle">
              Uses the API key saved in Settings → AI (OS Credential Manager)
            </div>
          </div>
          <button class="tab-close" onClick={props.onClose}>
            ×
          </button>
        </div>

        <div class="segmented-control ai-review-tabs">
          <button
            class={tab() === "activate" ? "active" : ""}
            onClick={() => setTab("activate")}
          >
            ▶ Activate Agent
          </button>
          <button
            class={tab() === "agents" ? "active" : ""}
            onClick={() => setTab("agents")}
          >
            <AtenasIcon name="settings" size={13} /> Agents ({agents().length})
          </button>
          <button
            class={tab() === "hidden" ? "active" : ""}
            onClick={() => setTab("hidden")}
          >
            <AtenasIcon name="hidden" size={13} /> Hidden Review Note ({reviews().length})
          </button>
        </div>

        <Show when={errorMsg()}>
          <div class="card-widget-error">{errorMsg()}</div>
        </Show>

        {/* PART 2: AGENT ACTIVATION */}
        <Show when={tab() === "activate"}>
          <form class="ai-review-pane" onSubmit={(e) => void handleRunReview(e)}>
            <label class="cite-field-label">1. Select AI Agent</label>
            <Show
              when={agents().length > 0}
              fallback={
                <div class="card-empty">
                  No agents yet. Switch to <strong>Agents</strong> to create one.
                </div>
              }
            >
              <select
                class="modal-input"
                value={selectedAgentId()}
                onChange={(e) => setSelectedAgentId(e.currentTarget.value)}
              >
                <For each={agents()}>
                  {(ag) => (
                    <option value={ag.id}>
                      {ag.name} ({ag.provider}: {ag.model})
                    </option>
                  )}
                </For>
              </select>
            </Show>

            <Show when={activeAgent()}>
              {(ag) => (
                <div class="ai-agent-prompt-preview">
                  <strong>Prompt:</strong> {ag().prompt}
                </div>
              )}
            </Show>

            <label class="cite-field-label">2. Review Scope</label>
            <div class="cite-align-row">
              <button
                type="button"
                class={`btn btn-sm ${scope() === "full" ? "btn-primary" : ""}`}
                onClick={() => setScope("full")}
              >
                Full Note
              </button>
              <button
                type="button"
                class={`btn btn-sm ${scope() === "selection" ? "btn-primary" : ""}`}
                disabled={!props.selectedExcerpt.trim()}
                onClick={() => setScope("selection")}
              >
                Selected Text {props.selectedExcerpt.trim() ? "" : "(none selected)"}
              </button>
            </div>

            <label class="cite-field-label">
              3. How should the agent review it? (optional extra instructions)
            </label>
            <textarea
              class="modal-input"
              rows={3}
              placeholder="e.g. Check the proof of Theorem 2, highlight weak assumptions, and suggest clearer examples..."
              value={instructions()}
              onInput={(e) => setInstructions(e.currentTarget.value)}
            />

            <div class="modal-actions">
              <button type="button" class="btn" onClick={props.onClose}>
                Close
              </button>
              <button
                type="submit"
                class="btn btn-primary"
                disabled={running() || !activeAgent()}
              >
                {running() ? "Running AI Review..." : "▶ Run AI Review → Hidden Note"}
              </button>
            </div>
          </form>
        </Show>

        {/* PART 1: AGENT CREATION & MANAGEMENT */}
        <Show when={tab() === "agents"}>
          <div class="ai-agents-layout">
            <div class="ai-agents-list">
              <div class="ai-agents-list-head">
                <span>Saved Agents</span>
                <button type="button" class="code-btn" onClick={() => startNewAgent()}>
                  ＋ New
                </button>
              </div>
              <For each={agents()}>
                {(ag) => (
                  <div
                    class={`ai-agent-row ${editId() === ag.id ? "selected" : ""}`}
                    onClick={() => loadAgentIntoEditor(ag)}
                  >
                    <div class="ai-agent-row-title">{ag.name}</div>
                    <div class="ai-agent-row-meta">
                      {ag.provider} · {ag.model}
                    </div>
                  </div>
                )}
              </For>
            </div>

            <form class="ai-agent-form" onSubmit={(e) => void handleSaveAgent(e)}>
              <div class="modal-title" style={{ "font-size": "14px" }}>
                {editId() ? "Edit Agent" : "Create New Agent"}
              </div>
              <label class="cite-field-label">Agent Name</label>
              <input
                class="modal-input"
                type="text"
                required
                placeholder="e.g. Topology Proof Critic"
                value={editName()}
                onInput={(e) => setEditName(e.currentTarget.value)}
              />

              <div class="table-dims-row">
                <label>
                  <span>Provider</span>
                  <select
                    class="modal-input"
                    value={editProvider()}
                    onChange={(e) => {
                      const p = e.currentTarget.value;
                      setEditProvider(p);
                      const first = MODEL_SUGGESTIONS[p]?.[0];
                      if (first) setEditModel(first);
                    }}
                  >
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Gemini</option>
                    <option value="custom">Custom (OpenAI-compat)</option>
                  </select>
                </label>
                <label>
                  <span>Model</span>
                  <input
                    class="modal-input"
                    type="text"
                    required
                    list="ai-agent-model-list"
                    value={editModel()}
                    onInput={(e) => setEditModel(e.currentTarget.value)}
                  />
                  <datalist id="ai-agent-model-list">
                    <For each={MODEL_SUGGESTIONS[editProvider()] ?? []}>
                      {(m) => <option value={m} />}
                    </For>
                  </datalist>
                </label>
              </div>

              <label class="cite-field-label">Agent System Prompt</label>
              <textarea
                class="modal-input"
                rows={4}
                required
                placeholder="Define the agent's role, criteria, and response format..."
                value={editPrompt()}
                onInput={(e) => setEditPrompt(e.currentTarget.value)}
              />

              <div class="modal-actions">
                <Show when={editId()}>
                  <button
                    type="button"
                    class="btn card-btn-danger"
                    onClick={() => void handleDeleteAgent(editId())}
                  >
                    Delete
                  </button>
                </Show>
                <button type="submit" class="btn btn-primary">
                  Save Agent
                </button>
              </div>
            </form>
          </div>
        </Show>

        {/* PART 3: AGENT OUTPUT IN HIDDEN NOTE */}
        <Show when={tab() === "hidden"}>
          <div class="ai-hidden-reviews-list">
            <Show
              when={reviews().length > 0}
              fallback={
                <div class="card-empty">
                  No hidden AI reviews for this note yet. Run an agent from{" "}
                  <strong>▶ Activate Agent</strong>.
                </div>
              }
            >
              <For each={reviews()}>
                {(rev) => (
                  <div class="ai-hidden-review-card">
                    <div class="ai-hidden-review-head">
                      <div>
                        <strong><AtenasIcon name="robot" size={14} /> {rev.agent_name}</strong>{" "}
                        <span class="status-pill">
                          {rev.provider}:{rev.model}
                        </span>
                      </div>
                      <div class="ai-hidden-review-actions">
                        <button
                          type="button"
                          class="code-btn"
                          onClick={() => void navigator.clipboard.writeText(rev.output_md)}
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          class="code-btn"
                          onClick={() => {
                            props.onInsertIntoNote(`\n\n${rev.output_md}\n`);
                            props.onClose();
                          }}
                        >
                          Insert into Note
                        </button>
                        <button
                          type="button"
                          class="code-btn card-btn-danger"
                          onClick={() => void handleDeleteReview(rev.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <Show when={rev.instructions}>
                      <div class="ai-review-instr">
                        Instructions: {rev.instructions}
                      </div>
                    </Show>
                    <div
                      class="ai-hidden-review-body"
                      innerHTML={renderMathText(rev.output_md)}
                    />
                  </div>
                )}
              </For>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}
