import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";

export type ContextMenuEntry =
  | {
      kind: "item";
      label: string;
      icon?: string | JSX.Element;
      swatchColor?: string;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      kind: "submenu";
      label: string;
      icon?: string | JSX.Element;
      children: ContextMenuEntry[];
    }
  | {
      kind: "header";
      label: string;
    }
  | {
      kind: "divider";
    };

export interface ContextMenuState {
  x: number;
  y: number;
  entries: ContextMenuEntry[];
}

interface Props {
  menu: ContextMenuState;
  onClose: () => void;
}

export function ContextMenu(props: Props) {
  let menuEl!: HTMLDivElement;
  const [pos, setPos] = createSignal({ x: props.menu.x, y: props.menu.y });
  const [openSubIndex, setOpenSubIndex] = createSignal<number | null>(null);
  const [subFlipLeft, setSubFlipLeft] = createSignal(false);

  onMount(() => {
    // Clamp position inside viewport
    if (menuEl) {
      const rect = menuEl.getBoundingClientRect();
      const pad = 10;
      const nx = Math.min(props.menu.x, window.innerWidth - rect.width - pad);
      const ny = Math.min(props.menu.y, window.innerHeight - rect.height - pad);
      setPos({ x: Math.max(pad, nx), y: Math.max(pad, ny) });
      setSubFlipLeft(nx + rect.width + 210 > window.innerWidth);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    const onResize = () => props.onClose();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    });
  });

  const renderEntry = (entry: ContextMenuEntry, idx: number, isSub = false) => {
    if (entry.kind === "divider") {
      return <div class="ctx-divider" />;
    }
    if (entry.kind === "header") {
      return <div class="ctx-header">{entry.label}</div>;
    }
    if (entry.kind === "submenu") {
      return (
        <div
          class="ctx-submenu-wrap"
          onMouseEnter={() => setOpenSubIndex(idx)}
        >
          <button
            type="button"
            class={`ctx-item ${openSubIndex() === idx ? "active" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenSubIndex((prev) => (prev === idx ? null : idx));
            }}
          >
            <span class="ctx-item-icon">{entry.icon || ""}</span>
            <span class="ctx-item-label">{entry.label}</span>
            <span class="ctx-item-arrow">▸</span>
          </button>
          <Show when={openSubIndex() === idx}>
            <div class={`ctx-submenu ${subFlipLeft() ? "flip-left" : ""}`}>
              <For each={entry.children}>
                {(child, cIdx) => renderEntry(child, cIdx(), true)}
              </For>
            </div>
          </Show>
        </div>
      );
    }

    return (
      <button
        type="button"
        class={`ctx-item ${entry.danger ? "danger" : ""}`}
        disabled={entry.disabled}
        onMouseEnter={() => {
          if (!isSub) setOpenSubIndex(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (entry.disabled) return;
          props.onClose();
          entry.onSelect();
        }}
      >
        <Show
          when={entry.swatchColor}
          fallback={<span class="ctx-item-icon">{entry.icon || ""}</span>}
        >
          <span
            class="ctx-color-swatch"
            style={{ background: entry.swatchColor }}
          />
        </Show>
        <span class="ctx-item-label">{entry.label}</span>
        <Show when={entry.shortcut}>
          <span class="ctx-item-shortcut">{entry.shortcut}</span>
        </Show>
      </button>
    );
  };

  return (
    <div
      class="ctx-backdrop"
      onClick={props.onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onClose();
      }}
    >
      <div
        ref={menuEl}
        class="ctx-menu"
        style={{ left: `${pos().x}px`, top: `${pos().y}px` }}
        onClick={(e) => e.stopPropagation()}
      >
        <For each={props.menu.entries}>
          {(entry, idx) => renderEntry(entry, idx())}
        </For>
      </div>
    </div>
  );
}
