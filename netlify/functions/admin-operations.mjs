import { getStore } from '@netlify/blobs';
import { getUser } from '@netlify/identity';
import { isAdminEmail } from './_admin-access.mjs';
import { listQuoteSummaries } from './_admin-quotes.mjs';
import {
  dashboardFromRecords,
  deleteRecord,
  duplicateNextIntervention,
  listClients,
  listInterventions,
  saveClient,
  saveIntervention,
  updateInterventionStatus,
} from './_admin-operations.mjs';

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function requireAdmin() {
  const user = await getUser();
  if (!user) return { ok: false, response: json(401, { error: 'Connexion administrateur requise.' }) };
  const email = String(user.email || '').trim().toLowerCase();
  if (!isAdminEmail(email)) return { ok: false, response: json(403, { error: 'Accès administrateur refusé.' }) };
  return { ok: true, user, email };
}

async function listInvoiceSummaries() {
  const store = getStore({ name: 'clean-cite-invoices', consistency: 'strong' });
  const { blobs } = await store.list({ prefix: 'invoices/' });
  const invoices = await Promise.all(
    blobs.map((blob) => store.get(blob.key, { type: 'json', consistency: 'strong' })),
  );
  return invoices.filter(Boolean).map((invoice) => ({
    invoiceNumber: invoice.invoiceNumber,
    sourceQuoteNumber: invoice.sourceQuoteNumber || '',
    invoiceDate: invoice.invoiceDate || '',
    dueDate: invoice.dueDate || '',
    clientName: invoice.client?.name || '',
    totalTtc: Number(invoice.totals?.ttc) || 0,
    balance: Number(invoice.totals?.balance) || 0,
    status: invoice.status || 'due',
  }));
}

async function listStoreRecords(storeName, prefix) {
  const store = getStore({ name: storeName, consistency: 'strong' });
  const { blobs } = await store.list({ prefix });
  const records = await Promise.all(
    blobs.map((blob) => store.get(blob.key, { type: 'json', consistency: 'strong' })),
  );
  return records.filter(Boolean);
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

    if (body.action === 'clients_list') {
      return json(200, { clients: await listClients() });
    }
    if (body.action === 'client_save') {
      const client = await saveClient(body.client || {}, {
        actor: authorization.email,
        expectedRevision: body.expectedRevision,
      });
      return json(200, { client, clients: await listClients() });
    }
    if (body.action === 'client_delete') {
      await deleteRecord('clients', body.id);
      return json(200, { clients: await listClients() });
    }

    if (body.action === 'interventions_list') {
      const [interventions, clients] = await Promise.all([listInterventions(), listClients()]);
      return json(200, { interventions, clients });
    }
    if (body.action === 'intervention_save') {
      const intervention = await saveIntervention(body.intervention || {}, {
        actor: authorization.email,
        expectedRevision: body.expectedRevision,
      });
      return json(200, { intervention, interventions: await listInterventions() });
    }
    if (body.action === 'intervention_status') {
      const intervention = await updateInterventionStatus(body.id, body.status, {
        actor: authorization.email,
        completionNotes: body.completionNotes,
      });
      return json(200, { intervention, interventions: await listInterventions() });
    }
    if (body.action === 'intervention_next') {
      const intervention = await duplicateNextIntervention(body.id, { actor: authorization.email });
      return json(200, { intervention, interventions: await listInterventions() });
    }
    if (body.action === 'intervention_delete') {
      await deleteRecord('interventions', body.id);
      return json(200, { interventions: await listInterventions() });
    }

    if (body.action === 'dashboard') {
      const [quotes, invoices, clients, interventions] = await Promise.all([
        listQuoteSummaries({ limit: 500 }),
        listInvoiceSummaries(),
        listClients(),
        listInterventions(),
      ]);
      return json(200, {
        dashboard: dashboardFromRecords({ quotes, invoices, clients, interventions }),
      });
    }

    if (body.action === 'export_backup') {
      const [quotes, invoices, clients, interventions] = await Promise.all([
        listStoreRecords('clean-cite-admin-quotes', 'quotes/'),
        listStoreRecords('clean-cite-invoices', 'invoices/'),
        listClients(),
        listInterventions(),
      ]);
      return json(200, {
        backup: {
          format: 'clean-cite-admin-backup-v1',
          exportedAt: new Date().toISOString(),
          exportedBy: authorization.email,
          quotes,
          invoices,
          clients,
          interventions,
        },
      });
    }

    return json(400, { error: 'Action inconnue.' });
  } catch (error) {
    console.error('admin-operations', error);
    return json(error.statusCode || 500, { error: error.message || 'Erreur serveur.' });
  }
}
