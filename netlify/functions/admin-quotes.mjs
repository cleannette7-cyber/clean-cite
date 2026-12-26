import { getUser } from '@netlify/identity';
import { isAdminEmail } from './_admin-access.mjs';
import {
  getQuoteRecord,
  listQuoteSummaries,
  markCentralQuoteFollowup,
  saveQuoteRecord,
  setQuoteFollowupPaused,
  updateQuoteStatus,
} from './_admin-quotes.mjs';
import { quoteSummary } from './_quote-data.mjs';
import {
  PROFESSIONAL_MAILBOX,
  markQuoteFollowupSent,
  quoteId,
  recordQuote,
  setQuoteFollowupState,
} from './_quote-followups.mjs';

const COMPANY_EMAIL = process.env.CLEAN_CITE_EMAIL || 'nettoyage-pro@clean-cite.org';
const COMPANY_PHONE = '07 66 53 61 54';

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

const clean = (value, max = 1000) => String(value ?? '').trim().slice(0, max);
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(value, 254));
const esc = (value) => clean(value, 5000)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
const euro = (value) => new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'EUR',
}).format(Number(value) || 0);

async function requireAdmin() {
  const user = await getUser();
  if (!user) return { ok: false, response: json(401, { error: 'Connexion administrateur requise.' }) };
  const email = String(user.email || '').trim().toLowerCase();
  if (!isAdminEmail(email)) return { ok: false, response: json(403, { error: 'Accès administrateur refusé.' }) };
  return { ok: true, user, email };
}

function followupId(record) {
  return quoteId('admin', `${record.quoteNumber}|${record.client.email}`);
}

async function syncFollowup(record, { reset = false } = {}) {
  if (!validEmail(record.client?.email)) return false;
  const id = followupId(record);
  if (record.status !== 'sent') {
    await setQuoteFollowupState(id, 'stopped', PROFESSIONAL_MAILBOX).catch(() => null);
    return false;
  }
  if (record.followupPaused || record.clientRepliedAt) {
    await setQuoteFollowupState(id, 'paused', PROFESSIONAL_MAILBOX).catch(() => null);
    return false;
  }
  if (reset) {
    await recordQuote({
      id,
      source: 'admin',
      email: record.client.email,
      reference: `devis ${record.quoteNumber}`,
      subject: `Devis Clean-Cité ${record.quoteNumber} — ${record.client.name}`,
      sentAt: record.sentAt || new Date().toISOString(),
      validUntil: record.validUntil || '',
    }, PROFESSIONAL_MAILBOX);
    return true;
  }
  const existing = await setQuoteFollowupState(id, 'pending', PROFESSIONAL_MAILBOX).catch(() => null);
  if (existing) return true;
  await recordQuote({
    id,
    source: 'admin',
    email: record.client.email,
    reference: `devis ${record.quoteNumber}`,
    subject: `Devis Clean-Cité ${record.quoteNumber} — ${record.client.name}`,
    sentAt: record.sentAt || new Date().toISOString(),
      validUntil: record.validUntil || '',
  }, PROFESSIONAL_MAILBOX);
  if ((Number(record.followupStage) || 0) > 0 && record.lastFollowupAt) {
    await markQuoteFollowupSent(id, record.followupStage, record.lastFollowupAt, '', PROFESSIONAL_MAILBOX).catch(() => null);
  }
  return true;
}

function followupContent(record, stage) {
  const subject = `Re: Devis Clean-Cité ${record.quoteNumber} — ${record.client.name}`;
  const intro = stage === 1
    ? `Nous revenons vers vous concernant notre devis ${record.quoteNumber}, d’un montant de ${euro(record.totals?.ttc)} TTC. L’avez-vous bien reçu ?`
    : `Nous faisons un dernier suivi concernant notre devis ${record.quoteNumber}, d’un montant de ${euro(record.totals?.ttc)} TTC.`;
  const text = `Bonjour ${record.client.name},\n\n${intro}\n\nNous restons disponibles pour toute question ou adaptation de la prestation. Vous pouvez répondre directement à cet e-mail ou nous contacter au ${COMPANY_PHONE}.\n\nCordialement,\nClean-Cité\n149 rue de Paris, 93000 Bobigny`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:680px;margin:auto;color:#172033;line-height:1.6"><p>Bonjour <strong>${esc(record.client.name)}</strong>,</p><p>${esc(intro)}</p><p>Nous restons disponibles pour toute question ou adaptation de la prestation. Vous pouvez répondre directement à cet e-mail ou nous contacter au <strong>${COMPANY_PHONE}</strong>.</p><p>Cordialement,<br><strong>Clean-Cité</strong><br>149 rue de Paris, 93000 Bobigny</p></div>`;
  return { subject, text, html };
}

async function sendManualFollowup(record, stage) {
  const content = followupContent(record, stage);
  if (!process.env.BREVO_API_KEY) {
    return {
      sent: false,
      fallback: true,
      mailto: `mailto:${encodeURIComponent(record.client.email)}?subject=${encodeURIComponent(content.subject)}&body=${encodeURIComponent(content.text)}`,
      message: 'Brevo n’est pas configuré : ouverture de l’e-mail manuel. La relance ne sera pas marquée comme envoyée.',
    };
  }
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': process.env.BREVO_API_KEY,
    },
    body: JSON.stringify({
      sender: { email: process.env.BREVO_SENDER_EMAIL || COMPANY_EMAIL, name: 'Clean-Cité' },
      to: [{ email: record.client.email, name: record.client.name }],
      bcc: [{ email: COMPANY_EMAIL, name: 'Clean-Cité' }],
      subject: content.subject,
      htmlContent: content.html,
      textContent: content.text,
      replyTo: { email: COMPANY_EMAIL, name: 'Clean-Cité' },
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'Erreur Brevo lors de la relance.');
  return { sent: true, messageId: data.messageId || '' };
}

export default async function handler(req) {
  if (req.method !== 'POST') return json(405, { error: 'Méthode non autorisée.' });

  try {
    const authorization = await requireAdmin();
    if (!authorization.ok) return authorization.response;

    let body = {};
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'JSON invalide.' });
    }

    if (body.action === 'health') {
      const quotes = await listQuoteSummaries({ limit: 1 });
      return json(200, { ok: true, storage: 'netlify-blobs', sample: quotes.length });
    }

    if (body.action === 'list') {
      return json(200, { quotes: await listQuoteSummaries({ limit: body.limit }) });
    }

    if (body.action === 'get') {
      const quote = await getQuoteRecord(body.quoteNumber);
      if (!quote) return json(404, { error: 'Devis introuvable.' });
      return json(200, { quote, summary: quoteSummary(quote) });
    }

    if (body.action === 'save') {
      const quote = await saveQuoteRecord(body.quote || {}, {
        status: body.status,
        expectedRevision: body.expectedRevision,
        source: body.source || 'admin',
        actor: authorization.email,
        followupPaused: body.followupPaused,
      });
      let followupTracked = false;
      try { followupTracked = await syncFollowup(quote); } catch (error) { console.error('quote-followup-sync', error); }
      return json(200, { quote, summary: quoteSummary(quote), followupTracked });
    }

    if (body.action === 'import') {
      const items = Array.isArray(body.quotes) ? body.quotes.slice(0, 20) : [];
      let imported = 0;
      let skipped = 0;
      const errors = [];
      for (const item of items) {
        try {
          const existing = await getQuoteRecord(item.quoteNumber);
          if (existing) {
            skipped++;
            continue;
          }
          await saveQuoteRecord(item, {
            status: 'draft',
            source: 'local-import',
            actor: authorization.email,
            followupPaused: true,
            eventType: 'imported',
          });
          imported++;
        } catch (error) {
          errors.push({ quoteNumber: clean(item?.quoteNumber, 80), error: error.message || 'Import impossible.' });
        }
      }
      return json(200, { imported, skipped, errors, quotes: await listQuoteSummaries() });
    }

    if (body.action === 'status') {
      const quote = await updateQuoteStatus(body.quoteNumber, body.status, {
        actor: authorization.email,
        resumeFollowups: body.status === 'sent',
      });
      let followupTracked = false;
      try { followupTracked = await syncFollowup(quote); } catch (error) { console.error('quote-status-followup-sync', error); }
      return json(200, { quote, summary: quoteSummary(quote), followupTracked });
    }

    if (body.action === 'followup_pause') {
      const quote = await setQuoteFollowupPaused(body.quoteNumber, !!body.paused, {
        actor: authorization.email,
      });
      let followupTracked = false;
      try { followupTracked = await syncFollowup(quote); } catch (error) { console.error('quote-pause-followup-sync', error); }
      return json(200, { quote, summary: quoteSummary(quote), followupTracked });
    }

    if (body.action === 'manual_followup') {
      const quote = await getQuoteRecord(body.quoteNumber);
      if (!quote) return json(404, { error: 'Devis introuvable.' });
      if (quote.status !== 'sent') return json(400, { error: 'Seul un devis envoyé peut être relancé.' });
      if (!validEmail(quote.client?.email)) return json(400, { error: 'E-mail client manquant ou invalide.' });
      if (quote.clientRepliedAt) return json(400, { error: 'Le client a déjà répondu : les relances sont arrêtées.' });
      const stage = (Number(quote.followupStage) || 0) + 1;
      if (stage > 2) return json(400, { error: 'Les deux relances prévues ont déjà été envoyées.' });
      if (quote.lastFollowupAt && Date.now() - Date.parse(quote.lastFollowupAt) < 24 * 60 * 60 * 1000 && !body.force) {
        return json(409, { error: 'Une relance a déjà été envoyée il y a moins de 24 heures.' });
      }
      const sent = await sendManualFollowup(quote, stage);
      if (!sent.sent) return json(200, sent);
      const now = new Date().toISOString();
      const updated = await markCentralQuoteFollowup(quote.quoteNumber, stage, {
        now,
        actor: authorization.email,
      });
      try {
        await syncFollowup({ ...quote, followupStage: stage, lastFollowupAt: now, followupPaused: stage >= 2 });
        await markQuoteFollowupSent(followupId(quote), stage, now, sent.messageId || '', PROFESSIONAL_MAILBOX);
      } catch (error) {
        console.error('manual-followup-tracking-sync', error);
      }
      return json(200, {
        sent: true,
        message: `Relance ${stage} envoyée à ${quote.client.email}.`,
        quote: updated,
        summary: updated ? quoteSummary(updated) : null,
      });
    }

    return json(400, { error: 'Action inconnue.' });
  } catch (error) {
    console.error('admin-quotes', error);
    return json(error.statusCode || 500, { error: error.message || 'Erreur serveur.' });
  }
}
