/**
 * A station slip snackk laid out itself (`ticket.slip`) → Doc: the KOT/BOT, the
 * whole-ticket VOID slip and the partial-void pull chit (snackk
 * server/domain/stationSlip.ts). Printed VERBATIM: every banner, row and line is
 * snackk's, in the order given, so changing what a cook reads is a snackk change,
 * never an agent release. Only how it looks on paper lives here — big scannable
 * dish names, add-ons and the note indented, a cancellation printed louder.
 *
 *   [owner's name line] → banner (double width when `alert`) → meta rows → items (+ add-ons, note)
 *   → notes (a void's reason) → cut
 *
 * @typedef {{
 *   headerLines:string[], banner:string, alert:boolean,
 *   meta:{label:string, value:string, strong?:boolean}[],
 *   items:{qty:number, name:string, modifiers:string[], note:string|null}[],
 *   notes:string[],
 * }} SlipDocument
 */
import { DocBuilder } from '../doc.js';

/**
 * @param {SlipDocument} d
 * @returns {import('../doc.js').Doc}
 */
export function stationSlip(d) {
  const b = new DocBuilder();
  b.align('center');
  // The restaurant's name line, when the owner turned it on.
  for (const l of d.headerLines) b.text(l, { bold: true });
  b.text(d.banner, { bold: true, doubleH: true, doubleW: d.alert });
  b.rule('=');

  b.align('left');
  for (const r of d.meta) b.row(r.label, r.value, r.strong ? { bold: true } : undefined);
  b.rule('-');

  for (const it of d.items) {
    // Big, scannable: "2x  Chicken Momo"
    b.text(`${it.qty}x  ${it.name}`, { bold: true, doubleH: true });
    for (const m of it.modifiers) b.text(`     - ${m}`);
    if (it.note) b.text(`     * ${it.note}`);
  }
  b.rule('-');

  if (d.notes.length) {
    b.align('center');
    for (const n of d.notes) b.text(n);
  }
  b.feed(1).cut();
  return b.build();
}
