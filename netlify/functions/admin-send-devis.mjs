import { isAdminEmail } from './_admin-access.mjs';
import { getUser } from "@netlify/identity";
import { PROFESSIONAL_MAILBOX, quoteId, recordQuote } from './_quote-followups.mjs';
import { saveQuoteRecord } from './_admin-quotes.mjs';
import { normalizeQuote, validateQuotePayload } from './_quote-data.mjs';

export { normalizeQuote as normalize };

const COMPANY_EMAIL = process.env.CLEAN_CITE_EMAIL || "nettoyage-pro@clean-cite.org";
const COMPANY_PHONE = "07 66 53 61 54";

function json(statusCode, body) {
  return new Response(JSON.stringify(body), {
    status: statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
function escapeHtml(v){return String(v ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;");}
function euro(n){return new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR"}).format(Number(n)||0);}
function frDate(v){if(!v)return "";const d=new Date(`${v}T12:00:00`);return Number.isNaN(d.getTime())?String(v):d.toLocaleDateString("fr-FR");}
function cleanText(v,max=3000){return String(v||"").trim().slice(0,max);}

export function formatQuote(p){
  const rows=p.lines.map(l=>{const detail=cleanText(l.calculationDetail,6000),border=detail?'':'border-bottom:1px solid #e5e7eb;';return `<tr><td style="padding:10px;${border}">${escapeHtml(l.description)}</td><td style="padding:10px;${border}text-align:right">${escapeHtml(l.quantity)}</td><td style="padding:10px;${border}">${escapeHtml(l.unit)}</td><td style="padding:10px;${border}text-align:right">${euro(l.unitPrice)}</td><td style="padding:10px;${border}text-align:right;font-weight:700">${euro(l.total)}</td></tr>${detail?`<tr><td colspan="5" style="padding:0 10px 12px;border-bottom:1px solid #e5e7eb"><div style="padding:10px 12px;border:1px solid #d5dce6;border-radius:7px;background:#f4f6f8;color:#344054;font-size:12px;line-height:1.5"><strong style="display:block;margin-bottom:5px;color:#172033">Détail du calcul :</strong><div style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(detail).replace(/\n/g,"<br>")}</div></div></td></tr>`:''}`}).join("");
  const textLines=p.lines.map(l=>`- ${l.description} : ${l.quantity} ${l.unit} × ${euro(l.unitPrice)} = ${euro(l.total)}${l.calculationDetail?`\n  Détail du calcul :\n${l.calculationDetail}`:''}`).join("\n\n");
  const subject=`Devis Clean-Cité ${p.quoteNumber} — ${p.client.name}`;
  const text=`Bonjour ${p.client.name},\n\nVeuillez trouver ci-dessous votre devis Clean-Cité n° ${p.quoteNumber}.\nDate : ${frDate(p.quoteDate)}\nValable jusqu'au : ${frDate(p.validUntil)}\n\n${textLines}\n\nSous-total HT : ${euro(p.totals.subtotal)}\nRemise : -${euro(p.totals.discount)}\nTotal HT : ${euro(p.totals.ht)}\nTVA ${p.totals.vatRate}% : ${euro(p.totals.vat)}\nTOTAL TTC : ${euro(p.totals.ttc)}${p.totals.depPct?`\nAcompte demandé (${p.totals.depPct}%) : ${euro(p.totals.deposit)}`:""}\n\nObservations : ${p.notes||"Aucune observation particulière."}\n\nConditions : ${p.paymentTerms||"Selon accord avec Clean-Cité."}\n\nPour accepter ou demander une modification, vous pouvez répondre directement à cet e-mail ou contacter Clean-Cité au ${COMPANY_PHONE}.\n\nCordialement,\nClean-Cité\n149 rue de Paris, 93000 Bobigny\nSIRET 989 248 554 00010`;
  const html=`<div style="font-family:Arial,sans-serif;max-width:780px;margin:auto;color:#172033;line-height:1.55"><div style="background:#0B2447;color:white;padding:22px;border-radius:16px 16px 0 0"><div style="font-size:12px;letter-spacing:.1em;color:#e8c780;font-weight:800">CLEAN-CITÉ</div><h1 style="margin:5px 0 2px;font-size:28px">Devis ${escapeHtml(p.quoteNumber)}</h1><div style="color:#dce5ef">Nettoyage professionnel · Bobigny & Île-de-France</div></div><div style="border:1px solid #dfe5ee;border-top:0;padding:24px;border-radius:0 0 16px 16px"><p>Bonjour <strong>${escapeHtml(p.client.name)}</strong>,</p><p>Voici votre devis Clean-Cité établi selon les informations communiquées.</p><table style="width:100%;border-collapse:collapse;margin:18px 0"><tr><td><strong>Date</strong><br>${frDate(p.quoteDate)}</td><td><strong>Valable jusqu'au</strong><br>${frDate(p.validUntil)}</td><td><strong>Lieu</strong><br>${escapeHtml(p.client.address||p.client.city||"À confirmer")}</td></tr></table><table style="width:100%;border-collapse:collapse;margin-top:18px"><thead><tr style="background:#0B2447;color:white"><th style="padding:10px;text-align:left">Désignation</th><th style="padding:10px;text-align:right">Qté</th><th style="padding:10px;text-align:left">Unité</th><th style="padding:10px;text-align:right">PU HT</th><th style="padding:10px;text-align:right">Total HT</th></tr></thead><tbody>${rows}</tbody></table><div style="margin:18px 0 0 auto;max-width:380px"><div style="display:flex;justify-content:space-between;padding:7px"><span>Sous-total HT</span><strong>${euro(p.totals.subtotal)}</strong></div><div style="display:flex;justify-content:space-between;padding:7px"><span>Remise</span><strong>-${euro(p.totals.discount)}</strong></div><div style="display:flex;justify-content:space-between;padding:7px"><span>Total HT</span><strong>${euro(p.totals.ht)}</strong></div><div style="display:flex;justify-content:space-between;padding:7px"><span>TVA ${escapeHtml(p.totals.vatRate)} %</span><strong>${euro(p.totals.vat)}</strong></div><div style="display:flex;justify-content:space-between;padding:13px;background:#0B2447;color:white;border-radius:10px;font-size:18px"><span>Total TTC</span><strong style="color:#e8c780">${euro(p.totals.ttc)}</strong></div>${p.totals.depPct?`<div style="display:flex;justify-content:space-between;padding:9px"><span>Acompte ${p.totals.depPct} %</span><strong>${euro(p.totals.deposit)}</strong></div>`:""}</div>${p.notes?`<h3 style="color:#0B2447">Observations</h3><p>${escapeHtml(p.notes).replace(/\n/g,"<br>")}</p>`:""}<h3 style="color:#0B2447">Conditions</h3><p>${escapeHtml(p.paymentTerms||"Selon accord avec Clean-Cité.").replace(/\n/g,"<br>")}</p><div style="margin-top:24px;background:#f7f2e9;padding:14px;border-radius:10px"><strong>Pour accepter ce devis ou demander une modification</strong><br>Répondez directement à cet e-mail ou contactez Clean-Cité au ${COMPANY_PHONE}.</div><p style="margin-top:26px;font-size:12px;color:#667085">Clean-Cité · 149 rue de Paris, 93000 Bobigny · SIRET 989 248 554 00010 · ${escapeHtml(COMPANY_EMAIL)}</p></div></div>`;
  return {subject,text,html};
}

function mailto(p){const f=formatQuote(p);return `mailto:${encodeURIComponent(p.client.email)}?subject=${encodeURIComponent(f.subject)}&body=${encodeURIComponent(f.text)}`;}

async function sendBrevo(p){
  const f=formatQuote(p);const senderEmail=process.env.BREVO_SENDER_EMAIL||COMPANY_EMAIL;const senderName=process.env.BREVO_SENDER_NAME||"Clean-Cité";
  const body={sender:{email:senderEmail,name:senderName},to:[{email:p.client.email,name:p.client.name}],bcc:[{email:COMPANY_EMAIL,name:"Clean-Cité"}],subject:f.subject,htmlContent:f.html,textContent:f.text,replyTo:{email:COMPANY_EMAIL,name:"Clean-Cité"}};
  const r=await fetch("https://api.brevo.com/v3/smtp/email",{method:"POST",headers:{"Content-Type":"application/json","api-key":process.env.BREVO_API_KEY},body:JSON.stringify(body)});const data=await r.json().catch(()=>({}));if(!r.ok){const e=new Error(data.message||"Erreur Brevo");e.status=r.status;e.details=data;throw e}return data;
}

async function requireAdmin() {
  const user = await getUser();
  if (!user) return { ok: false, response: json(401, { error: "Connexion administrateur requise. Recharge la page puis reconnecte-toi si nécessaire." }) };
  const email = String(user.email || "").trim().toLowerCase();
  if (!isAdminEmail(email)) return { ok: false, response: json(403, { error: "Accès administrateur refusé pour ce compte." }) };
  return { ok: true, user };
}

export default async function handler(req) {
  if (req.method === "OPTIONS") return json(200, { ok: true });
  if (req.method !== "POST") return json(405, { error: "Méthode non autorisée." });

  try {
    const authorization = await requireAdmin();
    if (!authorization.ok) return authorization.response;

    let raw = {};
    try {
      raw = await req.json();
    } catch {
      return json(400, { error: "Données du devis invalides." });
    }

    const problem = validateQuotePayload(raw, { requireEmail: true });
    if (problem) return json(400, { error: problem });
    const p = normalizeQuote(raw);

    const actor = String(authorization.user.email || '').trim().toLowerCase();
    if (!process.env.BREVO_API_KEY) {
      let centralized = false;
      try {
        await saveQuoteRecord(p, { status:'draft', actor, followupPaused:true });
        centralized = true;
      } catch(e) { console.error('quote-central-save-before-manual-send',e); }
      return json(200, {
        sent: false,
        fallback: true,
        centralized,
        message: "Brevo n'est pas configuré.",
        mailto: mailto(p),
      });
    }

    const result = await sendBrevo(p);
    const sentAt = new Date().toISOString();
    let centralized = false;
    let centralQuote = null;
    try {
      centralQuote = await saveQuoteRecord(p, {
        status:'sent',
        markSent:true,
        channel:'email',
        actor,
        now:sentAt,
      });
      centralized = true;
    } catch(e) { console.error('quote-central-save-after-send',e); }
    let followupTracked = false;
    try {
      followupTracked = await recordQuote({
        id:quoteId('admin',`${p.quoteNumber}|${p.client.email}`),source:'admin',email:p.client.email,
        reference:`devis ${p.quoteNumber}`,subject:formatQuote(p).subject,
        sentAt,validUntil:p.validUntil,sentMessageId:result.messageId||''
      }, PROFESSIONAL_MAILBOX);
    } catch(e) { console.error('quote-tracking-after-send',e); }
    return json(200, {
      sent: true,
      message: `Devis ${p.quoteNumber} envoyé à ${p.client.email}.`,
      messageId: result.messageId || null,
      centralized,
      quote: centralQuote,
      followupTracked,
    });
  } catch (e) {
    return json(e.status || 500, {
      error: e.message || "Erreur lors de l'envoi du devis.",
      details: e.details || null,
    });
  }
}
