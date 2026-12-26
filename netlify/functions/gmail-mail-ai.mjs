import { isAdminEmail } from './_admin-access.mjs';
import { getUser } from '@netlify/identity';
import {
  fetchImageAttachments,
  fetchMessage,
  getConnection,
  getSettings,
  gmailFetch,
  headerMap,
  mailStore,
  saveSettings,
  toB64url,
  extractEmail,
  sendGmailMail,
  activeMailbox, resolveMailboxId, withMailbox,
} from './_gmail-common.mjs';
import { quoteFromAnalysis, prequoteText, prequotePdf, newMessageText } from './_prequote.mjs';
import { quoteId, quoteStatusList, recordQuote, runFollowups, setQuotePaused } from './_quote-followups.mjs';

const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const json = (status, data) => new Response(JSON.stringify(data), { status, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'} });

const COMPANY_CONTEXT = `
Tu es l'assistant e-mail professionnel de Clean-Cité, entreprise de nettoyage professionnel basée à Bobigny (93), intervenant en Île-de-France.
Coordonnées : Clean-Cité, 149 rue de Paris, 93000 Bobigny, 07 66 53 61 54.

Les tarifs sont exclusivement calculés côté serveur avec la grille du calculateur public.
N'écris jamais de montant toi-même : le pré-devis vérifié remplacera ta proposition si toutes les informations sont présentes.

Règles absolues :
- Répondre en français, ton professionnel, humain, cordial, bref et clair.
- Ne JAMAIS mettre de signature, de formule finale « Cordialement » ni les coordonnées de Clean-Cité dans replyBody : la signature officielle est ajoutée automatiquement au moment de l'envoi.
- Ne jamais inventer une information manquante.
- Ne jamais annoncer un prix ferme à partir de simples informations ou photos : parler d'estimation indicative et demander les éléments manquants.
- Pour un chantier en cours, demander agents, heures/jour et nombre de jours si manquants.
- Pour un Airbnb, demander surface en m², niveaux, chambres, salles d’eau/douches, WC, cuisines, salons/séjours, nombre de rotations, ville et fréquence si ces informations manquent. Demander aussi la disponibilité du linge propre si utile.
- Pour une fin de chantier au m², demander surface et niveau d'encrassement si manquants.
- Pour les poubelles, demander nombre de bacs et passages/semaine si manquants.
- Pour les parties communes, demander nombre d'étages/halls, fréquence et présence d'un local poubelles si utile.
- Les pièces jointes photo peuvent aider à qualifier l'état visible, mais ne permettent jamais d'inventer la surface, l'accès ou les zones hors champ.
- Une demande de devis peut recevoir automatiquement un accusé de réception ou des questions complémentaires sans prix, sous réserve de validation et sans remise ni engagement contractuel.
- Ne pas envoyer de geste commercial, remise, avoir, modification de facture ou engagement contractuel sans validation humaine.
- En cas de réclamation, litige, facture, paiement, demande de remise, dommage, urgence sensible ou demande juridique : classer comme validation humaine obligatoire.
`;

async function requireAdmin() {
  const u = await getUser();
  if (!u) return { ok:false, response:json(401,{error:'Connexion administrateur requise.'}) };
  if (!isAdminEmail(u.email)) return { ok:false, response:json(403,{error:'Accès administrateur refusé.'}) };
  return { ok:true, user:u };
}

function parseFromName(v) {
  const s = String(v||'').trim();
  const m = s.match(/^\s*"?([^"<]+?)"?\s*</);
  return (m ? m[1] : s.split('@')[0]).trim().slice(0,120);
}

function cleanSubject(s) {
  return String(s||'').replace(/^(re|fw|fwd)\s*:\s*/i,'').trim().slice(0,300);
}

async function listMessages(q, maxResults=20) {
  const query = String(q || 'in:inbox -from:me newer_than:30d').slice(0,500);
  const list = await gmailFetch(`/messages?maxResults=${Math.max(1,Math.min(30,Number(maxResults)||20))}&q=${encodeURIComponent(query)}`);
  const ids = (list.messages || []).slice(0,30);
  const store = mailStore();
  const items = await Promise.all(ids.map(async ({id,threadId}) => {
    try {
      const m = await gmailFetch(`/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID`);
      const h = headerMap(m.payload?.headers || []);
      const processed = await store.get(`processed/${id}`,{type:'json'}).catch(()=>null);
      return {
        id, threadId: threadId || m.threadId,
        from:h.from||'', subject:h.subject||'(Sans objet)', date:h.date||'',
        snippet:m.snippet||'', unread:(m.labelIds||[]).includes('UNREAD'),
        processed:!!processed, processedAt:processed?.sentAt||'', processedMode:processed?.mode||''
      };
    } catch { return null; }
  }));
  return items.filter(Boolean);
}

function safeJsonParse(text) {
  const raw = String(text||'').trim().replace(/^```json\s*/i,'').replace(/```$/,'').trim();
  try { return JSON.parse(raw); } catch {}
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a>=0 && b>a) { try { return JSON.parse(raw.slice(a,b+1)); } catch {} }
  return null;
}

export function geminiQuotaError(response, data) {
  if (response.status !== 429) return null;
  const details = Array.isArray(data?.error?.details) ? data.error.details : [];
  const retryInfo = details.find(detail => /[/.]RetryInfo$/.test(String(detail?.['@type'] || '')));
  const retryText = String(retryInfo?.retryDelay || data?.error?.message || '');
  const retryMatch = retryText.match(/(?:please retry in\s*)?(\d+(?:\.\d+)?)\s*s(?:econds?)?/i);
  const retryAfterSeconds = retryMatch ? Math.ceil(Number(retryMatch[1])) : 60;
  const error = new Error(`Limite Gemini atteinte. Réessaie la génération dans environ ${retryAfterSeconds} secondes. Si elle reste bloquée, vérifie les quotas de ton projet dans Google AI Studio.`);
  error.code = 'GEMINI_QUOTA';
  error.retryAfterSeconds = retryAfterSeconds;
  return error;
}

async function extractQuoteFacts(message) {
  const prompt = `Extrais uniquement les faits explicitement présents dans l'e-mail ci-dessous pour un pré-devis Clean-Cité. JSON uniquement.\nPour chaque champ de quoteData, renvoie sa valeur ou null si absente. quoteEvidence doit contenir, pour chaque champ non nul, un court fragment EXACT recopié de l'objet ou du corps de l'e-mail qui prouve à la fois le nombre et son unité/objet (ex : "140 m²", "3 niveaux", "2 salles d'eau"). Les chiffres dans les tarifs de Clean-Cité ne sont pas des données du client. Pour surfaceScope, écris "total" uniquement si le texte précise une surface totale/au total ; sinon null. Pour Airbnb, si plusieurs niveaux sont mentionnés, ne multiplie JAMAIS la surface donnée par les niveaux : demande sa portée. service parmi bureaux, fin_chantier, chantier_cours, poubelles, airbnb, ou null si ambigu. frequency unique ou regulier. Pour bureaux réguliers, periodUnit vaut semaine ou mois, uniquement si précisé. condition leger, standard ou tres_sale. Tous les nombres doivent être numériques. Ne déduis aucun zéro ni aucun 1 implicite.\nFormat : {"quoteData":{"service":null,"surface":null,"frequency":null,"passages":null,"periodUnit":null,"condition":null,"bins":null,"binPasses":null,"agents":null,"hours":null,"days":null,"levels":null,"rotations":null,"bedrooms":null,"bathrooms":null,"toilets":null,"kitchens":null,"livingRooms":null,"surfaceScope":null,"city":null},"quoteEvidence":{}}\nE-MAIL :\nObjet : ${message.subject}\nCorps : ${newMessageText(message.body||message.snippet)}`;
  const response=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:{temperature:0,maxOutputTokens:1600,responseMimeType:'application/json',thinkingConfig:{thinkingBudget:0}}})
  });
  const result=await response.json().catch(()=>({}));
  if (!response.ok) {
    const quota = geminiQuotaError(response,result);
    if (quota) throw quota;
    return null;
  }
  return safeJsonParse(result?.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join(''));
}

function serverAutoGuard(message, ai) {
  const original = `${message.subject}\n${message.body}`;
  const reply = String(ai.replyBody||'');
  const from = String(message.from||'').toLowerCase();
  const h = message.headers || {};

  // Évite les boucles automatiques, newsletters et robots.
  if (/(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notification)/i.test(from)) return false;
  if (String(h['auto-submitted']||'').toLowerCase() && String(h['auto-submitted']).toLowerCase() !== 'no') return false;
  if (/(bulk|list|junk)/i.test(String(h.precedence||'')) || h['list-id']) return false;

  // Ces sujets restent toujours sous validation humaine.
  const riskyOriginal = /(facture|avoir|remise|geste commercial|réclamation|plainte|litige|paiement|impay|dommage|accident|contrat|annul|juridique|avocat|mise en demeure|responsabilit|sinistre)/i.test(original);
  if (riskyOriginal) return false;

  const category = String(ai.category||'');
  const safeCategory = ['information_simple','accuse_reception','devis'].includes(category);
  if (!safeCategory || ai.autoSuggested !== true) return false;
  if (!['low','medium'].includes(String(ai.risk||''))) return false;

  // Une demande de devis peut être automatique, mais jamais avec un engagement ferme.
  const forbiddenReply = /(prix ferme|tarif définitif|devis définitif|nous vous accordons|remise de|avoir de|engagement ferme|commande confirmée|contrat accepté|responsabilité reconnue)/i.test(reply);
  if (forbiddenReply) return false;

  // Si un montant est donné automatiquement, il doit être explicitement présenté comme indicatif.
  const hasAmount = /(?:\d[\d\s.,]*\s?(?:€|euros?)|€\s?\d)/i.test(reply);
  if (hasAmount && !/(indicatif|indicative|estimation|pré-estimation|à titre indicatif|sous réserve)/i.test(reply)) return false;

  return true;
}

async function generateAiDraft(message) {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY n’est pas configurée dans Netlify.');
  const images = await fetchImageAttachments(message).catch(()=>[]);
  const prompt = `Analyse cet e-mail reçu et prépare une réponse Clean-Cité.\n\nEXPÉDITEUR : ${message.from}\nOBJET : ${message.subject}\nMESSAGE :\n${message.body || message.snippet || '(message vide)'}\n\nRéponds uniquement avec un JSON valide :\n{\n  "category":"information_simple|accuse_reception|devis|facture|reclamation|paiement|autre",\n  "risk":"low|medium|high",\n  "autoSuggested":true|false,\n  "reason":"raison courte",\n  "replySubject":"objet de réponse",\n  "replyBody":"corps de la réponse sans signature excessive",\n  "missingInfo":["..."],\n  "photoNotes":"observation éventuelle des photos jointes, sinon chaîne vide"\n}\n\nUne réponse automatique peut être suggérée pour : (1) une information générale simple, (2) un accusé de réception, ou (3) une demande de devis lorsque la réponse reste indicative, demande les précisions utiles et ne comporte aucun engagement ferme. Les factures, paiements, réclamations, remises, avoirs, litiges et modifications contractuelles restent toujours manuels. Ne mets AUCUNE signature dans replyBody.`;
  const parts = [{text:prompt}];
  for (const img of images) parts.push({inlineData:{mimeType:img.mimeType,data:img.data}});
  const responseJsonSchema = {
    type:'object',
    additionalProperties:false,
    required:['category','risk','autoSuggested','reason','replySubject','replyBody','missingInfo','photoNotes'],
    properties:{
      category:{type:'string',enum:['information_simple','accuse_reception','devis','facture','reclamation','paiement','autre']},
      risk:{type:'string',enum:['low','medium','high']},
      autoSuggested:{type:'boolean'},
      reason:{type:'string'},
      replySubject:{type:'string'},
      replyBody:{type:'string'},
      missingInfo:{type:'array',items:{type:'string'}},
      photoNotes:{type:'string'}
    }
  };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`,{
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      systemInstruction:{parts:[{text:COMPANY_CONTEXT}]},
      contents:[{role:'user',parts}],
      generationConfig:{
        temperature:0.15,
        maxOutputTokens:2400,
        responseMimeType:'application/json',
        responseJsonSchema,
        thinkingConfig:{thinkingBudget:0}
      }
    })
  });
  const d = await r.json().catch(()=>({}));
  if (!r.ok) throw geminiQuotaError(r,d) || new Error(d?.error?.message || 'Erreur Gemini.');
  const candidate = d?.candidates?.[0] || null;
  const text = candidate?.content?.parts?.filter(p=>typeof p?.text==='string').map(p=>p.text).join('').trim() || '';
  let ai = safeJsonParse(text);

  // Secours : si Gemini renvoie du texte JSON incomplet ou aucun texte final,
  // on fait une seconde tentative très courte, sans réflexion, en texte brut.
  if (!ai?.replyBody) {
    const finish = candidate?.finishReason || '';
    const block = d?.promptFeedback?.blockReason || '';
    const fallbackPrompt = `Rédige uniquement la réponse e-mail que Clean-Cité doit envoyer au client, en français, sans JSON et sans commentaire.\n\nExpéditeur : ${message.from}\nObjet : ${message.subject}\nMessage :\n${message.body || message.snippet || '(message vide)'}\n\nSi des informations manquent pour chiffrer précisément, pose les questions nécessaires. Ne donne pas de prix ferme. N'ajoute aucune signature ni formule « Cordialement » à la fin.`;
    const fr = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`,{
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        systemInstruction:{parts:[{text:COMPANY_CONTEXT}]},
        contents:[{role:'user',parts:[{text:fallbackPrompt}]}],
        generationConfig:{temperature:0.2,maxOutputTokens:1200,thinkingConfig:{thinkingBudget:0}}
      })
    });
    const fd = await fr.json().catch(()=>({}));
    if (!fr.ok) {
      const quota = geminiQuotaError(fr,fd);
      if (quota) throw quota;
    }
    if (fr.ok) {
      const ftext = fd?.candidates?.[0]?.content?.parts?.filter(p=>typeof p?.text==='string').map(p=>p.text).join('').trim() || '';
      if (ftext) {
        const risky = /(devis|prix|tarif|€|euro|facture|paiement|réclamation|plainte|litige|remise|avoir)/i.test(`${message.subject}\n${message.body}`);
        ai = {
          category: risky ? 'devis' : 'autre',
          risk: risky ? 'medium' : 'low',
          autoSuggested: risky ? false : true,
          reason:`Brouillon généré en mode de secours${finish?` (première génération : ${finish})`:''}${block?` (blocage : ${block})`:''}.`,
          replySubject:`Re: ${cleanSubject(message.subject)}`,
          replyBody:ftext,
          missingInfo:[],
          photoNotes:''
        };
      }
    }
  }

  if (!ai?.replyBody) {
    const finish = candidate?.finishReason || 'INCONNU';
    const block = d?.promptFeedback?.blockReason || '';
    const detail = block ? ` Blocage : ${block}.` : '';
    throw new Error(`Gemini n’a pas produit de réponse exploitable (fin : ${finish}).${detail}`);
  }
  ai.category = String(ai.category||'autre');
  ai.risk = ['low','medium','high'].includes(ai.risk) ? ai.risk : 'medium';
  ai.replySubject = String(ai.replySubject || `Re: ${cleanSubject(message.subject)}`).slice(0,300);
  ai.replyBody = stripGeneratedSignature(String(ai.replyBody||'')).slice(0,8000);
  ai.missingInfo = Array.isArray(ai.missingInfo) ? ai.missingInfo.slice(0,5).map(String) : [];
  ai.photoNotes = String(ai.photoNotes||'').slice(0,1500);
  if (ai.category === 'devis') {
    let facts=null;
    try { facts=await extractQuoteFacts(message); }
    catch(e) { if (e.code === 'GEMINI_QUOTA') throw e; }
    if (facts) {
      ai.quoteData=facts.quoteData; ai.quoteEvidence=facts.quoteEvidence;
      ai.prequote=quoteFromAnalysis(message,facts);
    }
    if (ai.prequote?.complete) {
      ai.replyBody=prequoteText(ai.prequote);
      ai.replySubject=`Re: ${cleanSubject(message.subject)}`;
      ai.reason='Pré-devis calculé depuis la grille du site ; montant et informations justifiés dans le message.';
    } else {
      const missing=ai.prequote?.missing?.slice(0,6) || ai.missingInfo.slice(0,6);
      ai.replyBody=`Bonjour,\n\nMerci pour votre demande de devis. Nous l'avons bien reçue. Pour préparer une estimation adaptée, pourriez-vous nous préciser ${missing.length ? missing.join(', ') : 'la prestation, la surface, la ville et les informations nécessaires au chiffrage'} ?\n\nNous reviendrons vers vous dès réception de ces éléments.`;
    }
  }
  ai.autoEligible = serverAutoGuard(message, ai);
  ai.imagesAnalyzed = images.length;
  return ai;
}

function stripGeneratedSignature(value) {
  let text = String(value||'').replace(/\r\n/g,'\n').trim();
  // Gemini n'est pas censé signer, mais on nettoie défensivement les signatures
  // générées afin qu'une seule signature officielle soit ajoutée par le serveur.
  text = text.replace(/\n{1,3}(?:(?:bien\s+)?cordialement|sinc[eè]res?\s+salutations|respectueusement|bonne\s+journ[eé]e)[,\s]*\n[\s\S]{0,700}$/i, '').trim();
  text = text.replace(/\n{1,3}(?:l[’']?[ée]quipe\s+)?clean[-–— ]?cit[ée][\s\S]{0,500}$/i, '').trim();
  return text;
}

function encodeMimeHeader(value) {
  const clean = String(value||'').replace(/[\r\n]+/g,' ').trim();
  if (!clean) return '';
  // RFC 2047 : évite « Clean-CitÃ© » dans Gmail et protège tous les accents.
  return `=?UTF-8?B?${Buffer.from(clean,'utf8').toString('base64')}?=`;
}

function replyRaw(message, body, subject, senderEmail) {
  const to = extractEmail(message.replyTo) || extractEmail(message.from);
  if (!to) throw new Error('Adresse de réponse du client introuvable.');
  if (!String(body||'').trim()) throw new Error('Réponse vide.');
  const subj = String(subject||`Re: ${cleanSubject(message.subject)}`).replace(/[\r\n]/g,' ').slice(0,300);
  const refs = [message.references, message.messageIdHeader].filter(Boolean).join(' ').replace(/[\r\n]/g,' ');
  const msgId = String(message.messageIdHeader||'').replace(/[\r\n]/g,' ');
  const text = stripGeneratedSignature(body);
  const headers = [
    `From: ${encodeMimeHeader('Clean-Cité')} <${senderEmail}>`,
    `To: ${to}`,
    `Subject: ${encodeMimeHeader(subj)}`,
    ...(msgId ? [`In-Reply-To: ${msgId}`] : []),
    ...(refs ? [`References: ${refs}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    '',
    'Cordialement,',
    `L’équipe Clean-Cité`,
    '07 66 53 61 54',
    '149 rue de Paris, 93000 Bobigny',
  ].join('\r\n');
  return { raw:toB64url(headers), to };
}

async function sendReply(message, body, subject, mode='manual', prequote=null) {
  const conn = await getConnection();
  if (!conn?.email) throw new Error('Gmail n’est pas connecté.');
  const built = replyRaw(message, body, subject, conn.email);
  const store=mailStore();
  const pdf=prequote ? await prequotePdf(prequote,`PRE-${message.id.slice(0,12).toUpperCase()}`) : null;
  if (mode!=='manual' || prequote) {
    const claim=await store.setJSON(`send-claims/${message.id}`,{claimedAt:new Date().toISOString(),mode},{onlyIfNew:true});
    if (!claim.modified) throw new Error('Ce message a déjà fait l’objet d’un envoi ou d’une tentative. Vérifie Gmail avant de réessayer.');
  }
  const sent = prequote
    ? await sendGmailMail({to:built.to,subject,body:`${/^bonjour\b/i.test(String(body).trim())?'':'Bonjour,\n\n'}${stripGeneratedSignature(body)}\n\nCordialement,\nL'équipe Clean-Cité\n07 66 53 61 54`,threadId:message.threadId,inReplyTo:message.messageIdHeader,references:[message.references,message.messageIdHeader].filter(Boolean).join(' '),attachment:{bytes:pdf}})
    : await gmailFetch('/messages/send',{method:'POST',body:JSON.stringify({raw:built.raw,threadId:message.threadId})});
  await mailStore().setJSON(`processed/${message.id}`,{
    sentAt:new Date().toISOString(), mode, sentMessageId:sent.id||'', to:built.to, subject:String(subject||''),
  });
  if (prequote) {
    try { sent.followupTracked=await recordQuote({id:quoteId('gmail',message.id),source:'gmail',email:built.to,reference:`pré-devis PRE-${message.id.slice(0,12).toUpperCase()}`,subject:subject||`Pré-devis Clean-Cité`,threadId:sent.threadId||message.threadId,sentMessageId:sent.id}); }
    catch(e) { console.error('prequote-sent-tracking-failed',e); sent.followupTracked=false; }
  }
  return sent;
}

async function autoProcessInternal() {
  const settings = await getSettings();
  if (!(settings.mode === 'semi' && settings.autoSimple)) return {enabled:false,checked:0,sent:0,skipped:0};
  const conn = await getConnection();
  if (!conn?.refreshToken) return {enabled:true,connected:false,checked:0,sent:0,skipped:0};
  const store=mailStore();
  const cooldown=await store.get('gemini-quota-cooldown',{type:'json'}).catch(()=>null);
  if (Date.parse(cooldown?.until) > Date.now()) {
    return {enabled:true,connected:true,pausedForQuota:true,retryAt:cooldown.until,checked:0,sent:0,skipped:0};
  }
  const list = await listMessages(settings.query, settings.maxPerRun);
  let checked=0,sent=0,skipped=0;
  for (const item of list) {
    if (checked >= settings.maxPerRun) break;
    if (item.processed) { skipped++; continue; }
    checked++;
    try {
      const message = await fetchMessage(item.id);
      let ai=await store.get(`drafts/${item.id}`,{type:'json'}).catch(()=>null);
      if (!ai?.replyBody) {
        ai = await generateAiDraft(message);
        await store.setJSON(`drafts/${item.id}`,{...ai,generatedAt:new Date().toISOString()});
      }
      if (ai.autoEligible) {
        const prequote=ai.prequote?.complete && settings.autoPrequote ? ai.prequote : null;
        await sendReply(message,prequote?prequoteText(prequote):ai.prequote?.complete?'Merci pour votre demande. Nous avons reçu les informations nécessaires et préparons votre pré-devis. Nous reviendrons vers vous rapidement.':ai.replyBody,ai.replySubject,'semi-auto',prequote);
        sent++;
      } else skipped++;
    } catch(e) {
      console.error('gmail-auto-item',item.id,e);
      skipped++;
      if (e.code === 'GEMINI_QUOTA') {
        const until=new Date(Date.now()+Math.max(30*60*1000,(e.retryAfterSeconds+5)*1000)).toISOString();
        await store.setJSON('gemini-quota-cooldown',{until,reason:'Gemini 429'});
        break;
      }
    }
  }
  const result={enabled:true,connected:true,checked,sent,skipped,ranAt:new Date().toISOString()};
  await mailStore().setJSON('last-auto-run',result);
  return result;
}

export async function autoProcess() { return autoProcessInternal(); }

export default async function handler(req) {
  if (req.method !== 'POST') return json(405,{error:'Méthode non autorisée.'});
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const body = await req.json().catch(()=>({}));
    return await withMailbox(resolveMailboxId(body.mailbox), async () => {
    const action = String(body.action||'status');
    const conn = await getConnection().catch(()=>null);
    if (!conn?.refreshToken && !['status','settings_get','settings_save'].includes(action)) return json(400,{error:'Gmail n’est pas encore connecté.'});

    if (action === 'status') {
      const settings=await getSettings();
      const lastAuto=await mailStore().get('last-auto-run',{type:'json'}).catch(()=>null);
      return json(200,{connected:!!conn?.refreshToken,email:conn?.email||'',settings,lastAuto});
    }
    if (action === 'settings_get') return json(200,{settings:await getSettings()});
    if (action === 'settings_save') return json(200,{settings:await saveSettings(body.settings||{})});
    if (action === 'list') return json(200,{messages:await listMessages(body.query,body.maxResults||20)});
    if (action === 'get') return json(200,{message:await fetchMessage(String(body.messageId||''))});
    if (action === 'draft') {
      const message=await fetchMessage(String(body.messageId||''));
      const cached=body.force ? null : await mailStore().get(`drafts/${message.id}`,{type:'json',consistency:'strong'}).catch(()=>null);
      if (cached?.replyBody) return json(200,{message,draft:cached,cached:true});
      const draft=await generateAiDraft(message);
      await mailStore().setJSON(`drafts/${message.id}`,{...draft,generatedAt:new Date().toISOString()});
      return json(200,{message,draft,cached:false});
    }
    if (action === 'send') {
      const message=await fetchMessage(String(body.messageId||''));
      let prequote=null;
      if (body.attachPrequote) {
        const draft=await mailStore().get(`drafts/${message.id}`,{type:'json',consistency:'strong'});
        if (!draft?.quoteData || !draft?.quoteEvidence) return json(400,{error:'Génère et vérifie d’abord un pré-devis.'});
        prequote=quoteFromAnalysis(message,draft);
        if (!prequote.complete) return json(400,{error:'Le pré-devis ne dispose pas de toutes les informations vérifiées.'});
      }
      const sent=await sendReply(message,String(body.replyBody||''),String(body.replySubject||''),'manual',prequote);
      return json(200,{ok:true,sentId:sent.id||'',followupTracked:prequote?!!sent.followupTracked:null});
    }
    if (action === 'auto_run') return json(200,{result:await autoProcessInternal()});
    if (action === 'quotes_list') return json(200,{quotes:await quoteStatusList()});
    if (action === 'quote_pause') return json(200,{quote:await setQuotePaused(String(body.id||''),!!body.paused)});
    if (action === 'followups_run') return json(200,{result:await runFollowups(new Date(), [activeMailbox()])});
    return json(400,{error:'Action inconnue.'});
    });
  } catch(e) {
    console.error('gmail-mail-ai',e);
    return json(500,{error:e.message||'Erreur Mail IA.'});
  }
}
