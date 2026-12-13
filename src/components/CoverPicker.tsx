import { createSignal, For } from "solid-js";
import { api } from "../api";
import { COVER_PRESETS } from "../covers";

interface Props {
  noteId: string;
  currentCover: string | null;
  onSelect: (cover: string | null) => void;
  onClose: () => void;
}

export function CoverPicker(props: Props) {
  const [uploading, setUploading] = createSignal(false);
  const [urlInput, setUrlInput] = createSignal(
    props.currentCover && /^https?:\/\//i.test(props.currentCover)
      ? props.currentCover
      : ""
  );

  function handleUrlSubmit(e: Event) {
    e.preventDefault();
    const u = urlInput().trim();
    if (!/^https?:\/\/\S+/i.test(u)) return;
    props.onSelect(u);
    props.onClose();
  }

  async function handleFileUpload(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const res = await api.pasteImage(props.noteId, buf);
      props.onSelect(`asset:${res.rel_aux_path}`);
      props.onClose();
    } finally {
      setUploading(false);
    }
  }

  return (
    <div class="modal-backdrop" onClick={props.onClose}>
      <div class="icon-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div class="settings-header">
          <h3>Choose Page Cover</h3>
          <button class="tab-close" onClick={props.onClose}>
            ×
          </button>
        </div>

        <div class="icon-picker-body">
          <div class="cover-upload-row">
            <label class="btn btn-primary cover-upload-label">
              {uploading() ? "Uploading..." : "Upload Image..."}
              <input
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => void handleFileUpload(e)}
              />
            </label>
            <button
              type="button"
              class="btn"
              onClick={() => {
                props.onSelect(null);
                props.onClose();
              }}
            >
              Remove Cover
            </button>
          </div>

          <form class="cover-url-form" onSubmit={(e) => handleUrlSubmit(e)}>
            <input
              class="modal-input"
              type="url"
              placeholder="Paste image URL (https://...)"
              value={urlInput()}
              onInput={(e) => setUrlInput(e.currentTarget.value)}
            />
            <button type="submit" class="btn btn-primary">
              Apply URL
            </button>
          </form>

          <div class="icon-group-title">Editorial Gradients</div>
          <div class="cover-preset-grid">
            <For each={COVER_PRESETS}>
              {(preset) => (
                <button
                  type="button"
                  class={`cover-preset-tile ${
                    props.currentCover === preset.id ? "selected" : ""
                  }`}
                  style={{ background: preset.css }}
                  title={preset.name}
                  onClick={() => {
                    props.onSelect(preset.id);
                    props.onClose();
                  }}
                >
                  <span>{preset.name}</span>
                </button>
              )}
            </For>
          </div>
        </div>
      </div>
    </div>
  );
}
