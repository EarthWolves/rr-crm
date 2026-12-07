// Call-queue claims: two teammates calling the same list are dealt different leads.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/rrcrm_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const url = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = url;

let server;
let root;
let db;

async function call(jar, method, path, body) {
  const res = await fetch(root + '/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', cookie: jar.cookie || '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set) jar.cookie = set.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
}

before(async () => {
  if (!url) return;
  db = await import('../db.js');
  await db.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const { initAuth } = await import('../auth.js');
  await initAuth();
  const { createApp } = await import('../index.js');
  server = createApp().listen(0);
  root = `http://localhost:${server.address().port}`;
});

after(async () => {
  if (!url) return;
  server.close();
  await db.pool.end();
});

test('call queue claims', { skip: !url && 'TEST_DATABASE_URL not set' }, async () => {
  const a = {};
  const b = {};
  const { body: { user: userA } } = await call(a, 'POST', '/auth/register', { name: 'Ro', email: 'ro@x.com', password: 'password1' });
  const { body: { code } } = await call(a, 'GET', '/workspace/invite');
  const { body: { user: userB } } = await call(b, 'POST', '/auth/register', { name: 'Jo', email: 'jo@x.com', password: 'password1', inviteCode: code });
  assert.ok(userB?.id);

  await call(a, 'POST', '/contacts/import', { rows: [{ name: 'Acme' }, { name: 'Beta' }, { name: 'Gamma' }] });
  const { body: { contacts } } = await call(a, 'GET', '/contacts?sort=name&dir=asc');
  const [acme, beta, gamma] = contacts.map((c) => c.id);

  assert.equal((await call(a, 'POST', '/queue/claim', {})).status, 400);
  assert.equal((await call(a, 'POST', '/queue/claim', { contactId: '00000000-0000-0000-0000-000000000000' })).status, 404);

  // A claims Acme; B is turned away and told who has it.
  const claimA = await call(a, 'POST', '/queue/claim', { contactId: acme });
  assert.equal(claimA.status, 200);
  const taken = await call(b, 'POST', '/queue/claim', { contactId: acme });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.reason, 'claimed');
  assert.deepEqual(taken.body.claimedBy, { id: userA.id, name: 'Ro' });

  // A renewing extends the lease and keeps the claim.
  await db.pool.query(`UPDATE call_claims SET expires_at = now() + interval '1 minute' WHERE contact_id = $1`, [acme]);
  const renewed = await call(a, 'POST', '/queue/claim', { contactId: acme });
  assert.equal(renewed.status, 200);
  assert.ok(new Date(renewed.body.claim.expiresAt) - Date.now() > 15 * 60_000);
  assert.equal(renewed.body.claim.claimedAt, claimA.body.claim.claimedAt);

  // unclaimed=1 hides A's lead from B's list, but not from A's own.
  const names = async (jar, extra = '') =>
    (await call(jar, 'GET', `/contacts?sort=name&dir=asc&unclaimed=1${extra}`)).body.contacts.map((c) => c.name);
  assert.deepEqual(await names(b), ['Beta', 'Gamma']);
  assert.deepEqual(await names(a), ['Acme', 'Beta', 'Gamma']);
  assert.equal((await call(b, 'GET', '/contacts?unclaimed=1')).body.total, 2);
  assert.equal((await call(b, 'GET', '/contacts')).body.total, 3);

  // B can't release A's claim; once A releases, B can take it.
  assert.equal((await call(b, 'POST', '/queue/release', { contactId: acme })).body.released, 0);
  assert.equal((await call(b, 'POST', '/queue/claim', { contactId: acme })).status, 409);
  assert.equal((await call(a, 'POST', '/queue/release', { contactId: acme })).body.released, 1);
  assert.equal((await call(b, 'POST', '/queue/claim', { contactId: acme })).status, 200);
  assert.deepEqual(await names(a), ['Beta', 'Gamma']);

  // An expired claim can be taken by someone else.
  await db.pool.query(`UPDATE call_claims SET expires_at = now() - interval '1 second' WHERE contact_id = $1`, [acme]);
  assert.deepEqual(await names(a), ['Acme', 'Beta', 'Gamma']);
  assert.equal((await call(a, 'POST', '/queue/claim', { contactId: acme })).status, 200);
  assert.equal((await call(b, 'POST', '/queue/claim', { contactId: acme })).status, 409);

  // Release with no contactId lets go of everything the caller holds.
  assert.equal((await call(a, 'POST', '/queue/claim', { contactId: gamma })).status, 200);
  assert.equal((await call(a, 'POST', '/queue/release', {})).body.released, 2);
  assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM call_claims')).rows[0].n, 0);

  // B's session is under way when A calls Beta and lets it go: B skips it, even with no claim left.
  const since = new Date(Date.now() - 1000).toISOString();
  assert.equal((await call(a, 'POST', '/queue/claim', { contactId: beta, since })).status, 200);
  assert.equal((await call(a, 'POST', `/contacts/${beta}/calls`, { outcome: 'no_answer' })).status, 201);
  assert.equal((await call(a, 'POST', '/queue/release', { contactId: beta })).body.released, 1);
  const called = await call(b, 'POST', '/queue/claim', { contactId: beta, since });
  assert.equal(called.status, 409);
  assert.equal(called.body.reason, 'called');
  assert.deepEqual(called.body.claimedBy, { id: userA.id, name: 'Ro' });
  // A's own call doesn't block A; a session that started after the call isn't blocked either.
  assert.equal((await call(a, 'POST', '/queue/claim', { contactId: beta, since })).status, 200);
  await call(a, 'POST', '/queue/release', {});
  assert.equal((await call(b, 'POST', '/queue/claim', { contactId: beta, since: new Date(Date.now() + 1000).toISOString() })).status, 200);

  // Asking at the same moment: exactly one of them gets the lead.
  const race = await Promise.all([a, b, a, b, a, b].map((jar) => call(jar, 'POST', '/queue/claim', { contactId: gamma })));
  const winners = (await db.pool.query('SELECT user_id FROM call_claims WHERE contact_id = $1', [gamma])).rows;
  assert.equal(winners.length, 1);
  const winnerJar = winners[0].user_id === userA.id ? a : b;
  race.forEach((r, i) => assert.equal(r.status, [a, b, a, b, a, b][i] === winnerJar ? 200 : 409));

  // Claims go away with the lead.
  const claimsOn = async (id) => (await db.pool.query('SELECT count(*)::int AS n FROM call_claims WHERE contact_id = $1', [id])).rows[0].n;
  assert.equal(await claimsOn(beta), 1);
  await call(a, 'DELETE', `/contacts/${beta}`);
  assert.equal(await claimsOn(beta), 0);
});
