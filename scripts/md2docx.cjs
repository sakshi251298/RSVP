/**
 * Markdown to .docx, for the two requirement documents at the repo root.
 *
 * The .docx copies are generated output: edit the markdown and run this, never
 * the Word file. It lives here rather than in a temp directory because it has
 * been written from scratch twice already after a scratchpad was cleared.
 *
 *   node scripts/md2docx.cjs <input.md> <output.docx>
 *
 * Needs the `docx` package, which is installed globally on this machine rather
 * than as a project dependency — the app does not use it, and only these two
 * documents do. If `require("docx")` fails: npm i -g docx, or set NODE_PATH to
 * the global node_modules.
 */
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell,
  WidthType, ShadingType, BorderStyle, AlignmentType, LevelFormat, PageOrientation,
} = require("docx");

const CONTENT_W = 9360; // US Letter 12240 minus 1440 margins each side, in DXA
const ACCENT = "1F3864";
const HEADER_FILL = "DCE6F1";
const RULE = "BFBFBF";

/**
 * Inline markdown to runs. Code spans are matched first so `**` inside them is
 * left alone, and emphasis recurses so nested markers — a `code` span inside
 * **bold** — are stripped rather than printed literally.
 */
function inline(text, base = {}) {
  const runs = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]*\))/g;
  let last = 0, m;
  const lit = (t) => { if (t) runs.push(new TextRun({ text: t, ...base })); };
  while ((m = re.exec(text)) !== null) {
    lit(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("`")) {
      runs.push(new TextRun({ text: tok.slice(1, -1), ...base, font: "Consolas", size: 19 }));
    } else if (tok.startsWith("**")) {
      runs.push(...inline(tok.slice(2, -2), { ...base, bold: true }));
    } else if (tok.startsWith("~~")) {
      runs.push(...inline(tok.slice(2, -2), { ...base, strike: true, color: "808080" }));
    } else if (tok.startsWith("[")) {
      runs.push(...inline(tok.slice(1, tok.indexOf("]")), base)); // link text only
    } else {
      runs.push(...inline(tok.slice(1, -1), { ...base, italics: true }));
    }
    last = m.index + tok.length;
  }
  lit(text.slice(last));
  return runs.length ? runs : [new TextRun({ text: "", ...base })];
}

const splitRow = (line) =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

function buildTable(rows) {
  const header = splitRow(rows[0]);
  const body = rows.slice(2).map(splitRow);
  const nCols = header.length;

  // Weight each column by its longest cell, clamped, then normalise to the
  // content width. Column widths must sum exactly, or Google Docs mangles it.
  const weights = [];
  for (let c = 0; c < nCols; c++) {
    let max = (header[c] || "").length;
    for (const r of body) max = Math.max(max, (r[c] || "").length);
    weights.push(Math.min(Math.max(max, 6), 60));
  }
  const total = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => Math.max(700, Math.round((w / total) * CONTENT_W)));
  widths[widths.length - 1] += CONTENT_W - widths.reduce((a, b) => a + b, 0);

  const cell = (text, isHeader, i) =>
    new TableCell({
      width: { size: widths[i], type: WidthType.DXA },
      shading: isHeader ? { type: ShadingType.CLEAR, fill: HEADER_FILL, color: "auto" } : undefined,
      margins: { top: 60, bottom: 60, left: 110, right: 110 },
      children: [
        new Paragraph({
          spacing: { before: 20, after: 20 },
          children: inline(text, isHeader ? { bold: true } : {}),
        }),
      ],
    });

  return new Table({
    columnWidths: widths,
    width: { size: CONTENT_W, type: WidthType.DXA },
    rows: [
      new TableRow({ tableHeader: true, children: header.map((t, i) => cell(t, true, i)) }),
      ...body.map((r) => new TableRow({
        children: Array.from({ length: nCols }, (_, i) => cell(r[i] || "", false, i)),
      })),
    ],
  });
}

function convert(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let i = 0;
  let seenTitle = false;

  while (i < lines.length) {
    const t = lines[i].trim();
    if (!t) { i++; continue; }

    if (/^---+$/.test(t)) {
      out.push(new Paragraph({
        spacing: { before: 160, after: 160 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: RULE } },
      }));
      i++; continue;
    }

    if (t.startsWith("|") && /^\|[\s:|-]+\|$/.test((lines[i + 1] || "").trim())) {
      const block = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) block.push(lines[i++]);
      out.push(buildTable(block));
      out.push(new Paragraph({ text: "", spacing: { after: 120 } }));
      continue;
    }

    const h = t.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const depth = h[1].length;
      if (depth === 1 && !seenTitle) {
        seenTitle = true;
        out.push(new Paragraph({
          spacing: { after: 240 },
          children: [new TextRun({ text: h[2], bold: true, size: 40, color: ACCENT })],
        }));
      } else {
        const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2,
                       HeadingLevel.HEADING_3, HeadingLevel.HEADING_4][depth - 1];
        out.push(new Paragraph({
          heading: level,
          spacing: { before: depth <= 2 ? 300 : 220, after: 120 },
          keepNext: true,
          children: inline(h[2]),
        }));
      }
      i++; continue;
    }

    const b = t.match(/^[-*]\s+(.*)$/);
    if (b) {
      out.push(new Paragraph({
        numbering: { reference: "bullets", level: 0 },
        spacing: { before: 40, after: 40 },
        children: inline(b[1]),
      }));
      i++; continue;
    }

    // A numbered item keeps its source number as literal text. Word's own
    // numbering would renumber on an insert, and these documents are reviewed
    // by number — "story 34" has to stay story 34.
    const n = t.match(/^(\d+)\.\s+(.*)$/);
    if (n) {
      out.push(new Paragraph({
        spacing: { before: 40, after: 40 },
        indent: { left: 460, hanging: 460 },
        children: [new TextRun({ text: n[1] + ".", bold: true }),
                   new TextRun({ text: "\t" }), ...inline(n[2])],
      }));
      i++; continue;
    }

    if (t.startsWith("> ")) {
      out.push(new Paragraph({
        indent: { left: 360 },
        spacing: { before: 60, after: 60 },
        border: { left: { style: BorderStyle.SINGLE, size: 12, color: ACCENT, space: 8 } },
        children: inline(t.slice(2), { italics: true }),
      }));
      i++; continue;
    }

    out.push(new Paragraph({ spacing: { before: 60, after: 120 }, children: inline(t) }));
    i++;
  }
  return out;
}

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/md2docx.cjs <input.md> <output.docx>");
  process.exit(1);
}

const doc = new Document({
  creator: "RSVP project",
  title: path.basename(output, ".docx"),
  numbering: {
    config: [{
      reference: "bullets",
      levels: [
        { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 460, hanging: 260 } } } },
        { level: 1, format: LevelFormat.BULLET, text: "◦", alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 920, hanging: 260 } } } },
      ],
    }],
  },
  styles: {
    default: {
      document: { run: { font: "Calibri", size: 21 }, paragraph: { spacing: { line: 276 } } },
      heading1: { run: { font: "Calibri", size: 30, bold: true, color: ACCENT } },
      heading2: { run: { font: "Calibri", size: 25, bold: true, color: ACCENT } },
      heading3: { run: { font: "Calibri", size: 22, bold: true, color: "2E5496" } },
      heading4: { run: { font: "Calibri", size: 21, bold: true, italics: true, color: "2E5496" } },
    },
  },
  sections: [{
    properties: {
      page: {
        size: { width: 12240, height: 15840, orientation: PageOrientation.PORTRAIT },
        margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
      },
    },
    children: convert(fs.readFileSync(input, "utf8")),
  }],
});

Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(output, buf);
  console.log(`wrote ${output} (${buf.length} bytes)`);
});
