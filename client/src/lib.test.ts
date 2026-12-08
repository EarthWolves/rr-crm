// Run with: node --test client/src/lib.test.ts (Node 22 strips the types).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findName, joinLocal, kindTitle, removedFromTitle, splitLocal, titleParts } from './lib.ts';

test('the tagged company and person become links inside the to-do text', () => {
  assert.deepEqual(titleParts('Call back Carlos at Century Painting', 'Century Painting', 'Carlos'), [
    { text: 'Call back ' },
    { text: 'Carlos', kind: 'person' },
    { text: ' at ' },
    { text: 'Century Painting', kind: 'company' },
  ]);
  // Any case, whole words only.
  assert.deepEqual(titleParts('email century painting', 'Century Painting', null), [{ text: 'email ' }, { text: 'century painting', kind: 'company' }]);
  assert.deepEqual(titleParts('ACIDIC wash', 'ACI', null), [{ text: 'ACIDIC wash' }]);
  assert.equal(findName('Follow up with Gugel/Today Painting, Inc.', 'Gugel/Today Painting, Inc.'), 15);
  // A person whose name is part of the company name isn't marked twice.
  assert.deepEqual(titleParts('Call Brooks Painting', 'Brooks Painting', 'Brooks'), [{ text: 'Call ' }, { text: 'Brooks Painting', kind: 'company' }]);
  assert.deepEqual(titleParts('Send the deck', 'Century Painting', null), [{ text: 'Send the deck' }]);
  assert.deepEqual(titleParts('', 'X', 'Y'), []);
});

test('deleting a name from the text drops its tag', () => {
  assert.equal(removedFromTitle('Call back Century Painting', 'Call back tomorrow', 'Century Painting'), true);
  assert.equal(removedFromTitle('Call back Century Painting', 'Call back Century Painting at 3', 'Century Painting'), false);
  // A tag the title never named stays put.
  assert.equal(removedFromTitle('Send the deck', 'Send the new deck', 'Century Painting'), false);
});

test('date and time boxes', () => {
  assert.deepEqual(splitLocal('2026-12-09T14:30'), ['2026-12-09', '14:30']);
  assert.deepEqual(splitLocal(''), ['', '']);
  assert.equal(joinLocal('2026-12-09', '14:30'), '2026-12-09T14:30');
  assert.equal(joinLocal('2026-12-09', ''), '2026-12-09T09:00');
  assert.equal(joinLocal('', '14:30'), '');
});

test('quick action titles', () => {
  assert.equal(kindTitle('call_back_person', { contactName: 'Century Painting', personText: 'Carlos · Estimator' }), 'Call back Carlos');
  assert.equal(kindTitle('send_demo', { contactName: 'Express Painting' }), 'Send demo to Express Painting');
  assert.equal(kindTitle('call_back_person', null), 'Call back @');
});

test('undo puts back only what a change touched', async () => {
  const { inversePatch, restoreBody, undoLabel } = await import('./lib.ts');
  const task = { title: 'Call back Carlos', due_at: '2026-12-09T22:00:00.000Z', kind: 'call_back', done: false, contact_id: 'c1', person_id: 'p1', assignee_id: 'u1' };
  assert.deepEqual(inversePatch(task, { title: 'Email Carlos' }), { title: 'Call back Carlos' });
  assert.deepEqual(inversePatch(task, { dueAt: null }), { dueAt: '2026-12-09T22:00:00.000Z' });
  assert.deepEqual(inversePatch(task, { done: true }), { done: false });
  assert.deepEqual(inversePatch(task, { title: 'Call back', contactId: null, personId: null }), { title: 'Call back Carlos', contactId: 'c1', personId: 'p1' });
  assert.deepEqual(inversePatch({ ...task, kind: undefined }, { kind: 'email' }), { kind: null });
  assert.deepEqual(restoreBody(task), { title: 'Call back Carlos', dueAt: '2026-12-09T22:00:00.000Z', kind: 'call_back', done: false, assigneeId: 'u1', contactId: 'c1', personId: 'p1' });
  assert.equal(undoLabel({ dueAt: null }), 'the time change');
  assert.equal(undoLabel({ done: true }), 'the check-off');
});
