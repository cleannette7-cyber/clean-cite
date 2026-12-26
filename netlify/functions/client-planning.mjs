import fs from 'node:fs';
import path from 'node:path';
import { getUser } from '@netlify/identity';
import { isAdminEmail } from './_admin-access.mjs';
import { listInterventions } from './_admin-operations.mjs';

const STATUS_LABELS = {
  planned: 'Prévu',
  confirmed: 'Confirmé',
  in_progress: 'En cours',
  completed: 'Terminé',
  cancelled: 'Annulé',
};

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

const normalizeEmail = (value) => String(value || '').trim().toLowerCase();

function loadLegacyPlanning() {
  const candidates = [
    path.join(process.cwd(), 'data', 'planning.json'),
    path.join(process.cwd(), '..', 'data', 'planning.json'),
    '/var/task/data/planning.json',
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed.planning) ? parsed.planning : [];
    } catch (error) {
      console.error('Erreur lecture planning historique', filePath, error.message);
    }
  }
  return [];
}

function legacyItem(item) {
  return {
    date: item.date || '',
    heure: item.heure || '',
    type_prestation: item.type_prestation || 'Intervention',
    ville: item.ville || '',
    statut: item.statut || 'Prévu',
    note: item.note || '',
    client_nom: item.client_nom || item.client || '',
    client_email: normalizeEmail(item.client_email || item.email || ''),
    source: 'historique',
  };
}

function centralItem(item) {
  const heure = [item.startTime, item.endTime].filter(Boolean).join(' - ');
  return {
    date: item.date || '',
    heure,
    type_prestation: item.service || 'Intervention',
    ville: item.city || '',
    statut: STATUS_LABELS[item.status] || 'Prévu',
    note: item.clientNote || '',
    client_nom: item.clientName || '',
    client_email: normalizeEmail(item.clientEmail),
    source: 'centralise',
  };
}

export default async function handler(req) {
  if (req.method !== 'GET') return json(405, { error: 'Méthode non autorisée.' });

  try {
    const user = await getUser();
    if (!user?.email) {
      return json(401, {
        error: 'Connexion nécessaire.',
        message: 'Connectez-vous à votre espace client Clean-Cité pour consulter votre planning.',
      });
    }

    const email = normalizeEmail(user.email);
    const isAdmin = isAdminEmail(email);
    const legacy = loadLegacyPlanning()
      .filter((item) => item && item.publier !== false)
      .map(legacyItem);

    let central = [];
    try {
      central = (await listInterventions())
        .filter((item) => item.visibleToClient !== false)
        .map(centralItem);
    } catch (error) {
      console.error('Erreur lecture planning centralisé', error);
    }

    const allItems = [...legacy, ...central].filter((item) => item.date);
    const planning = (isAdmin
      ? allItems
      : allItems.filter((item) => item.client_email === email))
      .sort((a, b) => `${a.date} ${a.heure}`.localeCompare(`${b.date} ${b.heure}`));

    return json(200, { email, isAdmin, planning, total: planning.length });
  } catch (error) {
    console.error('client-planning', error);
    return json(500, { error: 'Erreur serveur.' });
  }
}
