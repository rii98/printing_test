/**
 * snackk-laid-out station slips (`slip`): KOT/BOT, whole-ticket VOID, and the
 * partial-void pull chit. The agent prints the slip snackk sends, verbatim, so
 * changing what a cook reads never needs an agent release. The fixture
 * (fixtures/snackk-print-documents.json) is real output of snackk's builders
 * (server/domain/stationSlip.ts) — its tickets are the wire DTOs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeTicket, normalizeSlip, ticketKey } from '../src/core/domain.js';
import { renderTicket } from '../src/core/render/index.js';
import { toText } from '../src/core/render/preview.js';
import { orderTicketToTicket, lineVoidChitToTicket } from '../src/inbound/snackk/map.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/snackk-print-documents.json', import.meta.url), 'utf8'));
const lines = (txt) => txt.split('\n').map((l) => l.trim());
const print = (ticket, opts = {}, width = 48) => toText(renderTicket(normalizeTicket(ticket), opts), { width });

test('a KOT prints snackk\'s slip: banner, ticket, zone-qualified table, waiter, Nepal time, dishes', () => {
  const txt = print(orderTicketToTicket(fx.kot));
  const l = lines(txt);
  assert.equal(l[0], 'KITCHEN ORDER');
  assert.ok(l.some((x) => /^TICKET\s+#12$/.test(x)), txt); // strong → bold → upper in preview
  assert.ok(l.some((x) => /^TABLE\s+KOSHI · GARDEN$/.test(x)), txt);
  assert.ok(l.some((x) => /^Waiter\s+Sita$/.test(x)), txt);
  assert.ok(l.some((x) => /^Time\s+13\/10\/2026, 19:05:00$/.test(x)), txt); // snackk's clock, not this box's
  assert.ok(l.includes('2X CHICKEN CHILLI (FULL)'), txt);
  assert.ok(l.includes('- Extra spicy'), txt);
  assert.ok(l.includes('* no onion'), txt);
  assert.ok(l.includes('1X VEG MOMO'), txt);
});

test('a BOT carries the bar banner and no waiter row for a direct guest order', () => {
  const txt = print(orderTicketToTicket(fx.bot));
  assert.equal(lines(txt)[0], 'BAR ORDER');
  assert.ok(!/Waiter/.test(txt), txt);
});

test('a whole-ticket void prints snackk\'s VOID slip under the distinct void key', () => {
  const t = normalizeTicket(orderTicketToTicket(fx.void));
  assert.equal(ticketKey(t), `${fx.void.orderId}@0:void`); // dedupe identity unchanged
  const txt = toText(renderTicket(t));
  assert.match(txt, /\*\*\* VOID \*\*\*/);
  assert.match(txt, /Reason: Guest left/);
});

test('a pull chit prints snackk\'s slip naming only the pulled dish, keyed on its batch', () => {
  const t = normalizeTicket(lineVoidChitToTicket(fx.pullChit));
  assert.equal(t.id, `${fx.pullChit.orderId}:${fx.pullChit.batchId}`);
  const txt = toText(renderTicket(t));
  assert.match(txt, /\*\*\* VOID \*\*\*/);
  assert.match(txt, /1X MOJITO/);
  assert.match(txt, /Reason: Wrong item/);
});

test('a NEW row or banner from snackk prints with no agent change, and beats a docKind override', () => {
  const slip = { ...fx.kot.slip, banner: 'RUSH - KITCHEN', meta: [...fx.kot.slip.meta, { label: 'Course', value: 'Starter' }] };
  const txt = print(orderTicketToTicket({ ...fx.kot, slip }), { docKind: 'bot' });
  assert.equal(lines(txt)[0], 'RUSH - KITCHEN');
  assert.ok(lines(txt).some((x) => /^Course\s+Starter$/.test(x)), txt);
});

test('a malformed slip is dropped whole — the ticket still prints from its own fields', () => {
  for (const bad of [
    { ...fx.kot.slip, items: [{ qty: 1, name: 'x' }] }, // no modifiers list
    { ...fx.kot.slip, alert: 'yes' },
    { ...fx.kot.slip, banner: ' ' },
  ]) {
    assert.equal(normalizeSlip(bad), undefined);
    const txt = print(orderTicketToTicket({ ...fx.kot, slip: bad }));
    assert.match(txt, /KITCHEN ORDER/); // the legacy kitchen layout
    assert.match(txt, /Chicken Chilli \(Full\)/i);
  }
  // An older snackk that sends no slip: unchanged behaviour.
  const { slip: _, ...old } = fx.kot;
  assert.match(print(orderTicketToTicket(old)), /KITCHEN ORDER/);
});

test('58mm paper: no slip line overflows the column', () => {
  for (const t of [orderTicketToTicket(fx.kot), orderTicketToTicket(fx.void), lineVoidChitToTicket(fx.pullChit)]) {
    for (const line of print(t, {}, 32).split('\n')) assert.ok(line.length <= 32, `overflow: "${line}"`);
  }
});

test('a tailored slip carries the owner\'s name line on top and drops Waiter/Time; the cook\'s facts stay', () => {
  const txt = print(orderTicketToTicket(fx.kotTailored));
  const l = lines(txt);
  assert.equal(l[0], 'ALCHEMIST KITCHEN');
  assert.equal(l[1], 'KITCHEN ORDER');
  assert.ok(!/Waiter|Time/.test(txt), txt);
  assert.ok(l.some((x) => /^TICKET\s+#12$/.test(x)), txt);
  assert.ok(l.includes('* no onion'), txt);
  const v = print(orderTicketToTicket(fx.voidTailored));
  assert.equal(lines(v)[0], 'ALCHEMIST KITCHEN');
  assert.match(v, /\*\*\* VOID \*\*\*/);
  assert.match(v, /Reason: Guest left/);
});

test('a slip from a snackk without header lines still prints (older server)', () => {
  const { headerLines: _, ...older } = fx.kot.slip;
  assert.equal(lines(print(orderTicketToTicket({ ...fx.kot, slip: older })))[0], 'KITCHEN ORDER');
  assert.equal(normalizeSlip({ ...fx.kot.slip, headerLines: 'x' }), undefined);
});
