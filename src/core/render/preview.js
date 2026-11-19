/**
 * Doc -> plain text. This is the secret weapon: render any receipt to the
 * terminal with no printer attached. Used by `bin/preview.js` and by tests, so
 * layouts are verified as human-readable strings, not opaque bytes.
 *
 * @param {import('./doc.js').Doc} doc
 * @param {{width?:number, encoding?:string}} [opts]  encoding: the printer's, so the
 *   preview shows the characters the paper will (default latin1, as configured).
 * @returns {string}
 */
import { rule, wrap, center, leftRight, itemLines, itemHeader, printableOp } from './format.js';

export function toText(doc, { width = 48, encoding = 'latin1' } = {}) {
  const lines = [];
  let align = 'left';
  const put = (s) => {
    if (align === 'center') lines.push(center(s, width));
    else if (align === 'right') lines.push(' '.repeat(Math.max(0, width - s.length)) + s);
    else lines.push(s);
  };
  const cols = (s) => (s?.doubleW ? Math.floor(width / 2) : width);
  const mark = (s, style) => (style?.bold || style?.doubleH || style?.doubleW ? s.toUpperCase() : s);

  for (const raw of doc) {
    const op = printableOp(raw, encoding);
    switch (op.t) {
      case 'align': align = op.v; break;
      case 'text': for (const l of wrap(op.v, cols(op.s))) put(mark(l, op.s)); break;
      case 'rule': put(rule(width, op.ch || '-')); break;
      case 'row': for (const l of leftRight(op.left, op.right, cols(op.s))) put(mark(l, op.s)); break;
      case 'feed': for (let i = 0; i < (op.n ?? 1); i++) lines.push(''); break;
      case 'qr': put(`[QR: ${op.v}]`); break;
      case 'cut': lines.push('════════════ ✂ CUT ════════════'.slice(0, width)); break;
      case 'drawer': lines.push('[cash drawer kick]'); break;
      case 'item': for (const l of itemLines(op, width)) put(l); break;
      case 'itemHead': for (const l of itemHeader(width)) put(l); break;
    }
  }
  return lines.join('\n');
}
