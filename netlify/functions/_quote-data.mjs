export const QUOTE_STATUSES = Object.freeze([
  'draft',
  'sent',
  'accepted',
  'refused',
  'invoiced',
  'archived',
]);

export const QUOTE_STATUS_LABELS = Object.freeze({
  draft: 'Brouillon',
  sent: 'Envoyé',
  accepted: 'Accepté',
  refused: 'Refusé',
  invoiced: 'Facturé',
  archived: 'Archivé',
});

const cleanText = (value, max = 3000) => String(value ?? '').trim().slice(0, max);
const clampPercent = (value) => Math.min(100, Math.max(0, Number(value) || 0));

export function isQuoteStatus(value) {
  return QUOTE_STATUSES.includes(String(value || ''));
}

export function validateQuotePayload(payload, { requireEmail = false } = {}) {
  if (!payload || typeof payload !== 'object') return 'Données de devis invalides.';
  if (!cleanText(payload.quoteNumber, 80)) return 'Numéro de devis manquant.';
  if (!payload.client || !cleanText(payload.client.name, 200)) return 'Nom du client manquant.';
  if (requireEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanText(payload.client.email, 254))) {
    return 'E-mail client invalide.';
  }
  if (!Array.isArray(payload.lines) || !payload.lines.length || payload.lines.length > 25) {
    return 'Le devis doit contenir entre 1 et 25 lignes.';
  }
  for (const line of payload.lines) {
    if (!cleanText(line.description, 500) || !(Number(line.quantity) > 0) || Number(line.unitPrice) < 0) {
      return 'Une ligne du devis est invalide.';
    }
  }
  return '';
}

export function normalizeQuote(payload = {}) {
  const lines = (Array.isArray(payload.lines) ? payload.lines : []).slice(0, 25).map((line) => {
    const quantity = Number(line.quantity) || 0;
    const unitPrice = Number(line.unitPrice) || 0;
    return {
      description: cleanText(line.description, 500),
      quantity,
      unit: cleanText(line.unit, 60),
      unitPrice,
      total: quantity * unitPrice,
      calculationDetail: cleanText(line.calculationDetail, 6000),
    };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.total, 0);
  const discPct = clampPercent(payload.totals?.discPct);
  const discount = subtotal * discPct / 100;
  const ht = subtotal - discount;
  const vatRate = clampPercent(payload.totals?.vatRate);
  const vat = ht * vatRate / 100;
  const ttc = ht + vat;
  const depPct = clampPercent(payload.totals?.depPct);

  return {
    quoteNumber: cleanText(payload.quoteNumber, 80),
    quoteDate: cleanText(payload.quoteDate, 20),
    validUntil: cleanText(payload.validUntil, 20),
    client: {
      name: cleanText(payload.client?.name, 200),
      email: cleanText(payload.client?.email, 254).toLowerCase(),
      phone: cleanText(payload.client?.phone, 80),
      city: cleanText(payload.client?.city, 160),
      address: cleanText(payload.client?.address, 300),
    },
    lines,
    totals: {
      subtotal,
      discPct,
      discount,
      ht,
      vatRate,
      vat,
      ttc,
      depPct,
      deposit: ttc * depPct / 100,
    },
    notes: cleanText(payload.notes, 5000),
    paymentTerms: cleanText(payload.paymentTerms, 5000),
  };
}

export function addDaysIso(value, days) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

export function nextFollowupAtFor(record) {
  if (!record || record.status !== 'sent' || record.followupPaused || isQuoteExpired(record)) return null;
  const stage = Number(record.followupStage) || 0;
  if (stage >= 2) return null;
  const base = record.lastFollowupAt || record.sentAt;
  return base ? addDaysIso(base, 7) : null;
}

export function isQuoteExpired(record, now = new Date()) {
  if (!record || record.status !== 'sent' || !record.validUntil) return false;
  const validUntil = new Date(`${record.validUntil}T23:59:59`);
  return !Number.isNaN(validUntil.getTime()) && validUntil < now;
}

export function quoteSummary(record, now = new Date()) {
  return {
    quoteNumber: record.quoteNumber,
    quoteDate: record.quoteDate || '',
    validUntil: record.validUntil || '',
    clientName: record.client?.name || '',
    clientEmail: record.client?.email || '',
    clientPhone: record.client?.phone || '',
    clientCity: record.client?.city || '',
    totalTtc: Number(record.totals?.ttc) || 0,
    status: record.status || 'draft',
    expired: isQuoteExpired(record, now),
    sentAt: record.sentAt || null,
    sentCount: Number(record.sentCount) || 0,
    followupStage: Number(record.followupStage) || 0,
    followupPaused: !!record.followupPaused,
    lastFollowupAt: record.lastFollowupAt || null,
    clientRepliedAt: record.clientRepliedAt || null,
    nextFollowupAt: nextFollowupAtFor(record),
    createdAt: record.createdAt || null,
    updatedAt: record.updatedAt || null,
    revision: Number(record.revision) || 0,
    source: record.source || 'admin',
  };
}
