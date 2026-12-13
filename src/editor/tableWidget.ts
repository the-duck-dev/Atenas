import { WidgetType, type EditorView } from "@codemirror/view";
import { renderMathText } from "../utils/mathText";

export type TableAlign = "left" | "center" | "right";

export interface ParsedMarkdownTable {
  headers: string[];
  alignments: TableAlign[];
  rows: string[][];
}

const SEPARATOR_LINE_RE =
  /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

export function isTableSeparatorLine(line: string): boolean {
  return SEPARATOR_LINE_RE.test(line) && line.includes("-");
}

export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      cur += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseAlignment(cell: string): TableAlign {
  const t = cell.trim();
  const left = t.startsWith(":");
  const right = t.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  return "left";
}

export function parseMarkdownTableLines(lines: string[]): ParsedMarkdownTable | null {
  if (lines.length < 2) return null;
  if (!lines[0].includes("|") || !isTableSeparatorLine(lines[1])) return null;

  const headers = splitTableRow(lines[0]);
  const sepCells = splitTableRow(lines[1]);
  const colCount = Math.max(headers.length, sepCells.length, 1);

  while (headers.length < colCount) headers.push("");
  const alignments: TableAlign[] = [];
  for (let c = 0; c < colCount; c++) {
    alignments.push(parseAlignment(sepCells[c] ?? "---"));
  }

  const rows: string[][] = [];
  for (let r = 2; r < lines.length; r++) {
    const cells = splitTableRow(lines[r]);
    while (cells.length < colCount) cells.push("");
    rows.push(cells.slice(0, colCount));
  }

  return {
    headers: headers.slice(0, colCount),
    alignments,
    rows,
  };
}

function escapeCell(raw: string): string {
  return raw.replace(/\r?\n/g, " ").replace(/(?<!\\)\|/g, "\\|").trim();
}

export function serializeMarkdownTable(table: ParsedMarkdownTable): string {
  const cols = Math.max(1, table.headers.length);
  const headerLine = `| ${table.headers
    .slice(0, cols)
    .map((h) => escapeCell(h))
    .join(" | ")} |`;

  const sepLine = `| ${table.alignments
    .slice(0, cols)
    .map((al) => {
      if (al === "center") return ":---:";
      if (al === "right") return "---:";
      return ":---";
    })
    .join(" | ")} |`;

  const rowLines = table.rows.map(
    (row) =>
      `| ${Array.from({ length: cols }, (_, c) => escapeCell(row[c] ?? "")).join(
        " | "
      )} |`
  );

  return [headerLine, sepLine, ...rowLines].join("\n");
}

export function createEmptyMarkdownTable(cols: number, rows: number): string {
  const c = Math.max(1, Math.min(12, cols));
  const r = Math.max(1, Math.min(30, rows));
  const headers = Array.from({ length: c }, (_, i) => `Header ${i + 1}`);
  const alignments: TableAlign[] = Array.from({ length: c }, () => "left");
  const bodyRows = Array.from({ length: r }, () =>
    Array.from({ length: c }, () => "")
  );
  return serializeMarkdownTable({ headers, alignments, rows: bodyRows });
}

const TABLE_CHECKBOX_RE = /(?:^|(?<=\s))(?:-\s+)?\[([ xX])\]/g;

function renderCellHtml(text: string): string {
  if (!text) return '<span class="cm-table-empty-cell"></span>';
  let cbIndex = 0;
  const withPlaceholders = text.replace(TABLE_CHECKBOX_RE, (_, mark: string) => {
    const checked = mark.toLowerCase() === "x";
    const token = `@@ATENAS_CB_${cbIndex}_${checked ? "1" : "0"}@@`;
    cbIndex += 1;
    return token;
  });
  let html = renderMathText(withPlaceholders);
  html = html.replace(
    /@@ATENAS_CB_(\d+)_([01])@@/g,
    (_, idx: string, state: string) =>
      `<input type="checkbox" class="cm-live-checkbox cm-table-checkbox" data-cb-index="${idx}" ${
        state === "1" ? "checked" : ""
      } />`
  );
  return html;
}

function toggleCellCheckbox(text: string, targetIndex: number): string {
  let idx = 0;
  return text.replace(TABLE_CHECKBOX_RE, (full, mark: string) => {
    if (idx++ !== targetIndex) return full;
    const nextMark = mark.toLowerCase() === "x" ? " " : "x";
    return full.replace(`[${mark}]`, `[${nextMark}]`);
  });
}

export class TableWidget extends WidgetType {
  constructor(
    readonly rawText: string,
    readonly table: ParsedMarkdownTable,
    readonly fromPos: number,
    readonly toPos: number,
    readonly isSelected: boolean
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return (
      this.rawText === other.rawText &&
      this.fromPos === other.fromPos &&
      this.toPos === other.toPos &&
      this.isSelected === other.isSelected
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = `cm-table-widget ${
      this.isSelected ? "cm-directive-selected" : ""
    }`;
    wrap.dataset.tableFrom = String(this.fromPos);
    wrap.tabIndex = -1;

    let activeRow = -1; // -1 = header, >=0 = body row
    let activeCol = 0;
    let selAnchor: { row: number; col: number } | null = null;
    let selRange: { r1: number; c1: number; r2: number; c2: number } | null = null;
    let isDraggingSelection = false;
    let dragMovedAcrossCells = false;

    const bulkWrap = document.createElement("div");
    bulkWrap.className = "cm-table-bulk-bar";
    bulkWrap.style.display = "none";

    const bulkInput = document.createElement("input");
    bulkInput.type = "text";
    bulkInput.className = "cm-table-bulk-input";
    bulkInput.placeholder = "Fill selected cells...";

    const applyBulkValue = () => {
      if (!selRange) return;
      const val = bulkInput.value;
      const next = cloneTable();
      for (let r = selRange.r1; r <= selRange.r2; r++) {
        for (let c = selRange.c1; c <= selRange.c2; c++) {
          if (r === -1) next.headers[c] = val;
          else if (next.rows[r]) next.rows[r][c] = val;
        }
      }
      bulkInput.value = "";
      clearCellSelection();
      commitTable(next);
    };

    bulkInput.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        applyBulkValue();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        clearCellSelection();
      }
    });

    const bulkApplyBtn = document.createElement("button");
    bulkApplyBtn.type = "button";
    bulkApplyBtn.className = "code-btn code-btn-run";
    bulkApplyBtn.textContent = "Fill";
    bulkApplyBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyBulkValue();
    });

    bulkWrap.appendChild(bulkInput);
    bulkWrap.appendChild(bulkApplyBtn);

    const clearCellSelection = () => {
      selRange = null;
      bulkWrap.style.display = "none";
      wrap
        .querySelectorAll(".cm-table-cell-selected")
        .forEach((el) => el.classList.remove("cm-table-cell-selected"));
    };

    const applyCellSelection = (
      a: { row: number; col: number },
      b: { row: number; col: number }
    ) => {
      const r1 = Math.min(a.row, b.row);
      const r2 = Math.max(a.row, b.row);
      const c1 = Math.min(a.col, b.col);
      const c2 = Math.max(a.col, b.col);
      selRange = { r1, c1, r2, c2 };
      let count = 0;
      wrap.querySelectorAll<HTMLElement>("[data-t-row][data-t-col]").forEach((el) => {
        const r = Number(el.dataset.tRow);
        const c = Number(el.dataset.tCol);
        const inside = r >= r1 && r <= r2 && c >= c1 && c <= c2;
        if (inside) count += 1;
        el.classList.toggle("cm-table-cell-selected", inside);
      });
      if (count > 0) {
        bulkInput.placeholder = `Fill ${count} selected cell${count > 1 ? "s" : ""}...`;
        bulkWrap.style.display = "inline-flex";
      } else {
        bulkWrap.style.display = "none";
      }
    };

    wrap.addEventListener("keydown", (ev) => {
      if (!selRange) return;
      if ((ev.target as HTMLElement).tagName === "INPUT") return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        clearCellSelection();
      } else if (ev.key === "Delete" || ev.key === "Backspace") {
        ev.preventDefault();
        const next = cloneTable();
        for (let r = selRange.r1; r <= selRange.r2; r++) {
          for (let c = selRange.c1; c <= selRange.c2; c++) {
            if (r === -1) next.headers[c] = "";
            else if (next.rows[r]) next.rows[r][c] = "";
          }
        }
        clearCellSelection();
        commitTable(next);
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c") {
        ev.preventDefault();
        const lines: string[] = [];
        for (let r = selRange.r1; r <= selRange.r2; r++) {
          const vals: string[] = [];
          for (let c = selRange.c1; c <= selRange.c2; c++) {
            vals.push(r === -1 ? (this.table.headers[c] ?? "") : (this.table.rows[r]?.[c] ?? ""));
          }
          lines.push(vals.join("\t"));
        }
        void navigator.clipboard.writeText(lines.join("\n"));
      }
    });

    const commitTable = (
      next: ParsedMarkdownTable,
      focusCell?: { row: number; col: number }
    ) => {
      const nextMd = serializeMarkdownTable(next);
      if (nextMd !== this.rawText) {
        view.dispatch({
          changes: { from: this.fromPos, to: this.toPos, insert: nextMd },
        });
      }
      if (focusCell) {
        const targetFrom = this.fromPos;
        requestAnimationFrame(() => {
          const tableRoot = view.dom.querySelector(
            `.cm-table-widget[data-table-from="${targetFrom}"]`
          );
          const sel = tableRoot?.querySelector(
            `[data-t-row="${focusCell.row}"][data-t-col="${focusCell.col}"]`
          ) as HTMLElement | null;
          sel?.dispatchEvent(new CustomEvent("atenas-edit-cell"));
        });
      }
    };

    const cloneTable = (): ParsedMarkdownTable => ({
      headers: [...this.table.headers],
      alignments: [...this.table.alignments],
      rows: this.table.rows.map((r) => [...r]),
    });

    // Toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "cm-table-toolbar";

    const mkBtn = (label: string, title: string, onClick: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "code-btn";
      b.textContent = label;
      b.title = title;
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      });
      return b;
    };

    toolbar.appendChild(
      mkBtn("+ Row", "Add row below", () => {
        const next = cloneTable();
        const cols = next.headers.length;
        const insertAt =
          activeRow >= 0 ? Math.min(next.rows.length, activeRow + 1) : next.rows.length;
        next.rows.splice(
          insertAt,
          0,
          Array.from({ length: cols }, () => "")
        );
        commitTable(next);
      })
    );

    toolbar.appendChild(
      mkBtn("+ Col", "Add column at right edge", () => {
        const next = cloneTable();
        next.headers.push(`Col ${next.headers.length + 1}`);
        next.alignments.push("left");
        for (const r of next.rows) {
          r.push("");
        }
        commitTable(next);
      })
    );

    toolbar.appendChild(
      mkBtn("← Col", "Move active column left", () => {
        if (activeCol <= 0) return;
        const next = cloneTable();
        const c = activeCol;
        [next.headers[c - 1], next.headers[c]] = [next.headers[c], next.headers[c - 1]];
        [next.alignments[c - 1], next.alignments[c]] = [
          next.alignments[c],
          next.alignments[c - 1],
        ];
        for (const r of next.rows) {
          [r[c - 1], r[c]] = [r[c], r[c - 1]];
        }
        activeCol = c - 1;
        commitTable(next);
      })
    );

    toolbar.appendChild(
      mkBtn("Col →", "Move active column right", () => {
        const next = cloneTable();
        const c = activeCol;
        if (c < 0 || c + 1 >= next.headers.length) return;
        [next.headers[c], next.headers[c + 1]] = [next.headers[c + 1], next.headers[c]];
        [next.alignments[c], next.alignments[c + 1]] = [
          next.alignments[c + 1],
          next.alignments[c],
        ];
        for (const r of next.rows) {
          [r[c], r[c + 1]] = [r[c + 1], r[c]];
        }
        activeCol = c + 1;
        commitTable(next);
      })
    );

    toolbar.appendChild(
      mkBtn("↑ Row", "Move active row up", () => {
        if (activeRow <= 0) return;
        const next = cloneTable();
        const r = activeRow;
        [next.rows[r - 1], next.rows[r]] = [next.rows[r], next.rows[r - 1]];
        activeRow = r - 1;
        commitTable(next);
      })
    );

    toolbar.appendChild(
      mkBtn("↓ Row", "Move active row down", () => {
        const next = cloneTable();
        const r = activeRow;
        if (r < 0 || r + 1 >= next.rows.length) return;
        [next.rows[r], next.rows[r + 1]] = [next.rows[r + 1], next.rows[r]];
        activeRow = r + 1;
        commitTable(next);
      })
    );

    toolbar.appendChild(
      mkBtn("⇄ Align", "Cycle column alignment (Left / Center / Right)", () => {
        const next = cloneTable();
        const order: TableAlign[] = ["left", "center", "right"];
        const cur = next.alignments[activeCol] ?? "left";
        next.alignments[activeCol] = order[(order.indexOf(cur) + 1) % order.length];
        commitTable(next);
      })
    );

    if (this.table.rows.length > 1) {
      toolbar.appendChild(
        mkBtn("− Row", "Delete active/last row", () => {
          const next = cloneTable();
          const idx = activeRow >= 0 ? activeRow : next.rows.length - 1;
          next.rows.splice(idx, 1);
          commitTable(next);
        })
      );
    }

    if (this.table.headers.length > 1) {
      toolbar.appendChild(
        mkBtn("− Col", "Delete active/last column", () => {
          const next = cloneTable();
          const idx = Math.min(activeCol, next.headers.length - 1);
          next.headers.splice(idx, 1);
          next.alignments.splice(idx, 1);
          for (const r of next.rows) {
            r.splice(idx, 1);
          }
          commitTable(next);
        })
      );
    }

    toolbar.appendChild(bulkWrap);
    wrap.appendChild(toolbar);

    const tableEl = document.createElement("table");
    tableEl.className = "cm-live-table";

    const attachCellEditor = (
      cellEl: HTMLTableCellElement,
      rowIdx: number,
      colIdx: number,
      initialVal: string
    ) => {
      cellEl.dataset.tRow = String(rowIdx);
      cellEl.dataset.tCol = String(colIdx);
      cellEl.style.textAlign = this.table.alignments[colIdx] ?? "left";
      cellEl.innerHTML = renderCellHtml(initialVal);

      const openCellInput = () => {
        if (cellEl.querySelector("input.cm-table-cell-input")) return;
        activeRow = rowIdx;
        activeCol = colIdx;

        const input = document.createElement("input");
        input.type = "text";
        input.className = "cm-table-cell-input";
        input.value = initialVal;
        input.style.textAlign = this.table.alignments[colIdx] ?? "left";

        let committed = false;
        const moveAndCommit = (
          nextRow: number,
          nextCol: number,
          appendRowIfPastEnd = false
        ) => {
          committed = true;
          const val = input.value;
          cellEl.innerHTML = renderCellHtml(val);
          const next = cloneTable();
          if (rowIdx === -1) next.headers[colIdx] = val;
          else next.rows[rowIdx][colIdx] = val;
          if (appendRowIfPastEnd && nextRow >= next.rows.length) {
            next.rows.push(Array.from({ length: next.headers.length }, () => ""));
          }
          const clampedRow = Math.max(-1, Math.min(next.rows.length - 1, nextRow));
          const clampedCol = Math.max(0, Math.min(next.headers.length - 1, nextCol));
          commitTable(next, { row: clampedRow, col: clampedCol });
        };

        const finish = (save: boolean) => {
          if (committed) return;
          committed = true;
          const val = input.value;
          if (save && val !== initialVal) {
            cellEl.innerHTML = renderCellHtml(val);
            const next = cloneTable();
            if (rowIdx === -1) next.headers[colIdx] = val;
            else next.rows[rowIdx][colIdx] = val;
            commitTable(next);
          } else {
            cellEl.innerHTML = renderCellHtml(initialVal);
          }
        };

        input.addEventListener("blur", () => finish(true));
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            finish(false);
          } else if (ev.key === "Enter") {
            ev.preventDefault();
            moveAndCommit(rowIdx + 1, colIdx, true);
          } else if (ev.key === "ArrowUp") {
            if (rowIdx > -1) {
              ev.preventDefault();
              moveAndCommit(rowIdx - 1, colIdx, false);
            }
          } else if (ev.key === "ArrowDown") {
            if (rowIdx + 1 < this.table.rows.length) {
              ev.preventDefault();
              moveAndCommit(rowIdx + 1, colIdx, false);
            }
          } else if (ev.key === "ArrowLeft") {
            if (
              input.selectionStart === 0 &&
              input.selectionEnd === 0 &&
              colIdx > 0
            ) {
              ev.preventDefault();
              moveAndCommit(rowIdx, colIdx - 1, false);
            }
          } else if (ev.key === "ArrowRight") {
            if (
              input.selectionStart === input.value.length &&
              input.selectionEnd === input.value.length &&
              colIdx + 1 < this.table.headers.length
            ) {
              ev.preventDefault();
              moveAndCommit(rowIdx, colIdx + 1, false);
            }
          } else if (ev.key === "Tab") {
            ev.preventDefault();
            const totalCols = this.table.headers.length;
            let nextRow = rowIdx;
            let nextCol = ev.shiftKey ? colIdx - 1 : colIdx + 1;
            if (nextCol >= totalCols) {
              nextCol = 0;
              nextRow += 1;
            } else if (nextCol < 0) {
              nextRow -= 1;
              if (nextRow < -1) {
                nextRow = -1;
                nextCol = 0;
              } else {
                nextCol = totalCols - 1;
              }
            }
            moveAndCommit(nextRow, nextCol, !ev.shiftKey);
          }
        });

        cellEl.innerHTML = "";
        cellEl.appendChild(input);
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      };

      cellEl.addEventListener("atenas-edit-cell", () => openCellInput());

      cellEl.addEventListener("mouseenter", () => {
        if (isDraggingSelection && selAnchor) {
          if (selAnchor.row !== rowIdx || selAnchor.col !== colIdx) {
            dragMovedAcrossCells = true;
          }
          applyCellSelection(selAnchor, { row: rowIdx, col: colIdx });
        }
      });

      cellEl.addEventListener("mousedown", (e) => {
        const targetEl = e.target as HTMLElement;
        if (targetEl.classList.contains("cm-table-checkbox")) {
          e.preventDefault();
          e.stopPropagation();
          const cbIdx = Number(targetEl.dataset.cbIndex ?? "0");
          const toggled = toggleCellCheckbox(initialVal, cbIdx);
          if (toggled !== initialVal) {
            const next = cloneTable();
            if (rowIdx === -1) next.headers[colIdx] = toggled;
            else next.rows[rowIdx][colIdx] = toggled;
            commitTable(next);
          }
          return;
        }
        if (targetEl.tagName === "INPUT") return;
        e.preventDefault();
        e.stopPropagation();

        // Shift+Click multi-cell range selection
        if (e.shiftKey && selAnchor) {
          applyCellSelection(selAnchor, { row: rowIdx, col: colIdx });
          wrap.focus();
          return;
        }

        clearCellSelection();
        selAnchor = { row: rowIdx, col: colIdx };
        activeRow = rowIdx;
        activeCol = colIdx;
        isDraggingSelection = true;
        dragMovedAcrossCells = false;

        const stopDrag = () => {
          isDraggingSelection = false;
          window.removeEventListener("mouseup", stopDrag);
          if (dragMovedAcrossCells && selRange) {
            wrap.focus();
          } else {
            clearCellSelection();
            openCellInput();
          }
        };
        window.addEventListener("mouseup", stopDrag);
      });
    };

    const colLabel = (idx: number) => {
      let n = idx;
      let s = "";
      while (n >= 0) {
        s = String.fromCharCode(65 + (n % 26)) + s;
        n = Math.floor(n / 26) - 1;
      }
      return s;
    };

    const thead = document.createElement("thead");

    // Column-selector header bar (click to select entire column; corner selects entire table)
    const selColTr = document.createElement("tr");
    selColTr.className = "cm-table-sel-row";
    const cornerTh = document.createElement("th");
    cornerTh.className = "cm-table-gutter cm-table-corner";
    cornerTh.textContent = "⊞";
    cornerTh.title = "Select entire table";
    cornerTh.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyCellSelection(
        { row: -1, col: 0 },
        { row: this.table.rows.length - 1, col: this.table.headers.length - 1 }
      );
      wrap.focus();
    });
    selColTr.appendChild(cornerTh);

    this.table.headers.forEach((_, cIdx) => {
      const colTh = document.createElement("th");
      colTh.className = "cm-table-col-sel";
      colTh.textContent = colLabel(cIdx);
      colTh.title = `Click to select column ${colLabel(cIdx)} (Shift+Click to extend)`;
      colTh.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        activeCol = cIdx;
        if (e.shiftKey && selAnchor) {
          applyCellSelection(
            { row: -1, col: selAnchor.col },
            { row: this.table.rows.length - 1, col: cIdx }
          );
        } else {
          selAnchor = { row: -1, col: cIdx };
          applyCellSelection(
            { row: -1, col: cIdx },
            { row: this.table.rows.length - 1, col: cIdx }
          );
        }
        wrap.focus();
      });
      selColTr.appendChild(colTh);
    });
    thead.appendChild(selColTr);

    const headTr = document.createElement("tr");
    const headRowGutter = document.createElement("th");
    headRowGutter.className = "cm-table-gutter";
    headRowGutter.textContent = "H";
    headRowGutter.title = "Select header row";
    headRowGutter.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      activeRow = -1;
      selAnchor = { row: -1, col: 0 };
      applyCellSelection(
        { row: -1, col: 0 },
        { row: -1, col: this.table.headers.length - 1 }
      );
      wrap.focus();
    });
    headTr.appendChild(headRowGutter);

    this.table.headers.forEach((h, cIdx) => {
      const th = document.createElement("th");
      attachCellEditor(th, -1, cIdx, h);
      headTr.appendChild(th);
    });
    thead.appendChild(headTr);
    tableEl.appendChild(thead);

    const tbody = document.createElement("tbody");
    this.table.rows.forEach((row, rIdx) => {
      const tr = document.createElement("tr");
      const rowGutter = document.createElement("td");
      rowGutter.className = "cm-table-gutter";
      rowGutter.textContent = String(rIdx + 1);
      rowGutter.title = `Click to select row ${rIdx + 1} (Shift+Click to extend)`;
      rowGutter.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        activeRow = rIdx;
        if (e.shiftKey && selAnchor) {
          applyCellSelection(
            { row: selAnchor.row, col: 0 },
            { row: rIdx, col: this.table.headers.length - 1 }
          );
        } else {
          selAnchor = { row: rIdx, col: 0 };
          applyCellSelection(
            { row: rIdx, col: 0 },
            { row: rIdx, col: this.table.headers.length - 1 }
          );
        }
        wrap.focus();
      });
      tr.appendChild(rowGutter);

      row.forEach((cell, cIdx) => {
        const td = document.createElement("td");
        attachCellEditor(td, rIdx, cIdx, cell);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    tableEl.appendChild(tbody);

    wrap.appendChild(tableEl);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
