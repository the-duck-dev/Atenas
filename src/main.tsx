import { render } from "solid-js/web";
import "katex/dist/katex.min.css";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { App } from "./App";
import { DetachedTabApp } from "./DetachedTabApp";

const params = new URLSearchParams(window.location.search);
const isDetached = params.get("detached") === "1";
const kind = params.get("kind") === "pdf" ? "pdf" : "note";
const filePath = params.get("path") ?? "";
const pageParam = Number(params.get("page"));
const initialPage = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;

render(
  () =>
    isDetached && filePath ? (
      <DetachedTabApp kind={kind} filePath={filePath} initialPage={initialPage} />
    ) : (
      <App />
    ),
  document.getElementById("root")!
);
