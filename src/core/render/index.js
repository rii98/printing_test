/**
 * renderTicket — Ticket -> Doc, choosing the layout. A voided ticket always
 * renders a VOID slip regardless of station. Otherwise the station's default doc
 * kind (kot/bot/bill) picks the layout. A station ticket carrying snackk's own
 * slip (`slip`) or a bill carrying its document (`receipt`) prints it verbatim.
 */
import { STATION_DOC } from '../domain.js';
import { kitchenTicket } from './layouts/kitchen.js';
import { billReceipt } from './layouts/bill.js';
import { voidSlip } from './layouts/void.js';
import { printedReceipt } from './layouts/receipt.js';
import { stationSlip } from './layouts/slip.js';

/**
 * @param {import('../domain.js').Ticket} ticket
 * @param {{docKind?:import('../domain.js').DocKind, branding?:{shopName?:string,shopLines?:string[]}}} [opts]
 * @returns {import('./doc.js').Doc}
 */
export function renderTicket(ticket, opts = {}) {
  // A station slip snackk laid out itself — KOT/BOT, VOID or pull chit — prints
  // exactly that; the layouts below are the fallback for an upstream without one.
  // It wins over a printer's `docKind` override: snackk already chose the banner.
  if (ticket.slip) return stationSlip(ticket.slip);
  if (ticket.voided) return voidSlip(ticket);
  const kind = opts.docKind ?? STATION_DOC[ticket.station] ?? 'kot';
  switch (kind) {
    // A bill snackk laid out itself prints exactly that — the same document its
    // browser prints. The field-by-field layout is only for an upstream that
    // doesn't send one (an older snackk, the HTTP inbound).
    case 'bill': return ticket.receipt ? printedReceipt(ticket.receipt) : billReceipt(ticket, opts.branding);
    case 'bot': return kitchenTicket(ticket, { banner: 'BAR ORDER' });
    case 'kot':
    default: return kitchenTicket(ticket, { banner: 'KITCHEN ORDER' });
  }
}
