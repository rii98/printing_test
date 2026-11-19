/**
 * snackk → neutral Ticket translation. The ONE place this agent knows snackk's
 * wire shapes; everything downstream depends only on our own `Ticket`
 * (src/core/domain.js), so a change to snackk's DTO stops here.
 *
 * Pure and side-effect free — the SSE subscriber (src/inbound/snackk/subscribe.js)
 * decides WHICH events to forward; these functions only translate and decide the
 * print MOMENT. Bill mapping lives in Slice B (needs a trusted-breakdown layout).
 *
 * Shapes mirrored from snackk:
 *   OrderTicketDto  server/validators/orders.ts
 *   ORDER_STATES / stationBoardStates()  server/domain/orderState.ts
 *   preBillPrintDto  server/validators/billing.ts (the `prebill.print` event)
 */

import { ValidationError } from '../../core/domain.js';

/**
 * The state at which a ticket first appears on its station board — the moment to
 * print a KOT/BOT. A ticket enters the board exactly once in its life:
 *   • direct         — fired straight to the station as `received`.
 *   • waiter_confirm — held in the waiter queue as `received`, reaching the
 *                      station only when a waiter advances it to `confirmed`.
 * So printing on this single state (backed by the id@revision idempotency store)
 * is exactly-once, and never fires early for a still-unconfirmed order. Later
 * states (preparing/ready) are transitions a human made AFTER the slip printed;
 * a recall never returns a ticket to the fire state, so it can't re-fire.
 * @param {'direct'|'waiter_confirm'} routingMode
 * @returns {'received'|'confirmed'}
 */
export function fireState(routingMode) {
  return routingMode === 'waiter_confirm' ? 'confirmed' : 'received';
}

/**
 * Should this ticket event print a KOT/BOT now? True only on the fire state, so
 * a ticket the agent first observes mid-life (it connected late, or a bump
 * arrived) is NOT printed — that slip already came out, or a human owns it.
 * @param {{state:string}} dto
 * @param {'direct'|'waiter_confirm'} routingMode
 */
export function isPrintFire(dto, routingMode) {
  return dto.state === fireState(routingMode);
}

/** A whole-ticket cancellation — print a VOID slip so the station pulls the dish. */
export function isVoid(dto) {
  return dto.state === 'void';
}

/**
 * Inline dish + portion, exactly as snackk's KDS reads it: `Chicken Chilli (Full)`.
 * The portion is part of the dish name on a ticket, never a modifier line
 * (snackk variantLabel, docs §3.2).
 */
function lineName(line) {
  return line.variantName ? `${line.itemName} (${line.variantName})` : line.itemName;
}

/**
 * The table's display name — the zone qualifies the label when there is one.
 * snackk enforces one label per zone, so "Koshi" can exist in two zones; showing
 * "Koshi · Garden" vs "Koshi · Patio" keeps the two slips apart on the pass. The
 * neutral Ticket.table is a display string, so composing here means every layout
 * (KOT/BOT, VOID, pull chit) reads the same identity with no layout change.
 */
function tableDisplay(label, zone) {
  const z = typeof zone === 'string' && zone.trim() ? zone.trim() : null;
  return z ? `${label} · ${z}` : label;
}

/** OrderTicketDto lines → neutral TicketItems. Modifiers become plain names
 *  (a KOT/BOT shows WHAT to make, never the price of a modifier). */
function mapItems(lines) {
  return (Array.isArray(lines) ? lines : []).map((l) => ({
    name: lineName(l),
    qty: l.quantity,
    modifiers: Array.isArray(l.modifiers) && l.modifiers.length
      ? l.modifiers.map((m) => m.name)
      : undefined,
    note: l.note ?? undefined,
  }));
}

/**
 * snackk OrderTicketDto → our neutral Ticket (KOT/BOT or a VOID slip).
 *
 * `revision` is always 0: snackk never adds lines to an existing ticket — a new
 * round is a new order with a new id — so a ticket prints once and any later
 * state change is dropped as a duplicate on the id@0 key. A void is emitted with
 * `voided:true`, whose idempotency key is DISTINCT (`id@0:void`), so the VOID
 * slip prints even though the original KOT already did.
 *
 * `station` passes straight through (`kitchen`→KOT, `bar`→BOT); the agent's
 * printer registry maps each station to a device.
 * @param {import('./types').OrderTicketDto} dto
 * @returns {import('../../core/domain.js').Ticket}
 */
export function orderTicketToTicket(dto) {
  const voided = dto.state === 'void';
  const ticket = {
    id: dto.orderId,
    revision: 0,
    number: dto.ticketNumber,
    station: dto.station,
    table: tableDisplay(dto.tableLabel, dto.tableZone),
    placedAt: dto.placedAt,
    items: mapItems(dto.lines),
    voided,
  };
  if (voided && dto.voidReason) ticket.voidReason = dto.voidReason;
  // Who took the order (snackk `waiterName`, null for a guest order fired direct,
  // absent from an older server): the KOT/BOT prints it, or omits the row.
  if (dto.waiterName) ticket.server = dto.waiterName;
  // The slip snackk laid out (KOT/BOT, or the VOID slip once voided). Printed
  // verbatim when present; the fields above are the fallback for an older snackk.
  // Validated (all or nothing) by normalizeTicket.
  if (dto.slip) ticket.slip = dto.slip;
  return ticket;
}

/**
 * Decide what to do with one order event, given the live config and the set of
 * orderIds this agent has already KOT/BOT-printed this run. Pure — the subscriber
 * calls it and acts on the result, so the whole policy is unit-testable without a
 * socket:
 *   • KDS-only delivery      → skip (the boards handle it).
 *   • a void of a ticket we   → print a VOID slip (pull the dish).
 *     already printed
 *   • a void we never printed → skip (no slip ever came out; a void is noise).
 *   • the fire state          → print the KOT/BOT.
 *   • anything else           → skip (a later bump, or a still-unconfirmed order).
 *
 * @param {{orderId:string, state:string}} dto
 * @param {{stationDelivery:'kds'|'print'|'both', orderRoutingMode:'direct'|'waiter_confirm'}} config
 * @param {Set<string>} printed  orderIds already printed (mutated by the caller)
 * @returns {{action:'print'|'skip', reason:string, ticket?:import('../../core/domain.js').Ticket, firstPrint?:boolean}}
 */
export function printAction(dto, config, printed) {
  const printing = config.stationDelivery === 'print' || config.stationDelivery === 'both';
  if (!printing) return { action: 'skip', reason: 'kds-only' };

  if (isVoid(dto)) {
    if (!printed.has(dto.orderId)) return { action: 'skip', reason: 'void-never-printed' };
    return { action: 'print', reason: 'void', ticket: orderTicketToTicket(dto) };
  }

  if (isPrintFire(dto, config.orderRoutingMode)) {
    // firstPrint tells the caller to remember this orderId, so a later void of
    // it prints a slip while a void of a never-fired ticket stays silent.
    return { action: 'print', reason: 'fire', ticket: orderTicketToTicket(dto), firstPrint: true };
  }

  return { action: 'skip', reason: 'not-fire' };
}

/**
 * Decide what to do with one ticket from a station-board SEED snapshot (fetched
 * on (re)connect, see subscribe.js). Unlike the live stream — which fires only on
 * the single fire-state event — every ticket on a board is at or PAST its fire
 * state by construction (stationBoardStates), so any board ticket the agent
 * hasn't printed is a KOT it missed while disconnected: print it. The durable
 * id@0 idempotency store makes a re-seed of an already-printed ticket a no-op, so
 * seeding on every reconnect stays exactly-once. Voids never appear on a board,
 * so there is no void case here.
 *
 * @param {{orderId:string, state:string}} dto
 * @param {{stationDelivery:'kds'|'print'|'both'}} config
 * @param {{has:(k:string)=>boolean, add:(k:string)=>void}} printed
 * @returns {{action:'print'|'skip', reason:string, ticket?:import('../../core/domain.js').Ticket, firstPrint?:boolean}}
 */
export function printActionSeed(dto, config, printed) {
  const printing = config.stationDelivery === 'print' || config.stationDelivery === 'both';
  if (!printing) return { action: 'skip', reason: 'kds-only' };
  return { action: 'print', reason: 'seed', ticket: orderTicketToTicket(dto), firstPrint: true };
}

/**
 * Decide what to do with one order from a VOID-recovery snapshot (fetched on
 * (re)connect + reconcile, see subscribe.js `seedVoids`). The live stream only
 * carries the void as a single `ticket.updated` transition; if the agent was
 * offline when it fired, that event is gone (a void is terminal, so it never sits
 * on a board for the active-seed to replay). This snapshot re-exposes recently
 * voided orders so the slip still prints on recovery.
 *
 * Same guard as the live void path: print a VOID slip only if this agent printed
 * the original KOT/BOT — otherwise no slip ever came out and a void is noise. The
 * caller backs `printed.has` with the DURABLE idempotency store, so the guard
 * holds even across the restart that motivates this path. The `id@0:void`
 * idempotency key makes a re-seed of an already-printed void a no-op.
 *
 * @param {{orderId:string, state:string}} dto  a voided OrderTicketDto (state:'void')
 * @param {{stationDelivery:'kds'|'print'|'both'}} config
 * @param {{has:(k:string)=>boolean}} printed  orderIds known printed (durable-backed)
 * @returns {{action:'print'|'skip', reason:string, ticket?:import('../../core/domain.js').Ticket}}
 */
export function printActionVoidSeed(dto, config, printed) {
  const printing = config.stationDelivery === 'print' || config.stationDelivery === 'both';
  if (!printing) return { action: 'skip', reason: 'kds-only' };
  if (!isVoid(dto)) return { action: 'skip', reason: 'not-void' };
  if (!printed.has(dto.orderId)) return { action: 'skip', reason: 'void-never-printed' };
  return { action: 'print', reason: 'void-seed', ticket: orderTicketToTicket(dto) };
}

/**
 * A partial LINE-VOID pull chit → a VOID slip naming exactly the lines pulled.
 *
 * Distinct from a whole-ticket void: the order stays LIVE (only the line was
 * pulled), so this never rides `order.state='void'` on the ticket feed — it
 * arrives on its own `line.void` event (snackk server/realtime/voidChit.ts). Its
 * idempotency identity is the BATCH, not the order: `orderId:batchId@0:void`, so
 * it can't collide with the order-level `orderId@0:void` of a later whole-ticket
 * void, nor with a second pull on the same ticket — and a multi-select pull
 * prints ONE slip whose key is stable regardless of line count or order. It
 * reuses the void layout (which already lists items), so a cook holding the KOT
 * strikes the named dishes and nothing else.
 * @param {import('./types').LineVoidChitDto} dto
 * @returns {import('../../core/domain.js').Ticket}
 */
export function lineVoidChitToTicket(dto) {
  const lines = Array.isArray(dto.lines) ? dto.lines : [];
  // Key on the batch; fall back to the line ids only for a chit somehow missing
  // one (older server), so the slip still prints with a stable identity.
  const batch = dto.batchId || lines.map((l) => l.id).join(',');
  const ticket = {
    id: `${dto.orderId}:${batch}`,
    revision: 0,
    number: dto.ticketNumber,
    station: dto.station,
    table: tableDisplay(dto.tableLabel, dto.tableZone),
    placedAt: dto.placedAt,
    // Each item flagged voided — the pull is the whole point of the slip.
    items: mapItems(lines).map((it) => ({ ...it, voided: true })),
    voided: true,
  };
  if (dto.reason) ticket.voidReason = dto.reason;
  // snackk's pull slip, printed verbatim when present (see orderTicketToTicket).
  if (dto.slip) ticket.slip = dto.slip;
  return ticket;
}

/**
 * Decide what to do with one `line.void` pull chit — used for BOTH the live event
 * and the recovery seed, because the gate is identical either way (unlike the
 * whole-ticket void, whose live vs seed split is only an artefact of `printAction`
 * being a shared switch). Print a pull slip ONLY if this agent printed the
 * ticket's KOT/BOT — otherwise no slip ever came out and the pull is noise. The
 * printed-KOT question is keyed on the ORDER id (that's what the ledger records at
 * fire), never the line. The distinct `id@0:void` key makes a re-seed a no-op.
 * @param {{orderId:string}} dto
 * @param {{stationDelivery:'kds'|'print'|'both'}} config
 * @param {{has:(k:string)=>boolean}} printed  orderIds known printed (durable-backed)
 * @returns {{action:'print'|'skip', reason:string, ticket?:import('../../core/domain.js').Ticket}}
 */
export function printActionLineVoid(dto, config, printed) {
  const printing = config.stationDelivery === 'print' || config.stationDelivery === 'both';
  if (!printing) return { action: 'skip', reason: 'kds-only' };
  if (!printed.has(dto.orderId)) return { action: 'skip', reason: 'linevoid-never-printed' };
  return { action: 'print', reason: 'line-void', ticket: lineVoidChitToTicket(dto) };
}

/**
 * Read a snackk NPR display string (server/domain/pricing.ts formatNPR, e.g.
 * `रू 1,234.56` or `-रू 50.00`) as a Number in major units. We parse rather than
 * print the string because the symbol is Devanagari and grouping is South-Asian —
 * neither renders on a latin1 thermal printer — so the agent re-formats with its
 * own ASCII currency. This does NOT recompute the bill: every figure is snackk's,
 * printed as-is; the agent only changes how the SAME number is displayed.
 * @param {string} s
 * @returns {number}
 */
export function parseNpr(s) {
  if (typeof s !== 'string') return 0;
  const neg = s.trim().startsWith('-');
  const n = Number(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n)) return 0;
  return neg ? -n : n;
}

/**
 * One snackk bill line → a neutral item. A snackk that sends the line BEFORE VAT
 * (`lineTotalExVat` + `unitPriceExVat`, the tax invoice's figures — they sum to
 * the bill's subtotal exactly) gets the `Item | Qty | Rate | Amount` table; an
 * older one keeps the listed `lineTotal` and no rate, printing exactly as before.
 * Both strings are required together: half a pair is treated as absent.
 * @param {any} l  billLineDto
 */
function billLine(l) {
  const exVat = typeof l.lineTotalExVat === 'string' && typeof l.unitPriceExVat === 'string';
  return {
    name: l.itemName,
    qty: l.quantity,
    amount: parseNpr(exVat ? l.lineTotalExVat : l.lineTotal),
    rate: exVat ? parseNpr(l.unitPriceExVat) : undefined,
    modifiers: Array.isArray(l.modifiers) && l.modifiers.length ? l.modifiers.map((m) => m.name) : undefined,
  };
}

/** The seller block under the name: address (when set), then PAN. */
function issuerLines(restaurant) {
  const lines = [cleanStr(restaurant?.address), restaurant?.panNumber ? `PAN ${restaurant.panNumber}` : undefined]
    .filter(Boolean);
  return lines.length ? lines : undefined;
}

/**
 * The discount row's label — snackk's own rule (billBreakdown.ts discountLabel):
 * a reward's or audited discount's name, "Discount" without one, and a
 * percentage's rate appended: "Friday Spin (20%)". Undefined when no discount
 * applies, so the layout's zero-discount line on a tax invoice reads "Discount".
 * @param {any} bill
 */
function discountLabelOf(bill) {
  if (!(typeof bill.discountPaisa === 'number' && bill.discountPaisa > 0)) return undefined;
  const base = cleanStr(bill.discountLabel) ?? 'Discount';
  const pct = Number(bill.discountPct);
  return bill.discountKind === 'percent' && Number.isFinite(pct) && pct > 0 ? `${base} (${pct}%)` : base;
}

/**
 * snackk BillDto → neutral cashier Ticket, for the settle-time receipt. The money
 * is PASSED THROUGH, never recomputed: exact integer paisa where snackk exposes
 * it (total, discount), the display strings parsed for the rest — snackk owns the
 * VAT-inclusive / promotion / udharo math and the printed total must equal the
 * counter's. Rendered via the bill layout's TRUSTED-breakdown path (`totals`),
 * with per-line amounts trusted too (they include modifier deltas).
 *
 * id `bill:<sessionId>` @revision <copy> → the durable idempotency store prints
 * one receipt per (settled tab, copy) even if the event is replayed after a
 * reconnect. The ORIGINAL settle print carries copy 0 (`bill:<id>@0`); a POS
 * reprint carries its monotonic copy number, so `bill:<id>@1`, `@2`, … are each
 * a distinct key that prints once — where a bare re-emit at copy 0 would be
 * dropped as a duplicate of the original. Absent/invalid copy ⇒ 0 (an older
 * server that never sends `copy` still prints its one receipt).
 *
 * The copy's LABEL is snackk's (`copyLabel`, e.g. "Copy of Original (1)") and is
 * printed verbatim — snackk counts every print of the document, the settle-time
 * original included, so only it knows which copy this is. A server too old to
 * send the field falls back to its copy number.
 * @param {import('./types').BillDto} bill
 * @param {{currency?:string}} [opts]
 * @returns {import('../../core/domain.js').Ticket}
 */
export function billToTicket(bill, { currency = 'Rs' } = {}) {
  const vatRate = Number(bill.vatRate);
  const serviceRate = Number(bill.serviceChargeRate);
  const items = (Array.isArray(bill.lines) ? bill.lines : []).map(billLine);
  const linesExVat = items.length > 0 && items.every((it) => it.rate !== undefined);
  const copy = Number.isInteger(bill.copy) && bill.copy > 0 ? bill.copy : 0;
  return {
    id: `bill:${bill.sessionId}`,
    revision: copy,
    // Present (even null, for the original) ⇒ snackk decided it; absent ⇒ an
    // older server, whose copy number is the reprint count.
    ...('copyLabel' in bill
      ? { copyLabel: typeof bill.copyLabel === 'string' ? bill.copyLabel : undefined }
      : { copyOf: copy > 0 ? copy : undefined }),
    number: bill.billNumber ?? undefined,
    station: 'cashier',
    // Same table identity every other slip shows (see tableDisplay): a label is
    // unique only WITHIN a zone, so the receipt names the zone too when there is
    // one — "Koshi · Garden". For a merged tab this is the primary's zone.
    table: tableDisplay(bill.tableLabel, bill.zone),
    placedAt: bill.closedAt ?? bill.openedAt,
    currency,
    // The issuer identity rides WITH the bill — the receipt prints who the bill
    // says issued it, never a name configured on the box. (snackk billIssuerDto.)
    shopName: cleanStr(bill.restaurant?.name),
    // Address then PAN under the name — the seller block of VAT Rules Schedules 5/6.
    shopLines: issuerLines(bill.restaurant),
    items,
    totals: {
      subtotal: parseNpr(bill.subtotal),
      // Exact paisa where snackk hands it over; the string parse is the fallback.
      discount: typeof bill.discountPaisa === 'number' ? bill.discountPaisa / 100 : parseNpr(bill.discount),
      service: parseNpr(bill.serviceCharge),
      tax: parseNpr(bill.vat),
      total: typeof bill.totalPaisa === 'number' ? bill.totalPaisa / 100 : parseNpr(bill.total),
      // The VAT base, when this snackk sends it (the "Taxable amount" row).
      taxable: typeof bill.taxable === 'string' ? parseNpr(bill.taxable) : undefined,
    },
    taxLabel: Number.isFinite(vatRate) && vatRate > 0 ? `VAT (${vatRate}%)` : undefined,
    discountLabel: discountLabelOf(bill),
    serviceLabel: Number.isFinite(serviceRate) && serviceRate > 0 ? `Service charge (${serviceRate}%)` : undefined,
    // The line amounts are BEFORE VAT, so a VAT-inclusive menu's prices won't
    // match them — say why, exactly as the browser invoice does. Only when the
    // lines really are before VAT: an older snackk's lines ARE the menu prices.
    notes: linesExVat && bill.pricesIncludeVat === true && Number.isFinite(vatRate) && vatRate > 0
      ? [`Menu prices include ${vatRate}% VAT.`]
      : undefined,
    // How the bill was paid (snackk billPaymentDto[]), for the PLAIN slip. Sent
    // for every settled bill, with or without snackk's Accounts; the fiscal
    // receipt prints its own tender split from `fiscal.payments` instead. An
    // older snackk that never sends it leaves the slip exactly as before.
    payments: mapPayments(bill.payments),
    fiscal: mapFiscal(bill.fiscal),
    // The paper itself, as snackk laid it out — the same document its browser
    // prints (snackk server/domain/printDocument.ts). When present it is printed
    // verbatim and everything above is only the fallback for an older snackk;
    // validated (all or nothing) by normalizeTicket.
    receipt: bill.receipt,
  };
}

/**
 * snackk preBillPrintDto (a `prebill.print` event) → a cashier Ticket. A
 * pre-bill is the bill printed for the table to CHECK before paying: the same
 * lines and money as the receipt (billToTicket, verbatim), but never a receipt.
 * So it has its own idempotency key (`prebill:<sessionId>@<n>`, never colliding
 * with the settle receipt's `bill:<sessionId>`), no fiscal block, no tender, no
 * bill number, and snackk's heading on top.
 *
 * `preBill` must be a positive integer: it is what makes a second pre-bill
 * ("they ordered dessert, print it again") a new print. A malformed one is
 * rejected rather than printed at revision 0, where it would dedupe.
 * @param {any} bill
 * @param {{currency?:string}} [opts]
 */
export function preBillToTicket(bill, opts = {}) {
  const n = bill?.preBill;
  if (!Number.isInteger(n) || n < 1) {
    throw new ValidationError('prebill.preBill must be a positive integer');
  }
  const base = billToTicket(bill, opts);
  return {
    ...base,
    id: `prebill:${bill.sessionId}`,
    revision: n,
    title: cleanStr(bill.heading) ?? 'PROVISIONAL - NOT A TAX INVOICE',
    // The time it was printed, not the time the tab opened.
    placedAt: cleanStr(bill.printedAt) ?? new Date().toISOString(),
    number: undefined,
    copyLabel: undefined,
    copyOf: undefined,
    payments: undefined,
    fiscal: undefined,
  };
}

/**
 * snackk tender rows ({label, amountPaisa}) → our neutral {label, amount} in
 * major units. Shared by the plain slip and the fiscal block so both print the
 * same words for the same money. Undefined when absent/not a list.
 * @param {any} list
 */
export function mapPayments(list) {
  if (!Array.isArray(list)) return undefined;
  return list.map((p) => ({
    label: cleanStr(p?.label) ?? '',
    amount: typeof p?.amountPaisa === 'number' ? p.amountPaisa / 100 : 0,
  }));
}

const cleanStr = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The legal-document banner, matching snackk's own printInvoice.ts titles. */
const DOC_TITLES = {
  tax_invoice: 'TAX INVOICE',
  abbreviated_invoice: 'ABBREVIATED TAX INVOICE',
  credit_note: 'CREDIT NOTE',
};

/**
 * snackk billPrintFiscalDto → our neutral Fiscal. Present only when accounting
 * issued a document for the settled session; when absent (accounting off) the
 * bill layout falls back to the plain settle slip. Paisa → major units here so the
 * layout formats the same way it does every other figure.
 * @param {any} f  bill.fiscal, or null/undefined
 */
export function mapFiscal(f) {
  if (!f || typeof f !== 'object') return undefined;
  return {
    docTitle: DOC_TITLES[f.docType] ?? undefined,
    invoiceNo: cleanStr(f.displayNumber),
    dateBs: cleanStr(f.dateBs),
    dateAd: cleanStr(f.dateAd),
    taxable: typeof f.taxablePaisa === 'number' ? f.taxablePaisa / 100 : undefined,
    payments: mapPayments(f.payments),
    buyer: {
      name: cleanStr(f.buyerName),
      address: cleanStr(f.buyerAddress),
      pan: cleanStr(f.buyerPan),
    },
    // A full tax invoice prints Schedule 5's three buyer slots even when blank —
    // but only when snackk actually SENT the buyer (an older server that never
    // does must not print a real business buyer's invoice with empty slots).
    buyerSlots: f.docType === 'tax_invoice' && 'buyerName' in f,
  };
}
