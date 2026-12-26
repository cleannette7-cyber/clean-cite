import { randomUUID } from 'node:crypto';
import { getStore } from '@netlify/blobs';

export const CLIENT_TYPES = Object.freeze(['business', 'consumer', 'syndic', 'agency', 'other']);
export const INTERVENTION_STATUSES = Object.freeze([
  'planned',
  'confirmed',
  'in_progress',
  'completed',
  'cancelled',
]);
export const RECURRENCES = Object.freeze(['none', 'weekly', 'biweekly', 'monthly']);

const clean = (value, max = 1000) => String(value ?? '').trim().slice(0, max);
const cleanEmail = (value) => clean(value, 254).toLowerCase();
const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(clean(value, 20));
const validTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(clean(value, 10));

export function operationsStore() {
  return getStore({ name: 'clean-cite-admin-operations', consistency: 'strong' });
}

function conflict(message) {
  const error = new Error(message);
  error.statusCode = 409;
  return error;
}

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

export function normalizeClient(input = {}) {
  return {
    id: clean(input.id, 80),
    name: clean(input.name, 200),
    type: CLIENT_TYPES.includes(input.type) ? input.type : 'business',
    email: cleanEmail(input.email),
    phone: clean(input.phone, 80),
    address: clean(input.address, 300),
    postal: clean(input.postal, 20),
    city: clean(input.city, 160),
    siren: clean(input.siren, 20).replace(/\D/g, '').slice(0, 9),
    contactName: clean(input.contactName, 200),
    accessNotes: clean(input.accessNotes, 3000),
    notes: clean(input.notes, 5000),
    recurringService: clean(input.recurringService, 500),
    recurringFrequency: RECURRENCES.includes(input.recurringFrequency) ? input.recurringFrequency : 'none',
    active: input.active !== false,
  };
}

export function normalizeIntervention(input = {}) {
  return {
    id: clean(input.id, 80),
    clientId: clean(input.clientId, 80),
    clientName: clean(input.clientName, 200),
    clientEmail: cleanEmail(input.clientEmail),
    clientPhone: clean(input.clientPhone, 80),
    service: clean(input.service, 300),
    date: clean(input.date, 20),
    startTime: clean(input.startTime, 10),
    endTime: clean(input.endTime, 10),
    address: clean(input.address, 300),
    city: clean(input.city, 160),
    assignee: clean(input.assignee, 200),
    status: INTERVENTION_STATUSES.includes(input.status) ? input.status : 'planned',
    recurrence: RECURRENCES.includes(input.recurrence) ? input.recurrence : 'none',
    quoteNumber: clean(input.quoteNumber, 80),
    accessNotes: clean(input.accessNotes, 3000),
    checklist: clean(input.checklist, 5000),
    clientNote: clean(input.clientNote, 2000),
    completionNotes: clean(input.completionNotes, 5000),
    visibleToClient: input.visibleToClient !== false,
  };
}

function validateClient(client) {
  if (!client.name) return 'Nom / société du client obligatoire.';
  if (client.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(client.email)) return 'E-mail client invalide.';
  if (client.siren && client.siren.length !== 9) return 'SIREN client invalide.';
  return '';
}

function validateIntervention(intervention) {
  if (!intervention.clientName) return 'Nom du client obligatoire.';
  if (!intervention.service) return 'Prestation obligatoire.';
  if (!validDate(intervention.date)) return 'Date d’intervention invalide.';
  if (intervention.startTime && !validTime(intervention.startTime)) return 'Heure de début invalide.';
  if (intervention.endTime && !validTime(intervention.endTime)) return 'Heure de fin invalide.';
  if (intervention.startTime && intervention.endTime && intervention.endTime <= intervention.startTime) {
    return 'L’heure de fin doit être après l’heure de début.';
  }
  if (intervention.clientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(intervention.clientEmail)) {
    return 'E-mail client invalide.';
  }
  return '';
}

async function listRecords(prefix, store) {
  const { blobs } = await store.list({ prefix });
  const records = await Promise.all(
    blobs.map((blob) => store.get(blob.key, { type: 'json', consistency: 'strong' })),
  );
  return records.filter(Boolean);
}

export async function listClients(store = operationsStore()) {
  const clients = await listRecords('clients/', store);
  return clients.sort((a, b) => String(a.name).localeCompare(String(b.name), 'fr'));
}

export async function listInterventions(store = operationsStore()) {
  const interventions = await listRecords('interventions/', store);
  return interventions.sort((a, b) =>
    `${a.date} ${a.startTime || ''}`.localeCompare(`${b.date} ${b.startTime || ''}`));
}

async function saveRecord(kind, normalized, options, store) {
  const now = options.now || new Date().toISOString();
  const id = normalized.id || randomUUID();
  const key = `${kind}/${id}`;
  const current = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  const existing = current?.data || null;
  if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
    const expected = Number(options.expectedRevision) || 0;
    const actual = Number(existing?.revision) || 0;
    if (expected !== actual) {
      throw conflict('Cet enregistrement a été modifié sur un autre appareil. Recharge-le avant de l’enregistrer.');
    }
  }
  const record = {
    ...normalized,
    id,
    createdAt: existing?.createdAt || now,
    createdBy: existing?.createdBy || options.actor || '',
    updatedAt: now,
    updatedBy: options.actor || '',
    revision: (Number(existing?.revision) || 0) + 1,
  };
  const result = existing
    ? await store.setJSON(key, record, { onlyIfMatch: current.etag })
    : await store.setJSON(key, record, { onlyIfNew: true });
  if (!result.modified) throw conflict('Cet enregistrement vient d’être modifié ailleurs. Recharge la liste puis réessaie.');
  return record;
}

export async function saveClient(input, options = {}, store = operationsStore()) {
  const client = normalizeClient(input);
  const problem = validateClient(client);
  if (problem) throw badRequest(problem);
  return saveRecord('clients', client, options, store);
}

export async function saveIntervention(input, options = {}, store = operationsStore()) {
  const intervention = normalizeIntervention(input);
  const problem = validateIntervention(intervention);
  if (problem) throw badRequest(problem);
  return saveRecord('interventions', intervention, options, store);
}

export async function deleteRecord(kind, id, store = operationsStore()) {
  if (!['clients', 'interventions'].includes(kind) || !clean(id, 80)) throw badRequest('Enregistrement invalide.');
  await store.delete(`${kind}/${clean(id, 80)}`);
  return true;
}

export async function updateInterventionStatus(id, status, options = {}, store = operationsStore()) {
  if (!INTERVENTION_STATUSES.includes(status)) throw badRequest('Statut d’intervention invalide.');
  const key = `interventions/${clean(id, 80)}`;
  const current = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  if (!current?.data) {
    const error = new Error('Intervention introuvable.');
    error.statusCode = 404;
    throw error;
  }
  const now = options.now || new Date().toISOString();
  const record = {
    ...current.data,
    status,
    completionNotes: options.completionNotes !== undefined
      ? clean(options.completionNotes, 5000)
      : current.data.completionNotes || '',
    completedAt: status === 'completed' ? (current.data.completedAt || now) : current.data.completedAt || null,
    updatedAt: now,
    updatedBy: options.actor || '',
    revision: (Number(current.data.revision) || 0) + 1,
  };
  const result = await store.setJSON(key, record, { onlyIfMatch: current.etag });
  if (!result.modified) throw conflict('Cette intervention vient d’être modifiée ailleurs. Recharge la liste puis réessaie.');
  return record;
}

export function nextRecurrenceDate(date, recurrence) {
  if (!validDate(date) || recurrence === 'none') return '';
  const next = new Date(`${date}T12:00:00Z`);
  if (recurrence === 'weekly') next.setUTCDate(next.getUTCDate() + 7);
  else if (recurrence === 'biweekly') next.setUTCDate(next.getUTCDate() + 14);
  else if (recurrence === 'monthly') {
    const day = next.getUTCDate();
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
    next.setUTCDate(Math.min(day, lastDay));
  } else return '';
  return next.toISOString().slice(0, 10);
}

export async function duplicateNextIntervention(id, options = {}, store = operationsStore()) {
  const current = await store.get(`interventions/${clean(id, 80)}`, {
    type: 'json',
    consistency: 'strong',
  });
  if (!current) {
    const error = new Error('Intervention introuvable.');
    error.statusCode = 404;
    throw error;
  }
  const date = nextRecurrenceDate(current.date, current.recurrence);
  if (!date) throw badRequest('Cette intervention n’a pas de récurrence.');
  return saveIntervention({
    ...current,
    id: '',
    date,
    status: 'planned',
    completionNotes: '',
  }, options, store);
}

export function parisDateString(now = new Date()) {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function dashboardFromRecords({
  quotes = [],
  invoices = [],
  clients = [],
  interventions = [],
  now = new Date(),
} = {}) {
  const today = parisDateString(now);
  const weekEndDate = new Date(`${today}T12:00:00Z`);
  weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 7);
  const weekEnd = weekEndDate.toISOString().slice(0, 10);
  const month = today.slice(0, 7);

  const pendingQuotes = quotes.filter((quote) => quote.status === 'sent' && !quote.expired);
  const dueFollowups = pendingQuotes.filter((quote) =>
    quote.nextFollowupAt && quote.nextFollowupAt <= now.toISOString());
  const unpaidInvoices = invoices.filter((invoice) => Number(invoice.balance) > 0);
  const overdueInvoices = unpaidInvoices.filter((invoice) => invoice.dueDate && invoice.dueDate < today);
  const activeInterventions = interventions.filter((item) => !['completed', 'cancelled'].includes(item.status));
  const todayInterventions = activeInterventions.filter((item) => item.date === today);
  const weekInterventions = activeInterventions.filter((item) => item.date >= today && item.date < weekEnd);
  const monthInvoices = invoices.filter((invoice) => String(invoice.invoiceDate || '').startsWith(month));

  return {
    today,
    quotes: {
      pending: pendingQuotes.length,
      pendingAmount: pendingQuotes.reduce((sum, quote) => sum + (Number(quote.totalTtc) || 0), 0),
      dueFollowups: dueFollowups.length,
      accepted: quotes.filter((quote) => quote.status === 'accepted').length,
    },
    invoices: {
      unpaid: unpaidInvoices.length,
      unpaidAmount: unpaidInvoices.reduce((sum, invoice) => sum + (Number(invoice.balance) || 0), 0),
      overdue: overdueInvoices.length,
      monthAmount: monthInvoices.reduce((sum, invoice) => sum + (Number(invoice.totalTtc) || 0), 0),
    },
    clients: {
      active: clients.filter((client) => client.active !== false).length,
      total: clients.length,
    },
    interventions: {
      today: todayInterventions.length,
      next7Days: weekInterventions.length,
      upcoming: activeInterventions
        .filter((item) => item.date >= today)
        .sort((a, b) => `${a.date} ${a.startTime || ''}`.localeCompare(`${b.date} ${b.startTime || ''}`))
        .slice(0, 5),
    },
  };
}
