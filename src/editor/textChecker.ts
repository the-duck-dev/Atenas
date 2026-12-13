import { RangeSetBuilder, type EditorState } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

export interface TextIssue {
  from: number;
  to: number;
  message: string;
  replacement: string;
  kind: "grammar" | "spacing" | "typo";
}

const COMMON_TYPOS: Record<string, string> = {
  teh: "the",
  adn: "and",
  recieve: "receive",
  definately: "definitely",
  seperate: "separate",
  becuase: "because",
  occured: "occurred",
  untill: "until",
  thier: "their",
  wich: "which",
  accomodate: "accommodate",
  occurence: "occurrence",
  tommorow: "tomorrow",
  realy: "really",
  enviroment: "environment",
  goverment: "government",
  independant: "independent",
  neccessary: "necessary",
  sucessful: "successful",
  wierd: "weird",
  nao: "não",
  tambem: "também",
  voce: "você",
  entao: "então",
  portugues: "português",
  matematica: "matemática",
};

function buildExcludedSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  // Exclude leading markdown syntax (headings, list bullets, checkboxes, blockquotes)
  const mdPrefix = text.match(/^(\s*(?:#{1,6}\s+|>\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+))/);
  if (mdPrefix) {
    spans.push([0, mdPrefix[0].length]);
  }
  const patterns = [
    /`[^`\n]+`/g,
    /\$\$[\s\S]+?\$\$/g,
    /(?<!\$)\$(?!\$)[^$\n]+?(?<!\$)\$(?!\$)/g,
    /!\[\[[^\]]+\]\]/g,
    /\[\[[^\]]+\]\]/g,
    /https?:\/\/\S+/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      spans.push([m.index, m.index + m[0].length]);
    }
  }
  return spans;
}

function inExcluded(pos: number, end: number, spans: Array<[number, number]>): boolean {
  return spans.some(([s, e]) => pos < e && end > s);
}

export function findTextIssues(state: EditorState): TextIssue[] {
  const doc = state.doc;
  const issues: TextIssue[] = [];
  let inFence = false;
  let inFrontmatter = false;

  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const text = line.text;

    if (i === 1 && text.trim() === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (text.trim() === "---") inFrontmatter = false;
      continue;
    }
    if (/^\s*```/.test(text)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || text.trim().length === 0) continue;
    if (/^\s*!\[\[/.test(text)) continue;

    const excluded = buildExcludedSpans(text);

    // 1. Common typo dictionary
    const wordRe = /\b([A-Za-zÀ-ÿ]{2,})\b/g;
    let m: RegExpExecArray | null;
    while ((m = wordRe.exec(text)) !== null) {
      const raw = m[1];
      const fix = COMMON_TYPOS[raw.toLowerCase()];
      if (!fix) continue;
      if (inExcluded(m.index, m.index + raw.length, excluded)) continue;
      const casedFix =
        raw[0] === raw[0].toUpperCase()
          ? fix[0].toUpperCase() + fix.slice(1)
          : fix;
      issues.push({
        from: line.from + m.index,
        to: line.from + m.index + raw.length,
        message: `Spelling: "${raw}" → "${casedFix}"`,
        replacement: casedFix,
        kind: "typo",
      });
    }

    // 2. Repeated consecutive words (e.g. "the the", "de de")
    const dupRe = /\b([A-Za-zÀ-ÿ]{2,})\s+\1\b/gi;
    while ((m = dupRe.exec(text)) !== null) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      if (inExcluded(m.index, m.index + m[0].length, excluded)) continue;
      issues.push({
        from,
        to,
        message: `Repeated word "${m[1]}" → "${m[1]}"`,
        replacement: m[1],
        kind: "typo",
      });
    }

    // 3. Space before punctuation (e.g. "word ,")
    const spaceBeforePunct = /([A-Za-zÀ-ÿ0-9])\s+([,.;:!?])(?=\s|$)/g;
    while ((m = spaceBeforePunct.exec(text)) !== null) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      if (inExcluded(m.index, m.index + m[0].length, excluded)) continue;
      issues.push({
        from,
        to,
        message: `Remove space before "${m[2]}"`,
        replacement: `${m[1]}${m[2]}`,
        kind: "spacing",
      });
    }

    // 4. Missing space after punctuation followed by letter (e.g. "hello,world")
    const missingSpace = /([A-Za-zÀ-ÿ]{2,})([,;:!?])([A-Za-zÀ-ÿ]{2,})/g;
    while ((m = missingSpace.exec(text)) !== null) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      if (inExcluded(m.index, m.index + m[0].length, excluded)) continue;
      issues.push({
        from,
        to,
        message: `Add space after "${m[2]}"`,
        replacement: `${m[1]}${m[2]} ${m[3]}`,
        kind: "spacing",
      });
    }

    // 5. Double spaces inside sentence prose (ignore leading indentation & markdown prefix)
    const prefixEnd = excluded.length > 0 && excluded[0][0] === 0 ? excluded[0][1] : text.length - text.trimStart().length;
    const body = text.slice(prefixEnd);
    const doubleSpace = /(\S)( {2,})(\S)/g;
    while ((m = doubleSpace.exec(body)) !== null) {
      const startInLine = prefixEnd + m.index + m[1].length;
      const endInLine = startInLine + m[2].length;
      if (inExcluded(startInLine, endInLine, excluded)) continue;
      issues.push({
        from: line.from + startInLine,
        to: line.from + endInLine,
        message: "Collapse multiple spaces",
        replacement: " ",
        kind: "spacing",
      });
    }

    // 6. Lowercase start of sentence after `. ` / `? ` / `! `
    const capRe = /([.!?]\s+)([a-zà-öø-ÿ])/g;
    while ((m = capRe.exec(text)) !== null) {
      const startInLine = m.index + m[1].length;
      const endInLine = startInLine + m[2].length;
      if (inExcluded(startInLine, endInLine, excluded)) continue;
      const upper = m[2].toUpperCase();
      issues.push({
        from: line.from + startInLine,
        to: line.from + endInLine,
        message: `Capitalize "${upper}" at start of sentence`,
        replacement: upper,
        kind: "grammar",
      });
    }
  }

  issues.sort((a, b) => a.from - b.from || a.to - b.to);
  return issues;
}

function buildIssueDecorations(state: EditorState): DecorationSet {
  const issues = findTextIssues(state);
  const builder = new RangeSetBuilder<Decoration>();
  let lastTo = -1;
  for (const issue of issues) {
    if (issue.from < lastTo || issue.from >= issue.to) continue;
    builder.add(
      issue.from,
      issue.to,
      Decoration.mark({
        class: `cm-textcheck-issue cm-textcheck-${issue.kind}`,
        attributes: {
          title: `${issue.message} (Right-click or Alt+click to fix)`,
          "data-fix-from": String(issue.from),
          "data-fix-to": String(issue.to),
          "data-fix-rep": issue.replacement,
          "data-fix-msg": issue.message,
        },
      })
    );
    lastTo = issue.to;
  }
  return builder.finish();
}

export function createIntelligentTextChecker() {
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) {
          this.decorations = buildIssueDecorations(view.state);
        }
        update(update: ViewUpdate) {
          if (update.docChanged) {
            this.decorations = buildIssueDecorations(update.state);
          }
        }
      },
      { decorations: (v) => v.decorations }
    ),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (!e.altKey) return false;
        const target = (e.target as HTMLElement | null)?.closest(
          ".cm-textcheck-issue"
        ) as HTMLElement | null;
        if (!target) return false;
        const from = Number(target.dataset.fixFrom);
        const to = Number(target.dataset.fixTo);
        const rep = target.dataset.fixRep;
        if (Number.isFinite(from) && Number.isFinite(to) && rep !== undefined) {
          e.preventDefault();
          view.dispatch({ changes: { from, to, insert: rep } });
          return true;
        }
        return false;
      },
    }),
  ];
}
