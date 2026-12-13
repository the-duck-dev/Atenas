import { Show } from "solid-js";

export type AtenasIconName =
  | "note"
  | "folder"
  | "folder-open"
  | "pdf"
  | "canvas"
  | "graph"
  | "owl"
  | "home"
  | "review"
  | "settings"
  | "ai"
  | "robot"
  | "hidden"
  | "tag"
  | "search"
  | "link"
  | "quote"
  | "image"
  | "palette"
  | "trash"
  | "edit"
  | "detach"
  | "plus"
  | "star"
  | "lock"
  | "eye"
  | "check"
  | "copy"
  | "inbox"
  | "cards"
  | "stats"
  | "book"
  | "code"
  | "sliders"
  | "checkbox-on"
  | "checkbox-off"
  | "sync"
  | "cursor"
  | "scissors"
  | "highlight"
  | "text-box";

export const ATENAS_SYMBOL_LIST: { value: string; name: AtenasIconName; label: string }[] = [
  { value: "atenas:note", name: "note", label: "Note" },
  { value: "atenas:folder", name: "folder", label: "Folder" },
  { value: "atenas:owl", name: "owl", label: "Atenas Owl" },
  { value: "atenas:graph", name: "graph", label: "Graph" },
  { value: "atenas:canvas", name: "canvas", label: "Canvas" },
  { value: "atenas:pdf", name: "pdf", label: "PDF" },
  { value: "atenas:review", name: "review", label: "Review" },
  { value: "atenas:cards", name: "cards", label: "Cards" },
  { value: "atenas:ai", name: "ai", label: "AI" },
  { value: "atenas:book", name: "book", label: "Book" },
  { value: "atenas:code", name: "code", label: "Code" },
  { value: "atenas:tag", name: "tag", label: "Tag" },
];

interface AtenasIconProps {
  name: AtenasIconName;
  size?: number;
  class?: string;
  title?: string;
}

export function AtenasIcon(props: AtenasIconProps) {
  const size = () => props.size ?? 16;

  return (
    <svg
      width={size()}
      height={size()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={`atenas-icon ${props.class ?? ""}`}
      aria-hidden={props.title ? undefined : "true"}
    >
      {props.title && <title>{props.title}</title>}
      {renderGlyph(props.name)}
    </svg>
  );
}

function renderGlyph(name: AtenasIconName) {
  switch (name) {
    case "note":
      return (
        <>
          <path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
          <path d="M14 3v5h5" />
          <path d="M8.5 12.5h7M8.5 16.5H13" stroke="var(--accent)" />
        </>
      );
    case "folder":
      return (
        <>
          <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.4l2 2h8.6A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11z" />
          <path d="M3 9.5h18" stroke="var(--accent)" stroke-opacity="0.7" />
        </>
      );
    case "folder-open":
      return (
        <>
          <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l1.8 2h7A1.5 1.5 0 0 1 19 8.5V10" />
          <path d="M3 10.5h15.5a1.5 1.5 0 0 1 1.45 1.88l-1.2 4.5A1.5 1.5 0 0 1 17.3 18H4.5A1.5 1.5 0 0 1 3 16.5v-6z" stroke="var(--accent)" />
        </>
      );
    case "pdf":
      return (
        <>
          <path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
          <path d="M14 3v5h5" />
          <rect x="7.5" y="12" width="9" height="5" rx="1" stroke="var(--rose)" />
          <path d="M9.5 14.5h5" stroke="var(--rose)" />
        </>
      );
    case "canvas":
      return (
        <>
          <rect x="3" y="5" width="8" height="6" rx="1.5" stroke="var(--lavender)" />
          <rect x="13" y="13" width="8" height="6" rx="1.5" />
          <path d="M11 8c3 0 0 8 2 8" />
        </>
      );
    case "graph":
      return (
        <>
          <path d="M7.5 15L11 8.5M13 8.5L16.5 15M9 17h6" />
          <circle cx="12" cy="6.5" r="2.5" fill="var(--sage)" stroke="none" />
          <circle cx="6.5" cy="17" r="2.5" fill="currentColor" stroke="none" />
          <circle cx="17.5" cy="17" r="2.5" fill="currentColor" stroke="none" />
        </>
      );
    case "owl":
      return (
        <g transform="scale(0.1875)" stroke="none">
          <defs>
            <linearGradient id="atenasOwlBody" x1="20" y1="16" x2="108" y2="114" gradientUnits="userSpaceOnUse">
              <stop stop-color="#F2B880" />
              <stop offset="0.55" stop-color="#E08A5E" />
              <stop offset="1" stop-color="#B85D38" />
            </linearGradient>
            <linearGradient id="atenasOwlWing" x1="28" y1="54" x2="100" y2="112" gradientUnits="userSpaceOnUse">
              <stop stop-color="#E08A5E" stop-opacity="0.95" />
              <stop offset="1" stop-color="#B39DDB" stop-opacity="0.85" />
            </linearGradient>
          </defs>
          <path d="M24 30L44 38C52 33 76 33 84 38L104 30L100 66C100 92 84 110 64 114C44 110 28 92 28 66L24 30Z" fill="url(#atenasOwlBody)" />
          <path d="M34 42L47 46C55 43 73 43 81 46L94 42L91 64C91 81 79 92 64 95C49 92 37 81 37 64L34 42Z" fill="#181716" />
          <path d="M28 68C28 90 42 106 60 112C48 100 43 86 44 72C37 71 32 69 28 68Z" fill="url(#atenasOwlWing)" />
          <path d="M100 68C100 90 86 106 68 112C80 100 85 86 84 72C91 71 96 69 100 68Z" fill="url(#atenasOwlWing)" />
          <circle cx="49" cy="60" r="11" fill="#F3EFEA" />
          <circle cx="49" cy="60" r="5.5" fill="#181716" />
          <circle cx="51.5" cy="57.5" r="2" fill="#F2B880" />
          <circle cx="79" cy="60" r="11" fill="#F3EFEA" />
          <circle cx="79" cy="60" r="5.5" fill="#181716" />
          <circle cx="81.5" cy="57.5" r="2" fill="#F2B880" />
          <path d="M64 65L70 74L64 85L58 74L64 65Z" fill="#F2B880" />
          <path d="M48 26L64 18L80 26" stroke="#7BC4A4" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
          <circle cx="64" cy="18" r="4" fill="#F2B880" />
          <circle cx="48" cy="26" r="3" fill="#7BC4A4" />
          <circle cx="80" cy="26" r="3" fill="#B39DDB" />
        </g>
      );
    case "home":
      return (
        <>
          <path d="M3.5 10.5L12 3.5l8.5 7v8.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-8.5z" />
          <path d="M9.5 20.5v-6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6" stroke="var(--accent)" />
        </>
      );
    case "review":
      return (
        <>
          <path d="M12 4.5a4 4 0 0 0-4 4v.5a3 3 0 0 0-2.5 3c0 1.3.8 2.4 2 2.8V17a2.5 2.5 0 0 0 4.5 1.5" />
          <path d="M12 4.5a4 4 0 0 1 4 4v.5a3 3 0 0 1 2.5 3c0 1.3-.8 2.4-2 2.8V17a2.5 2.5 0 0 1-4.5 1.5" />
          <path d="M12 4.5v14" stroke="var(--sage)" />
          <path d="M8.5 10.5h1.5M14 10.5h1.5" stroke="var(--sage)" />
        </>
      );
    case "settings":
      return (
        <>
          <circle cx="12" cy="12" r="3" stroke="var(--accent)" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </>
      );
    case "ai":
      return (
        <>
          <path d="M12 3l1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7L12 3z" stroke="var(--lavender)" />
          <path d="M18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" stroke="var(--accent)" />
        </>
      );
    case "robot":
      return (
        <>
          <path d="M12 3v3" stroke="var(--lavender)" />
          <circle cx="12" cy="2.5" r="1" fill="var(--lavender)" stroke="none" />
          <rect x="4" y="6" width="16" height="13" rx="3" />
          <circle cx="9" cy="12" r="1.2" fill="var(--sage)" stroke="none" />
          <circle cx="15" cy="12" r="1.2" fill="var(--sage)" stroke="none" />
          <path d="M9.5 15.5h5" stroke="var(--muted)" />
        </>
      );
    case "hidden":
      return (
        <>
          <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M4 20L20 4" stroke="var(--accent)" />
        </>
      );
    case "tag":
      return (
        <>
          <path d="M4 11.5V5.5A1.5 1.5 0 0 1 5.5 4h6l8 8a1.5 1.5 0 0 1 0 2.1l-5.4 5.4a1.5 1.5 0 0 1-2.1 0l-8-8z" />
          <circle cx="8.5" cy="8.5" r="1.2" fill="var(--accent)" stroke="none" />
        </>
      );
    case "search":
      return (
        <>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4.5 4.5" stroke="var(--accent)" />
        </>
      );
    case "link":
      return (
        <>
          <path d="M10 13.5a4.5 4.5 0 0 0 6.4 0l2.1-2.1a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
          <path d="M14 10.5a4.5 4.5 0 0 0-6.4 0l-2.1 2.1a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" stroke="var(--accent)" />
        </>
      );
    case "quote":
      return (
        <>
          <path d="M5 10h4.5v4.5H6a2 2 0 0 1-1-3.7V7.5A2.5 2.5 0 0 1 7.5 5H9" stroke="var(--accent)" />
          <path d="M14 10h4.5v4.5H15a2 2 0 0 1-1-3.7V7.5A2.5 2.5 0 0 1 16.5 5H18" />
        </>
      );
    case "image":
      return (
        <>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" fill="var(--accent)" stroke="none" />
          <path d="M4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 3.5" stroke="var(--sage)" />
        </>
      );
    case "palette":
      return (
        <>
          <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 2-.8 2-1.8 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.2 0-1 .8-1.7 1.8-1.7H17a3.5 3.5 0 0 0 3.5-3.5C20.5 6.8 16.7 3.5 12 3.5z" />
          <circle cx="7.5" cy="10.5" r="1.1" fill="var(--accent)" stroke="none" />
          <circle cx="10.5" cy="7.5" r="1.1" fill="var(--sage)" stroke="none" />
          <circle cx="14.5" cy="8.5" r="1.1" fill="var(--lavender)" stroke="none" />
        </>
      );
    case "trash":
      return (
        <>
          <path d="M4.5 6.5h15M9.5 6.5V4.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" />
          <path d="M6.5 6.5l1 13a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-13" />
          <path d="M10 10.5v6M14 10.5v6" stroke="var(--rose)" />
        </>
      );
    case "edit":
      return (
        <>
          <path d="M14.5 4.5l5 5L8 21H3v-5L14.5 4.5z" />
          <path d="M12.5 6.5l5 5" stroke="var(--accent)" />
        </>
      );
    case "detach":
      return (
        <>
          <path d="M14 4h6v6M20 4l-8.5 8.5" stroke="var(--accent)" />
          <path d="M10.5 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4.5" />
        </>
      );
    case "plus":
      return <path d="M12 5v14M5 12h14" />;
    case "star":
      return (
        <path
          d="M12 3.5l2.6 5.3 5.9.8-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8-4.2-4.1 5.9-.8L12 3.5z"
          stroke="var(--accent)"
        />
      );
    case "lock":
      return (
        <>
          <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
          <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="var(--accent)" />
        </>
      );
    case "eye":
      return (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.5" stroke="var(--accent)" />
        </>
      );
    case "check":
      return <path d="M5 12.5l4.5 4.5L19 7.5" stroke="var(--sage)" />;
    case "copy":
      return (
        <>
          <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
          <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
        </>
      );
    case "inbox":
      return (
        <>
          <path d="M4 13.5V6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v7l-2 5.5H6l-2-5.5z" />
          <path d="M4 13.5h5l1.5 2h3l1.5-2h5" stroke="var(--accent)" />
        </>
      );
    case "cards":
      return (
        <>
          <rect x="4" y="6" width="13" height="14" rx="2" />
          <path d="M8 4h10a2 2 0 0 1 2 2v11" stroke="var(--sage)" />
          <path d="M7.5 11.5h6M7.5 15h4" stroke="var(--accent)" />
        </>
      );
    case "stats":
      return (
        <>
          <path d="M4 19.5h16" />
          <path d="M7 16v-4M12 16V7M17 16v-7" stroke="var(--sage)" />
        </>
      );
    case "book":
      return (
        <>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v17H6.5A2.5 2.5 0 0 0 4 21V5.5z" />
          <path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H12v17h5.5a2.5 2.5 0 0 1 2.5 1V5.5z" stroke="var(--accent)" />
        </>
      );
    case "code":
      return (
        <>
          <path d="M8.5 8L4 12l4.5 4M15.5 8L20 12l-4.5 4" />
          <path d="M13.5 6.5l-3 11" stroke="var(--accent)" />
        </>
      );
    case "sliders":
      return (
        <>
          <path d="M4 7h16M4 17h16" />
          <circle cx="9" cy="7" r="2" fill="var(--bg)" stroke="var(--accent)" />
          <circle cx="15" cy="17" r="2" fill="var(--bg)" stroke="var(--sage)" />
        </>
      );
    case "checkbox-on":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3" stroke="var(--sage)" />
          <path d="M8 12.2l2.8 2.8L16.5 9" stroke="var(--sage)" />
        </>
      );
    case "checkbox-off":
      return <rect x="4" y="4" width="16" height="16" rx="3" stroke="var(--muted)" />;
    case "sync":
      return (
        <>
          <path d="M17.5 8A6.5 6.5 0 0 0 6.2 6.8M6.5 16A6.5 6.5 0 0 0 17.8 17.2" />
          <path d="M18 4v4h-4M6 20v-4h4" stroke="var(--accent)" />
        </>
      );
    case "cursor":
      return (
        <path d="M5 4l6.5 16 2.3-5.7L19.5 12 5 4z" stroke="var(--accent)" />
      );
    case "scissors":
      return (
        <>
          <circle cx="7" cy="7" r="2.5" />
          <circle cx="7" cy="17" r="2.5" />
          <path d="M9 8.8L19 16M9 15.2L19 8" stroke="var(--accent)" />
        </>
      );
    case "highlight":
      return (
        <>
          <path d="M14.5 4.5l5 5-8 8H6.5v-5l8-8z" stroke="var(--accent)" />
          <path d="M4 20h16" stroke="var(--sage)" />
        </>
      );
    case "text-box":
      return (
        <>
          <rect x="4" y="5" width="16" height="14" rx="2" />
          <path d="M8 9.5h8M12 9.5v5.5" stroke="var(--accent)" />
        </>
      );
  }
}

interface UserIconProps {
  icon?: string | null;
  fallback: AtenasIconName;
  size?: number;
  class?: string;
}

export function UserIcon(props: UserIconProps) {
  const raw = () => (props.icon ?? "").trim();
  const isCustomAtenas = () => raw().startsWith("atenas:");
  const atenasName = () => raw().slice(7) as AtenasIconName;

  return (
    <Show
      when={raw().length > 0}
      fallback={<AtenasIcon name={props.fallback} size={props.size ?? 15} class={props.class} />}
    >
      <Show
        when={isCustomAtenas()}
        fallback={<span class={`user-glyph-icon ${props.class ?? ""}`}>{raw()}</span>}
      >
        <AtenasIcon name={atenasName()} size={props.size ?? 15} class={props.class} />
      </Show>
    </Show>
  );
}
