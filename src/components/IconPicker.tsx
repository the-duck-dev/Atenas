import { createSignal, For } from "solid-js";
import { ATENAS_SYMBOL_LIST, AtenasIcon } from "./AtenasIcon";

const ICON_GROUPS = [
  {
    name: "Study & Knowledge",
    icons: ["📄", "📝", "📚", "📖", "🧠", "💡", "🔖", "🗂️", "🏛️", "🎓", "🔬", "🧪"],
  },
  {
    name: "Math, Code & Systems",
    icons: ["∑", "λ", "π", "⚡", "💻", "⚙️", "🧩", "📐", "📊", "📈", "🛰️", "🔧"],
  },
  {
    name: "Creative & Nature",
    icons: ["🌿", "🍂", "🌸", "🔥", "🌙", "☀️", "🌊", "🪐", "🎨", "🎵", "🧭", "🏔️"],
  },
  {
    name: "Folders & Organization",
    icons: ["📁", "📂", "📥", "📌", "⭐", "🎯", "🗃️", "📦", "🏷️", "🔑", "🛡️", "✨"],
  },
];

interface Props {
  title: string;
  currentIcon: string | null;
  onSelect: (icon: string | null) => void;
  onClose: () => void;
}

export function IconPicker(props: Props) {
  const [custom, setCustom] = createSignal(props.currentIcon ?? "");

  return (
    <div class="modal-backdrop" onClick={props.onClose}>
      <div class="icon-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div class="settings-header">
          <h3>Choose Icon · {props.title}</h3>
          <button class="tab-close" onClick={props.onClose}>
            ×
          </button>
        </div>

        <div class="icon-picker-body">
          <form
            class="icon-custom-row"
            onSubmit={(e) => {
              e.preventDefault();
              props.onSelect(custom().trim() || null);
              props.onClose();
            }}
          >
            <input
              class="modal-input"
              type="text"
              placeholder="Type any emoji or symbol..."
              value={custom()}
              onInput={(e) => setCustom(e.currentTarget.value)}
            />
            <button type="submit" class="btn btn-primary">
              Set
            </button>
            <button
              type="button"
              class="btn"
              onClick={() => {
                props.onSelect(null);
                props.onClose();
              }}
            >
              Reset
            </button>
          </form>

          <div class="icon-group">
            <div class="icon-group-title">Atenas Symbols</div>
            <div class="icon-grid">
              <For each={ATENAS_SYMBOL_LIST}>
                {(sym) => (
                  <button
                    type="button"
                    title={sym.label}
                    class={`icon-cell ${props.currentIcon === sym.value ? "selected" : ""}`}
                    onClick={() => {
                      props.onSelect(sym.value);
                      props.onClose();
                    }}
                  >
                    <AtenasIcon name={sym.name} size={18} />
                  </button>
                )}
              </For>
            </div>
          </div>

          <For each={ICON_GROUPS}>
            {(group) => (
              <div class="icon-group">
                <div class="icon-group-title">{group.name}</div>
                <div class="icon-grid">
                  <For each={group.icons}>
                    {(ic) => (
                      <button
                        type="button"
                        class={`icon-cell ${props.currentIcon === ic ? "selected" : ""}`}
                        onClick={() => {
                          props.onSelect(ic);
                          props.onClose();
                        }}
                      >
                        {ic}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
