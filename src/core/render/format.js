/**
 * Width-aware text helpers. All pure, all unit-tested. "width" is the character
 * count of the paper column (48 for 80mm Font A, 32 for 58mm).
 *
 * Every helper is TOTAL: for any input — a misconfigured width, NaN, a negative,
 * or double-width math that floors to 0 — it returns rather than hanging or
 * throwing. A rendering primitive must never be able to take down the process.
 */

/** Coerce any input into a usable column count: a FINITE integer >= 1. */
const columns = (width) => {
  const n = Math.floor(Number(width));
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

/** Repeat a char to fill the width (e.g. a divider line). Width < 1 -> empty. */
export const rule = (width, ch = '-') => {
  const n = Math.floor(Number(width));
  return ch.repeat(Number.isFinite(n) && n > 0 ? n : 0);
};

/** Hard-wrap text to width, breaking long words that don't fit. */
export function wrap(text, width) {
  const w = columns(width);
  const out = [];
  for (const rawLine of String(text).split('\n')) {
    let line = '';
    let emitted = false;
    for (const word of rawLine.split(/\s+/).filter(Boolean)) {
      if (word.length > w) {
        // Word longer than the column: flush, then hard-slice it.
        if (line) { out.push(line); line = ''; emitted = true; }
        for (let i = 0; i < word.length; i += w) { out.push(word.slice(i, i + w)); emitted = true; }
        continue;
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= w) line += ' ' + word;
      else { out.push(line); line = word; emitted = true; }
    }
    // Push the trailing partial line; also push an empty line only when this
    // rawLine produced nothing at all (preserves intentional blank lines).
    if (line !== '' || !emitted) out.push(line);
  }
  return out;
}

/** Center a single line within width (no-op if it doesn't fit). */
export function center(text, width) {
  const w = columns(width);
  const s = String(text);
  if (s.length >= w) return s;
  const pad = Math.floor((w - s.length) / 2);
  return ' '.repeat(pad) + s;
}

/**
 * Two-column row: label on the left, value flush right. If the label is too long
 * it wraps; the value stays on the LAST line, right-aligned. Returns >=1 lines.
 */
export function leftRight(left, right, width) {
  const w = columns(width);
  const value = String(right ?? '');
  const labelWidth = Math.max(1, w - value.length - 1);
  const lines = wrap(String(left ?? ''), labelWidth);
  if (lines.length === 0) lines.push('');
  const last = lines[lines.length - 1];
  const gap = Math.max(1, w - last.length - value.length);
  lines[lines.length - 1] = last + ' '.repeat(gap) + value;
  return lines;
}

/** Format money with fixed 2 decimals and optional currency prefix. */
export function money(amount, currency = '') {
  const n = Number.isFinite(amount) ? amount : 0;
  const s = n.toFixed(2);
  return currency ? `${currency} ${s}` : s;
}

/**
 * The item table — `Item | Qty | Rate | Amount`, the layout of a Nepali tax
 * invoice (VAT Rules Schedule 5; snackk docs/INVOICE_FORMAT.md). The paper width
 * decides the shape, so it lives here (encoder-side) and never in a layout:
 *
 *   wide (80mm, >= ITEM_TABLE_MIN_WIDTH cols) — the browser invoice's four
 *     columns, number cells right-aligned, a long name wrapping in its own column;
 *   narrow (58mm) — `2x Name ......... Amount` with `   @ Rate` beneath, because
 *     four columns can't fit 32 characters legibly.
 *
 * A row whose cells don't fit their columns (a huge amount) falls back to the
 * narrow shape for THAT row only — it never truncates a figure. Both encoders
 * (ESC/POS and the text preview) render through these, so paper and preview
 * cannot disagree.
 */
export const ITEM_TABLE_MIN_WIDTH = 40;

// Fixed column widths for the wide table: "999", "Rs 99999.99", "Rs 999999.99".
const QTY_W = 3;
const RATE_W = 11;
const AMOUNT_W = 12;
const MIN_NAME_W = 8;

const padLeft = (s, w) => ' '.repeat(Math.max(0, w - s.length)) + s;
const padRight = (s, w) => s + ' '.repeat(Math.max(0, w - s.length));

/** The name column's width at `w` total columns (<= 0 when the table can't fit). */
const nameWidth = (w) => w - QTY_W - RATE_W - AMOUNT_W - 3;

/**
 * One item as printed lines.
 * @param {{name:string, qty:string, rate:string, amount:string}} item  display strings
 * @param {number} width
 * @returns {string[]}
 */
export function itemLines(item, width) {
  const w = columns(width);
  const name = String(item.name ?? '');
  const qty = String(item.qty ?? '');
  const rate = String(item.rate ?? '');
  const amount = String(item.amount ?? '');
  const nw = nameWidth(w);
  const fits = w >= ITEM_TABLE_MIN_WIDTH && nw >= MIN_NAME_W
    && qty.length <= QTY_W && rate.length <= RATE_W && amount.length <= AMOUNT_W;

  if (!fits) {
    // `wrap` collapses leading whitespace, so the indent is kept by hand whenever
    // the rate line fits (it always does at 32 cols; wrap is the total fallback).
    const rateLine = `   @ ${rate}`;
    return [...leftRight(`${qty}x ${name}`, amount, w), ...(rateLine.length <= w ? [rateLine] : wrap(rateLine, w))];
  }
  const nameLines = wrap(name, nw);
  if (nameLines.length === 0) nameLines.push('');
  const figures = ` ${padLeft(qty, QTY_W)} ${padLeft(rate, RATE_W)} ${padLeft(amount, AMOUNT_W)}`;
  return nameLines.map((l, i) => (i === 0 ? padRight(l, nw) + figures : l));
}

/**
 * The item table's header row, in the same shape `itemLines` uses at this width.
 * @param {number} width
 * @returns {string[]}
 */
export function itemHeader(width) {
  const w = columns(width);
  const nw = nameWidth(w);
  if (w < ITEM_TABLE_MIN_WIDTH || nw < MIN_NAME_W) return leftRight('Item', 'Amount', w);
  return [`${padRight('Item', nw)} ${padLeft('Qty', QTY_W)} ${padLeft('Rate', RATE_W)} ${padLeft('Amount', AMOUNT_W)}`];
}

/**
 * Typographic characters an upstream writes (snackk's "Paid — Cash", "CANCELLED —
 * reason", curly quotes, "रू") → their plain look-alikes. Thermal code pages have
 * none of them, and encoding one raw is worse than a missing glyph: latin1 keeps
 * only the low byte, so "—" (U+2014) reaches the printer as 0x14 — a CONTROL
 * byte in the middle of the receipt.
 */
const FOLDS = [
  [/रू/g, 'Rs'],
  [/₹/g, 'Rs'],
  [/[‐-―−]/g, '-'],
  [/[‘’‚′]/g, "'"],
  [/[“”„″]/g, '"'],
  [/…/g, '...'],
  [/•/g, '*'],
  [/[   ]/g, ' '],
];

/** Highest code point each single-byte encoding can carry; others pass through. */
const MAX_CODE = { latin1: 0xff, binary: 0xff, ascii: 0x7f };

/**
 * Make one string safe to put on paper in `encoding`: fold typography, drop
 * control characters (the layout owns line breaks — a stray ESC/GS in a dish
 * name must never reach the printer as a command), and replace what the code
 * page can't carry with "?" instead of a wrong byte. Done BEFORE wrapping so
 * column math sees the printed characters. Total and pure.
 * @param {string} s
 * @param {string} [encoding]
 */
export function printable(s, encoding = 'latin1') {
  let out = String(s ?? '');
  for (const [re, to] of FOLDS) out = out.replace(re, to);
  out = out.replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => (c === '\n' ? c : c === '\t' ? ' ' : ''));
  const max = MAX_CODE[encoding];
  return max === undefined ? out : out.replace(/[\s\S]/gu, (c) => (c.codePointAt(0) > max ? '?' : c));
}

/**
 * A Doc op with every printed string made `printable` — what both encoders
 * (ESC/POS and the text preview) consume, so the preview shows the paper.
 * @param {import('./doc.js').Op} op
 * @param {string} [encoding]
 */
export function printableOp(op, encoding) {
  const p = (s) => printable(s, encoding);
  switch (op.t) {
    case 'text': return { ...op, v: p(op.v) };
    case 'row': return { ...op, left: p(op.left), right: p(op.right) };
    case 'item': return { ...op, name: p(op.name), qty: p(op.qty), rate: p(op.rate), amount: p(op.amount) };
    default: return op;
  }
}
