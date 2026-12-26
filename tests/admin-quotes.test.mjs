import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listQuoteSummaries,
  markCentralQuoteFollowup,
  saveQuoteRecord,
  updateQuoteStatus,
} from '../netlify/functions/_admin-quotes.mjs';
import {
  nextFollowupAtFor,
  normalizeQuote,
  quoteSummary,
} from '../netlify/functions/_quote-data.mjs';

function fakeStore() {
  const values = new Map();
  let revision = 0;
  return {
    async get(key) {
      return values.get(key)?.data || null;
    },
    async getWithMetadata(key) {
      const entry = values.get(key);
      return entry ? { data: structuredClone(entry.data), etag: entry.etag } : null;
    },
    async setJSON(key, data, options = {}) {
      const current = values.get(key);
      if (options.onlyIfNew && current) return { modified: false };
      if (options.onlyIfMatch && current?.etag !== options.onlyIfMatch) return { modified: false };
      revision += 1;
      values.set(key, { data: structuredClone(data), etag: `etag-${revision}` });
      return { modified: true };
    },
    async list({ prefix }) {
      return {
        blobs: [...values.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key })),
      };
    },
  };
}

const quote = {
  quoteNumber: 'CC-2026-TEST',
  quoteDate: '2026-12-26',
  validUntil: '2027-01-25',
  client: {
    name: 'Client Test',
    email: 'CLIENT@EXAMPLE.COM',
    phone: '0600000000',
    city: 'Bobigny',
    address: '1 rue du Test',
  },
  lines: [{ description: 'Nettoyage bureaux', quantity: 2, unit: 'passage', unitPrice: 100 }],
  totals: { discPct: 10, vatRate: 20, depPct: 30 },
  notes: '',
  paymentTerms: '',
};

test('normalizeQuote recalcule les totaux côté serveur', () => {
  const normalized = normalizeQuote(quote);
  assert.equal(normalized.client.email, 'client@example.com');
  assert.equal(normalized.totals.subtotal, 200);
  assert.equal(normalized.totals.discount, 20);
  assert.equal(normalized.totals.ht, 180);
  assert.equal(normalized.totals.vat, 36);
  assert.equal(normalized.totals.ttc, 216);
  assert.equal(normalized.totals.deposit, 64.8);
});

test('un devis envoyé centralisé programme deux relances espacées de sept jours', async () => {
  const store = fakeStore();
  const saved = await saveQuoteRecord(quote, {
    status: 'sent',
    markSent: true,
    channel: 'email',
    actor: 'admin@example.com',
    now: '2026-12-26T10:00:00.000Z',
  }, store);

  assert.equal(saved.status, 'sent');
  assert.equal(saved.sentCount, 1);
  assert.equal(nextFollowupAtFor(saved), '2027-01-02T10:00:00.000Z');
  assert.equal(quoteSummary(saved).nextFollowupAt, '2027-01-02T10:00:00.000Z');

  const afterFirst = await markCentralQuoteFollowup(saved.quoteNumber, 1, {
    now: '2027-01-02T10:00:00.000Z',
  }, store);
  assert.equal(nextFollowupAtFor(afterFirst), '2027-01-09T10:00:00.000Z');

  const accepted = await updateQuoteStatus(saved.quoteNumber, 'accepted', {
    actor: 'admin@example.com',
    now: '2027-01-03T10:00:00.000Z',
  }, store);
  assert.equal(accepted.followupPaused, true);
  assert.equal(nextFollowupAtFor(accepted), null);

  const summaries = await listQuoteSummaries({}, store);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].status, 'accepted');
  assert.equal(summaries[0].totalTtc, 216);
});

test('la révision empêche d’écraser une modification faite sur un autre appareil', async () => {
  const store = fakeStore();
  const saved = await saveQuoteRecord(quote, { actor: 'admin@example.com' }, store);
  await saveQuoteRecord(
    { ...quote, notes: 'Modification récente' },
    { actor: 'admin@example.com', expectedRevision: saved.revision },
    store,
  );
  await assert.rejects(
    () => saveQuoteRecord(quote, { actor: 'admin@example.com', expectedRevision: saved.revision }, store),
    /modifié sur un autre appareil/,
  );
});
