import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROFESSIONAL_MAILBOX,
  combineFollowupResults,
  dueStage,
} from '../netlify/functions/_quote-followups.mjs';

test('les devis admin sont rattachés à la boîte professionnelle', () => {
  assert.equal(PROFESSIONAL_MAILBOX, 'workspace');
});

test('le contrôle quotidien agrège les deux boîtes sans les confondre', () => {
  const result = combineFollowupResults({
    legacy: { enabled: false, checked: 0, sent: 0, replied: 0, errors: 0 },
    workspace: { enabled: true, connected: true, checked: 3, sent: 2, replied: 1, errors: 0 },
  });
  assert.equal(result.enabled, true);
  assert.equal(result.connected, true);
  assert.equal(result.checked, 3);
  assert.equal(result.sent, 2);
  assert.equal(result.replied, 1);
  assert.equal(result.mailboxes.workspace.sent, 2);
});

test('les relances restent dues à J+7 puis J+14', () => {
  const quote = {
    status: 'pending',
    stage: 0,
    sentAt: '2026-12-01T09:00:00.000Z',
    validUntil: '2027-01-31',
  };
  assert.equal(dueStage(quote, new Date('2026-12-07T09:00:00.000Z')), 0);
  assert.equal(dueStage(quote, new Date('2026-12-08T09:00:00.000Z')), 1);
  assert.equal(dueStage({
    ...quote,
    stage: 1,
    lastFollowupAt: '2026-12-08T09:00:00.000Z',
  }, new Date('2026-12-15T09:00:00.000Z')), 2);
});
