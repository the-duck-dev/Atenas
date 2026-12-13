import katex from "katex";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatPlainMarkdown(raw: string): string {
  return escapeHtml(raw)
    .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, "<em>$1</em>")
    .replace(/`([^`\n]+?)`/g, '<code class="cm-live-code">$1</code>');
}

function preprocessTexBold(tex: string): string {
  return tex.replace(/\*\*([^*\n]+?)\*\*/g, (_, inner: string) =>
    /^\\[a-zA-Z]+/.test(inner.trim())
      ? `\\boldsymbol{${inner}}`
      : `\\textbf{${inner}}`
  );
}

/**
 * Renders markdown-inline/display LaTeX ($...$ and $$...$$) and inline markdown (**bold**, *italic*, `code`)
 * inside card/review text. Tokenizes math BEFORE HTML-escaping so `<`, `>`, `&` inside formulas reach KaTeX intact.
 */
export function renderMathText(text: string): string {
  const mathRegex = /\$\$([\s\S]+?)\$\$|(?<!\\)(?<!\$)\$(?!\$)([^$\n]+?)(?<!\\)(?<!\$)\$(?!\$)/g;
  let out = "";
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = mathRegex.exec(text)) !== null) {
    if (m.index > lastIndex) {
      out += formatPlainMarkdown(text.slice(lastIndex, m.index));
    }
    const isDisplay = m[1] !== undefined;
    const tex = preprocessTexBold((isDisplay ? m[1] : m[2]).trim());
    try {
      out += katex.renderToString(tex, {
        displayMode: isDisplay,
        throwOnError: false,
      });
    } catch {
      out += escapeHtml(m[0]);
    }
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < text.length) {
    out += formatPlainMarkdown(text.slice(lastIndex));
  }
  return out;
}
