import { getStore } from '@netlify/blobs';
import {
  isQuoteStatus,
  normalizeQuote,
  quoteSummary,
  validateQuotePayload,
} from './_quote-data.mjs';

const TERMINAL_STATUSES = new Set(['accepted', 'refused', 'invoiced', 'archived']);

export function adminQuoteStore() {
  return getStore({ name: 'clean-cite-admin-quotes', consistency: 'strong' });
}

export function quoteKey(quoteNumber) {
  return `quotes/${encodeURIComponent(String(quoteNumber || '').trim())}`;
}

function conflict(message) {
  const error = new Error(message);
  error.statusCode = 409;
  return error;
}

function appendEvent(record, type, at, actor = '', detail = '') {
  const events = Array.isArray(record.events) ? record.events.slice(-49) : [];
  events.push({ type, at, actor: String(actor || '').slice(0, 254), detail: String(detail || '').slice(0, 300) });
  record.events = events;
}

export async function getQuoteRecord(quoteNumber, store = adminQuoteStore()) {
  if (!String(quoteNumber || '').trim()) return null;
  return store.get(quoteKey(quoteNumber), { type: 'json', consistency: 'strong' });
}

export async function listQuoteSummaries({ limit = 200 } = {}, store = adminQuoteStore()) {
  const { blobs } = await store.list({ prefix: 'quotes/' });
  const records = await Promise.all(
    blobs.map((blob) => store.get(blob.key, { type: 'json', consistency: 'strong' })),
  );
  return records
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
    .slice(0, Math.max(1, Math.min(500, Number(limit) || 200)))
    .map((record) => quoteSummary(record));
}

export async function saveQuoteRecord(input, options = {}, store = adminQuoteStore()) {
  const quote = normalizeQuote(input || {});
  const problem = validateQuotePayload(quote);
  if (problem) {
    const error = new Error(problem);
    error.statusCode = 400;
    throw error;
  }

  const now = options.now || new Date().toISOString();
  const key = quoteKey(quote.quoteNumber);
  const current = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  const existing = current?.data || null;

  if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
    const expected = Number(options.expectedRevision) || 0;
    const actual = Number(existing?.revision) || 0;
    if (expected !== actual) {
      throw conflict('Ce devis a été modifié sur un autre appareil. Recharge-le avant de l’enregistrer.');
    }
  }

  let status = isQuoteStatus(options.status) ? options.status : (existing?.status || 'draft');
  if (existing && TERMINAL_STATUSES.has(existing.status) && !options.status) status = existing.status;

  const record = {
    ...quote,
    status,
    source: String(options.source || existing?.source || 'admin').slice(0, 40),
    createdAt: existing?.createdAt || now,
    createdBy: existing?.createdBy || options.actor || '',
    updatedAt: now,
    updatedBy: options.actor || '',
    revision: (Number(existing?.revision) || 0) + 1,
    sentAt: existing?.sentAt || null,
    sentCount: Number(existing?.sentCount) || 0,
    lastSentChannel: existing?.lastSentChannel || '',
    followupStage: Number(existing?.followupStage) || 0,
    followupPaused: options.followupPaused !== undefined
      ? !!options.followupPaused
      : (existing ? !!existing.followupPaused : status !== 'sent'),
    lastFollowupAt: existing?.lastFollowupAt || null,
    clientRepliedAt: existing?.clientRepliedAt || null,
    events: Array.isArray(existing?.events) ? existing.events : [],
  };

  if (options.markSent) {
    record.status = 'sent';
    record.sentAt = now;
    record.sentCount += 1;
    record.lastSentChannel = String(options.channel || 'email').slice(0, 40);
    record.followupStage = 0;
    record.lastFollowupAt = null;
    record.clientRepliedAt = null;
    record.followupPaused = false;
    appendEvent(record, 'sent', now, options.actor, record.lastSentChannel);
  } else if (!existing) {
    appendEvent(record, 'created', now, options.actor, record.source);
    if (record.status === 'sent' && !record.sentAt) record.sentAt = options.sentAt || now;
  } else {
    appendEvent(record, options.eventType || 'updated', now, options.actor, record.status);
    if (record.status === 'sent' && !record.sentAt) record.sentAt = options.sentAt || now;
  }

  if (TERMINAL_STATUSES.has(record.status)) record.followupPaused = true;

  const result = existing
    ? await store.setJSON(key, record, { onlyIfMatch: current.etag })
    : await store.setJSON(key, record, { onlyIfNew: true });
  if (!result.modified) throw conflict('Ce devis vient d’être modifié ailleurs. Recharge la liste puis réessaie.');
  return record;
}

export async function updateQuoteStatus(quoteNumber, status, options = {}, store = adminQuoteStore()) {
  if (!isQuoteStatus(status)) {
    const error = new Error('Statut de devis invalide.');
    error.statusCode = 400;
    throw error;
  }
  const key = quoteKey(quoteNumber);
  const current = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  if (!current?.data) {
    const error = new Error('Devis introuvable.');
    error.statusCode = 404;
    throw error;
  }
  const now = options.now || new Date().toISOString();
  const record = { ...current.data, status, updatedAt: now, updatedBy: options.actor || '' };
  record.revision = (Number(current.data.revision) || 0) + 1;
  if (status === 'sent') {
    if (!record.sentAt) record.sentAt = now;
    if (options.resumeFollowups) record.followupPaused = false;
  }
  if (TERMINAL_STATUSES.has(status)) record.followupPaused = true;
  appendEvent(record, 'status', now, options.actor, status);
  const result = await store.setJSON(key, record, { onlyIfMatch: current.etag });
  if (!result.modified) throw conflict('Ce devis vient d’être modifié ailleurs. Recharge la liste puis réessaie.');
  return record;
}

export async function setQuoteFollowupPaused(quoteNumber, paused, options = {}, store = adminQuoteStore()) {
  const key = quoteKey(quoteNumber);
  const current = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  if (!current?.data) {
    const error = new Error('Devis introuvable.');
    error.statusCode = 404;
    throw error;
  }
  const now = options.now || new Date().toISOString();
  const record = {
    ...current.data,
    followupPaused: !!paused,
    updatedAt: now,
    updatedBy: options.actor || '',
    revision: (Number(current.data.revision) || 0) + 1,
  };
  appendEvent(record, paused ? 'followup_paused' : 'followup_resumed', now, options.actor);
  const result = await store.setJSON(key, record, { onlyIfMatch: current.etag });
  if (!result.modified) throw conflict('Ce devis vient d’être modifié ailleurs. Recharge la liste puis réessaie.');
  return record;
}

export async function markCentralQuoteFollowup(quoteNumber, stage, options = {}, store = adminQuoteStore()) {
  const current = await store.getWithMetadata(quoteKey(quoteNumber), { type: 'json', consistency: 'strong' });
  if (!current?.data) return null;
  const now = options.now || new Date().toISOString();
  const record = {
    ...current.data,
    followupStage: Math.max(Number(current.data.followupStage) || 0, Number(stage) || 0),
    lastFollowupAt: now,
    followupPaused: (Number(stage) || 0) >= 2,
    updatedAt: now,
    revision: (Number(current.data.revision) || 0) + 1,
  };
  appendEvent(record, 'followup_sent', now, options.actor, `Relance ${stage}`);
  const result = await store.setJSON(quoteKey(quoteNumber), record, { onlyIfMatch: current.etag });
  return result.modified ? record : null;
}

export async function markCentralQuoteReplied(quoteNumber, options = {}, store = adminQuoteStore()) {
  const current = await store.getWithMetadata(quoteKey(quoteNumber), { type: 'json', consistency: 'strong' });
  if (!current?.data) return null;
  const now = options.now || new Date().toISOString();
  const record = {
    ...current.data,
    clientRepliedAt: current.data.clientRepliedAt || now,
    followupPaused: true,
    updatedAt: now,
    revision: (Number(current.data.revision) || 0) + 1,
  };
  appendEvent(record, 'client_replied', now, options.actor);
  const result = await store.setJSON(quoteKey(quoteNumber), record, { onlyIfMatch: current.etag });
  return result.modified ? record : null;
}
