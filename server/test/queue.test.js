// Call lists never overlap: two people starting lists at the same time are dealt different leads.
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

const ids = (r) => r.body.contacts.map((c) => c.id);
const overlap = (a, b) => a.filter((x) => b.includes(x));

test('call lists for different people never share a lead', { skip: !url && 'TEST_DATABASE_URL not set' }, async () => {
  const ro = {};
  const jo = {};
  const al = {};
  const bo = {};
  await call(ro, 'POST', '/auth/register', { name: 'Ro', email: 'ro@x.com', password: 'password1' });
  const { body: { code } } = await call(ro, 'GET', '/workspace/invite');
  for (const [jar, name] of [[jo, 'Jo'], [al, 'Al'], [bo, 'Bo']]) {
    const r = await call(jar, 'POST', '/auth/register', { name, email: `${name}@x.com`, password: 'password1', inviteCode: code });
    assert.equal(r.status, 201);
  }

  const { body: { pipeline } } = await call(ro, 'POST', '/pipelines', { name: 'Cold Calls', template: 'cold_call' });
  const notContacted = (await call(ro, 'GET', '/pipelines')).body.pipelines.find((x) => x.id === pipeline.id).stages[0].id;
  const rows = Array.from({ length: 60 }, (_, i) => ({ name: `Lead ${String(i).padStart(2, '0')}`, phone: `555${String(i).padStart(7, '0')}`, state: 'TX' }));
  rows.push({ name: 'Already Booked', stage: 'Meeting Booked', state: 'TX' });
  const imp = await call(ro, 'POST', '/contacts/import', { pipelineId: pipeline.id, rows });
  assert.equal(imp.body.created, 61);
  const before = (await db.pool.query('SELECT * FROM contacts ORDER BY id')).rows;

  const filters = { pipelineId: pipeline.id, stageId: notContacted };
  const queueOrder = (await call(ro, 'GET', `/contacts?pipelineId=${pipeline.id}&stageId=${notContacted}&sort=queue&limit=500`)).body.contacts.map((c) => c.id);
  assert.equal(queueOrder.length, 60);

  // Ro and Jo set up the same list at the same moment: each gets a full batch, none in common.
  const [a, b] = await Promise.all([
    call(ro, 'POST', '/call-queue', { filters, size: 10 }),
    call(jo, 'POST', '/call-queue', { filters, size: 10 }),
  ]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(ids(a).length, 10);
  assert.equal(ids(b).length, 10);
  assert.deepEqual(overlap(ids(a), ids(b)), []);
  // Between them they took the first 20 leads of the queue, each list in queue order.
  assert.deepEqual([...ids(a), ...ids(b)].sort(), queueOrder.slice(0, 20).sort());
  for (const r of [a, b]) assert.deepEqual(ids(r), queueOrder.filter((x) => ids(r).includes(x)));
  const booked = (await db.pool.query(`SELECT id FROM contacts WHERE name = 'Already Booked'`)).rows[0].id;
  assert.ok(![...ids(a), ...ids(b)].includes(booked));
  const afterTwo = Math.min(a.body.remaining, b.body.remaining);
  assert.equal(afterTwo, 40);

  // The preview for Jo leaves out what Ro holds, but Ro still sees their own leads.
  const joPreview = (await call(jo, 'GET', `/contacts?pipelineId=${pipeline.id}&stageId=${notContacted}&sort=queue&available=1&limit=500`)).body;
  assert.equal(joPreview.total, 50);
  assert.deepEqual(overlap(joPreview.contacts.map((c) => c.id), ids(a)), []);
  const roPreview = (await call(ro, 'GET', `/contacts?pipelineId=${pipeline.id}&stageId=${notContacted}&sort=queue&available=1&limit=500`)).body;
  assert.equal(roPreview.total, 50);
  assert.ok(ids(a).every((x) => roPreview.contacts.some((c) => c.id === x)));

  // Topping up a list continues down the queue and still skips the other person's leads.
  const a2 = await call(ro, 'POST', `/call-queue/${a.body.sessionId}/more`, { filters, size: 5 });
  assert.equal(a2.status, 200);
  assert.equal(ids(a2).length, 5);
  assert.deepEqual(overlap(ids(a2), [...ids(a), ...ids(b)]), []);
  assert.deepEqual(ids(a2), queueOrder.slice(20, 25));
  assert.equal(a2.body.remaining, 35);

  // Someone else can't top up, renew or end Ro's list.
  assert.equal((await call(jo, 'POST', `/call-queue/${a.body.sessionId}/more`, { filters })).status, 404);
  assert.equal((await call(jo, 'DELETE', `/call-queue/${a.body.sessionId}`)).body.released, 0);
  assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM lead_claims WHERE session_id = $1', [a.body.sessionId])).rows[0].n, 15);

  // Logging a call keeps the lead on Ro's list.
  const first = ids(a)[0];
  assert.equal((await call(ro, 'POST', `/contacts/${first}/calls`, { outcome: 'no_answer' })).status, 201);
  assert.equal((await db.pool.query('SELECT user_id FROM lead_claims WHERE contact_id = $1', [first])).rows.length, 1);

  // Two more people start at once while two lists are open: four lists, no lead in two of them.
  const [c, d] = await Promise.all([
    call(al, 'POST', '/call-queue', { filters, size: 10 }),
    call(bo, 'POST', '/call-queue', { filters, size: 10 }),
  ]);
  const held = [ids(a), ids(a2), ids(b), ids(c), ids(d)].flat();
  assert.equal(held.length, 45);
  assert.equal(new Set(held).size, 45);

  // A heartbeat keeps a list alive without pinging everyone's screens.
  const hb = await call(ro, 'POST', `/call-queue/${a.body.sessionId}/heartbeat`);
  assert.deepEqual(hb.body, { held: 15 });

  // Ending a list gives its leads back: the next person to start is dealt them.
  const endB = await call(jo, 'DELETE', `/call-queue/${b.body.sessionId}`);
  assert.equal(endB.body.released, 10);
  assert.equal((await call(jo, 'POST', `/call-queue/${b.body.sessionId}/heartbeat`)).status, 410);
  const e = await call(jo, 'POST', '/call-queue', { filters, size: 10 });
  assert.deepEqual(ids(e).sort(), ids(b).sort());

  // A list left open in a closed tab lapses, and its leads go back to everyone.
  await db.pool.query(`UPDATE lead_claims SET expires_at = now() - interval '1 second' WHERE session_id = $1`, [c.body.sessionId]);
  assert.equal((await call(al, 'POST', `/call-queue/${c.body.sessionId}/heartbeat`)).status, 410);
  assert.equal((await call(al, 'POST', `/call-queue/${c.body.sessionId}/more`, { filters })).status, 410);
  const joMore = await call(jo, 'POST', `/call-queue/${e.body.sessionId}/more`, { filters, size: 10 });
  assert.deepEqual(ids(joMore).sort(), ids(c).sort());

  // Starting a new list hands back what you held on your old one.
  const bo2 = await call(bo, 'POST', '/call-queue', { filters: { pipelineId: pipeline.id }, size: 3 });
  assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM lead_claims WHERE user_id = (SELECT id FROM users WHERE name = $1)', ['Bo'])).rows[0].n, 3);
  assert.equal((await call(bo, 'POST', `/call-queue/${d.body.sessionId}/heartbeat`)).status, 410);
  assert.deepEqual(overlap(ids(bo2), [...ids(a), ...ids(a2), ...ids(e), ...ids(joMore)]), []);

  // Once everything is dealt, the next person gets an empty list, not someone else's leads.
  const big = await call(al, 'POST', '/call-queue', { filters, size: 100 });
  const dealt = (await db.pool.query('SELECT contact_id, user_id FROM lead_claims')).rows;
  assert.equal(new Set(dealt.map((r) => r.contact_id)).size, dealt.length);
  const empty = await call(ro, 'POST', `/call-queue/${a.body.sessionId}/more`, { filters, size: 10 });
  assert.equal(ids(empty).length, 0);
  assert.equal(empty.body.remaining, 0);
  assert.ok(ids(big).length > 0);

  // Bad input is refused.
  assert.equal((await call(ro, 'POST', '/call-queue', { filters, size: 0 })).status, 400);
  assert.equal((await call(ro, 'POST', '/call-queue/not-a-uuid/more', { filters })).status, 400);

  // Dealing leads never touched the leads themselves (only the one call that was logged).
  const afterRows = (await db.pool.query('SELECT * FROM contacts ORDER BY id')).rows;
  const strip = (r) => ({ ...r, call_count: 0, last_called_at: null, last_outcome: null, updated_at: null });
  assert.deepEqual(afterRows.map(strip), before.map(strip));
});

test('many people starting at once still get disjoint lists', { skip: !url && 'TEST_DATABASE_URL not set' }, async () => {
  const { rows: users } = await db.pool.query('SELECT id FROM users ORDER BY created_at');
  await db.pool.query('DELETE FROM lead_claims');
  const { claimBatch } = await import('../routes/queue.js');
  // Straight against the database, 12 starts at once (pool has 10 connections, so some queue up).
  const runs = await Promise.all(Array.from({ length: 12 }, (_, i) => db.tx((c) => claimBatch(c, {
    userId: users[i % users.length].id, sessionId: crypto.randomUUID(), filters: {}, size: 5,
  }))));
  const all = runs.flatMap((r) => r.contacts.map((c) => c.id));
  assert.equal(all.length, 60);
  assert.equal(new Set(all).size, 60);
});

test('the claims migration adds a table and leaves leads alone', { skip: !url && 'TEST_DATABASE_URL not set' }, async () => {
  await db.pool.query(`DROP TABLE lead_claims; DELETE FROM schema_migrations WHERE version = 5;`);
  const before = (await db.pool.query('SELECT * FROM contacts ORDER BY id')).rows;
  const entries = (await db.pool.query('SELECT * FROM pipeline_entries ORDER BY id')).rows;
  await db.migrate();
  assert.deepEqual((await db.pool.query('SELECT * FROM contacts ORDER BY id')).rows, before);
  assert.deepEqual((await db.pool.query('SELECT * FROM pipeline_entries ORDER BY id')).rows, entries);
  assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM lead_claims')).rows[0].n, 0);
});
