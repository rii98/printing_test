/**
 * A printed document snackk laid out itself (its `receipt` field) → Doc. The
 * receipt-printer twin of snackk's browser template (src/console/billing/
 * printHtml.ts `renderPrintHtml`): the same sections in the same order, so the
 * thermal copy and the browser copy of one bill read the same.
 *
 * This layout decides NOTHING about content — every heading, label, figure and
 * footer is snackk's, printed verbatim, in the order given. That is the point:
 * adding, removing or rewording a line on the bill is a snackk change, never an
 * agent release. Only how a section looks on paper (bold, rules, alignment) and
 * how it fits the paper width (the encoder) live here.
 *
 *   issuer name / address / PAN → owner's header lines → heading → [copy label] → [banner]
 *   → meta rows → Item | Qty | Rate | Amount (+ add-ons) → totals (Total ruled,
 *   bold) → Paid rows → notes → footer → cut
 *
 * @typedef {{label:string, value:string}} Row
 * @typedef {{
 *   issuer:{name:string, address:string|null, pan:string|null},
 *   headerLines:string[],
 *   heading:string, copyLabel:string|null, banner:string|null,
 *   meta:Row[],
 *   lines:{qty:number, name:string, modifiers:string|null, rate:string, amount:string}[],
 *   totals:(Row & {strong?:boolean})[],
 *   payments:Row[], notes:string[], footer:string[],
 * }} PrintedDocument
 */
import { DocBuilder } from '../doc.js';

/**
 * @param {PrintedDocument} d
 * @returns {import('../doc.js').Doc}
 */
export function printedReceipt(d) {
  const b = new DocBuilder();

  b.align('center');
  if (!d.heading.startsWith('PROVISIONAL')) {   // pre-bill: no restaurant details
    b.text(d.issuer.name, { bold: true, doubleH: true });
    if (d.issuer.address) b.text(d.issuer.address);
    if (d.issuer.pan) b.text(`PAN ${d.issuer.pan}`);
    for (const l of d.headerLines) b.text(l);
    b.feed(1);
  }
  b.text(d.heading, { bold: true });
  if (d.copyLabel) b.text(d.copyLabel, { bold: true });
  if (d.banner) b.rule('*').text(d.banner, { bold: true }).rule('*');

  b.align('left');
  for (const r of d.meta) b.row(r.label, r.value);
  b.rule('=');

  b.itemHead();
  for (const l of d.lines) {
    b.item(l.name, l.qty, l.rate, l.amount);
    if (l.modifiers) b.text(`   - ${l.modifiers}`);
  }
  b.rule('-');

  for (const r of d.totals) {
    if (r.strong) b.rule('-').row(r.label, r.value, { bold: true });
    else b.row(r.label, r.value);
  }
  for (const r of d.payments) b.row(r.label, r.value);

  if (d.notes.length) {
    b.feed(1).align('center');
    for (const n of d.notes) b.text(n);
  }
  if (d.footer.length) {
    b.feed(1).align('center');
    for (const f of d.footer) b.text(f);
  }
  b.feed(1).cut();
  return b.build();
}
