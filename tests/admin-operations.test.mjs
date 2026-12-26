import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dashboardFromRecords,
  duplicateNextIntervention,
  listClients,
  listInterventions,
  nextRecurrenceDate,
  saveClient,
  saveIntervention,
  updateInterventionStatus,
} from '../netlify/functions/_admin-operations.mjs';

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
    async delete(key) {
      values.delete(key);
    },
  };
}

test('clients et interventions sont centralisés avec récurrence', async () => {
  const store = fakeStore();
  const client = await saveClient({
    name: 'Résidence Test',
    email: 'CLIENT@EXAMPLE.COM',
    city: 'Bobigny',
    recurringService: 'Parties communes',
    recurringFrequency: 'weekly',
  }, { actor: 'admin@example.com' }, store);
  assert.equal(client.email, 'client@example.com');

  const intervention = await saveIntervention({
    clientId: client.id,
    clientName: client.name,
    clientEmail: client.email,
    service: 'Parties communes',
    date: '2026-12-28',
    startTime: '08:00',
    endTime: '10:00',
    city: 'Bobigny',
    recurrence: 'weekly',
  }, { actor: 'admin@example.com' }, store);

  assert.equal((await listClients(store)).length, 1);
  assert.equal((await listInterventions(store)).length, 1);

  const completed = await updateInterventionStatus(intervention.id, 'completed', {
    actor: 'admin@example.com',
  }, store);
  assert.equal(completed.status, 'completed');

  const next = await duplicateNextIntervention(intervention.id, {
    actor: 'admin@example.com',
  }, store);
  assert.equal(next.date, '2027-01-04');
  assert.equal(next.status, 'planned');
  assert.equal((await listInterventions(store)).length, 2);
});

test('les récurrences mensuelles respectent la fin de mois', () => {
  assert.equal(nextRecurrenceDate('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(nextRecurrenceDate('2026-12-26', 'biweekly'), '2027-01-09');
  assert.equal(nextRecurrenceDate('2026-12-26', 'none'), '');
});

test('le tableau de bord agrège devis, factures, clients et planning', () => {
  const dashboard = dashboardFromRecords({
    now: new Date('2026-12-26T10:00:00.000Z'),
    quotes: [
      { status: 'sent', totalTtc: 500, nextFollowupAt: '2026-12-26T09:00:00.000Z' },
      { status: 'accepted', totalTtc: 300 },
    ],
    invoices: [
      { invoiceDate: '2026-12-10', dueDate: '2026-12-20', totalTtc: 400, balance: 400 },
      { invoiceDate: '2026-12-15', dueDate: '2027-01-15', totalTtc: 200, balance: 0 },
    ],
    clients: [{ active: true }, { active: false }],
    interventions: [
      { date: '2026-12-26', startTime: '08:00', status: 'planned', clientName: 'A', service: 'Bureaux' },
      { date: '2026-12-30', startTime: '09:00', status: 'confirmed', clientName: 'B', service: 'Vitrerie' },
      { date: '2026-12-27', startTime: '09:00', status: 'completed', clientName: 'C', service: 'Chantier' },
    ],
  });

  assert.equal(dashboard.quotes.pending, 1);
  assert.equal(dashboard.quotes.dueFollowups, 1);
  assert.equal(dashboard.invoices.unpaidAmount, 400);
  assert.equal(dashboard.invoices.overdue, 1);
  assert.equal(dashboard.invoices.monthAmount, 600);
  assert.equal(dashboard.clients.active, 1);
  assert.equal(dashboard.interventions.today, 1);
  assert.equal(dashboard.interventions.next7Days, 2);
  assert.equal(dashboard.interventions.upcoming.length, 2);
});
