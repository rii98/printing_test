/**
 * snackk-laid-out bills (`receipt`): the agent prints the document snackk sends,
 * verbatim — the same one snackk's browser prints — so the two copies of a bill
 * can't read differently, and changing what a bill says never needs an agent
 * release.
 *
 * The fixture (fixtures/snackk-print-documents.json) is real output of snackk's
 * builders (server/domain/printDocument.ts): a settled receipt reprint, a
 * cancelled tax invoice, and a pre-bill.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeTicket, normalizeReceipt } from '../src/core/domain.js';
import { renderTicket } from '../src/core/render/index.js';
import { toText } from '../src/core/render/preview.js';
import { encode } from '../src/core/render/escpos.js';
import { printable } from '../src/core/render/format.js';
import { billToTicket, preBillToTicket } from '../src/inbound/snackk/map.js';

const docs = JSON.parse(readFileSync(new URL('./fixtures/snackk-print-documents.json', import.meta.url), 'utf8'));

/** A bill.print payload: legacy fields (an older agent's input) + the paper. */
const billPayload = (receipt, over = {}) => ({
  sessionId: '99999999-9999-9999-9999-999999999999',
  tableLabel: 'T4', status: 'closed', paid: true, billNumber: 57,
  // Deliberately DIFFERENT from the receipt's issuer: the legacy fields must be ignored.
  restaurant: { name: 'LEGACY NAME', panNumber: '000' },
  closedAt: '2026-10-13T05:07:00Z', vatRate: '13.00', serviceChargeRate: '0.00',
  lines: [{ itemName: 'Legacy line', quantity: 1, lineTotal: 'Rs 1.00' }],
  subtotal: 'Rs 1.00', discount: 'Rs 0.00', discountPaisa: 0, serviceCharge: 'Rs 0.00',
  vat: 'Rs 0.00', total: 'Rs 1.00', totalPaisa: 100,
  fiscal: null, copy: 2, copyLabel: 'Copy of Original (2)',
  receipt,
  ...over,
});

const printBill = (payload, width = 48) => toText(renderTicket(normalizeTicket(billToTicket(payload))), { width });
const linesOf = (txt) => txt.split('\n').map((l) => l.trim());

test('a bill carrying snackk\'s document prints it — never its own layout of the legacy fields', () => {
  const txt = printBill(billPayload(docs.receipt));
  assert.match(txt, /ALCHEMIST ONLINE/);
  assert.ok(!/LEGACY/i.test(txt), 'legacy fields must not reach the paper');
  // Every row snackk decided, in snackk's words.
  for (const want of ['Jhamsikhel-3, Lalitpur', 'PAN 667677658', 'BILL #57', 'COPY OF ORIGINAL (2)', 'Paid - thank you!']) {
    assert.ok(txt.includes(want), `missing "${want}"\n${txt}`);
  }
  const rows = linesOf(txt);
  assert.ok(rows.some((l) => /^Table\s+T4 \(Garden\)$/.test(l)), txt);
  assert.ok(rows.some((l) => /^Date\s+13\/10\/2026, 10:52:00$/.test(l)), txt);
  assert.ok(rows.some((l) => /^Taxable amount\s+Rs 1,522\.12$/.test(l)), txt);
  assert.ok(rows.some((l) => /^VAT \(13%\)\s+Rs 197\.88$/.test(l)), txt);
  assert.ok(rows.some((l) => /^TOTAL\s+RS 1,720\.00$/.test(l)), txt); // bold → upper in preview
  assert.ok(rows.some((l) => /^Paid - Cash\s+Rs 1,720\.00$/.test(l)), txt); // em dash folded
  assert.ok(rows.includes('- Extra spicy, Jhol'), txt);
  assert.ok(rows.includes('Menu prices include 13% VAT.'), txt);
});

test('sections print in the browser template\'s order', () => {
  const txt = printBill(billPayload(docs.invoice));
  const at = (s) => {
    const i = txt.indexOf(s);
    assert.ok(i >= 0, `missing "${s}"\n${txt}`);
    return i;
  };
  const order = [
    'ALCHEMIST ONLINE', 'TAX INVOICE', 'COPY OF ORIGINAL (2)', 'CANCELLED - WRONG TABLE',
    'Invoice no.', 'Date (BS)', 'Table', 'Buyer PAN', 'Item', 'Chicken Momo',
    'Subtotal', 'Discount', 'Taxable amount', 'VAT (13%)', 'TOTAL', 'Paid - Cash',
    'Menu prices include', 'Printed on 13/10/2026, 10:52:00', 'Thank you!',
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), txt);
});

test('a NEW row, heading or footer from snackk prints with no agent change', () => {
  const changed = {
    ...docs.receipt,
    heading: 'ORDER SUMMARY',
    meta: [...docs.receipt.meta, { label: 'Guests', value: '4' }],
    footer: ['Wi-Fi: momo-guest', 'Come again!'],
    someFutureField: { ignored: true },
  };
  const txt = printBill(billPayload(changed));
  assert.match(txt, /ORDER SUMMARY/);
  assert.ok(linesOf(txt).some((l) => /^Guests\s+4$/.test(l)), txt);
  assert.match(txt, /Wi-Fi: momo-guest/);
  assert.match(txt, /Come again!/);
  assert.ok(!txt.includes('thank you'), 'a removed footer line is gone');
});

test('a pre-bill prints snackk\'s provisional slip under its own dedupe key', () => {
  const t = normalizeTicket(preBillToTicket({ ...billPayload(docs.preBill), preBill: 3, heading: 'x', printedAt: '2026-10-13T06:00:00Z' }));
  assert.equal(t.id, 'prebill:99999999-9999-9999-9999-999999999999');
  assert.equal(t.revision, 3);
  const txt = toText(renderTicket(t));
  assert.match(txt, /PROVISIONAL - NOT A TAX INVOICE/);
  assert.ok(linesOf(txt).some((l) => /^Date\s+13\/10\/2026, 11:45:00$/.test(l)), txt);
  assert.ok(!/Paid/.test(txt), txt);
});

test('a malformed document is dropped whole — the bill still prints from its legacy fields', () => {
  for (const bad of [
    { ...docs.receipt, lines: [{ qty: 1, name: 'x', rate: 'Rs 1' }] }, // no amount
    { ...docs.receipt, issuer: { name: '  ' } },
    { ...docs.receipt, totals: 'Rs 1' },
    'not a document',
  ]) {
    assert.equal(normalizeReceipt(bad), undefined);
    const txt = printBill(billPayload(bad));
    assert.match(txt, /LEGACY NAME/, 'fell back to the legacy layout');
  }
  // An older snackk that sends no document at all: unchanged behaviour.
  assert.match(printBill(billPayload(undefined)), /LEGACY NAME/);
});

test('58mm paper: no line overflows the column', () => {
  for (const doc of [docs.receipt, docs.invoice, docs.preBill]) {
    for (const line of printBill(billPayload(doc), 32).split('\n')) {
      assert.ok(line.length <= 32, `overflow: "${line}"`);
    }
  }
});

test('the encoder never sends a typographic character as a stray control byte', () => {
  const bytes = encode(renderTicket(normalizeTicket(billToTicket(billPayload(docs.invoice)))));
  // "—" (U+2014) in latin1 would be 0x14; the only control bytes are the printer's own commands.
  assert.ok(!bytes.includes(0x14), 'em dash leaked as 0x14');
  assert.ok(bytes.includes(Buffer.from('CANCELLED - Wrong table', 'latin1')));
  assert.ok(bytes.includes(Buffer.from('Paid - Cash', 'latin1')));
});

test('printable: folds typography, strips control characters, marks what the code page lacks', () => {
  assert.equal(printable('Paid — Cash'), 'Paid - Cash');
  assert.equal(printable('“Chef’s” special…'), '"Chef\'s" special...');
  assert.equal(printable('रू 50'), 'Rs 50');
  assert.equal(printable('Momo\x1b@\x1dV'), 'Momo@V'); // an ESC/GS in a name never becomes a command
  assert.equal(printable('Koshi · Café'), 'Koshi · Café'); // latin1 itself is kept
  assert.equal(printable('मोमो'), '????');
  assert.equal(printable('मोमो', 'utf8'), 'मोमो'); // a UTF-8 printer keeps it
});

test('a tailored layout prints the owner\'s header and footer lines, and the legal parts untouched', () => {
  const txt = printBill(billPayload(docs.invoiceTailored));
  const rows = linesOf(txt);
  const at = (s) => {
    const i = txt.indexOf(s);
    assert.ok(i >= 0, `missing "${s}"\n${txt}`);
    return i;
  };
  // Owner's lines sit under the seller block and at the very end, in order.
  const order = ['PAN 667677658', 'Ph: 01-4412345', 'www.alchemist.com.np', 'TAX INVOICE',
    'Printed on 13/10/2026, 10:52:00', 'Wi-Fi: alchemist-guest', 'Rate us on Google!'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), txt);
  // Hidden on request: the VAT note and the add-ons.
  assert.ok(!/Menu prices include/.test(txt), txt);
  assert.ok(!rows.includes('- Extra spicy, Jhol'), txt);
  // Never the owner's to touch.
  for (const want of ['Invoice no.', 'Taxable amount', 'VAT (13%)', 'TOTAL']) assert.ok(txt.includes(want), want);
  assert.ok(!txt.includes('Thank you!'), 'the owner replaced the default footer');
});

test('a document from a snackk without header lines still prints (older server)', () => {
  const { headerLines: _, ...older } = docs.receipt;
  assert.match(printBill(billPayload(older)), /ALCHEMIST ONLINE/);
  assert.equal(normalizeReceipt({ ...docs.receipt, headerLines: [1] }), undefined); // malformed → dropped whole
});
