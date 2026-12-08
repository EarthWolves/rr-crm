// To-dos with @-tagged companies and people, the hover digest, quick search, meetings with notes,
// and the MCP tools for all of it, including the call history by person and date.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/rrcrm_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = url;
process.env.MCP_TOKEN = 'test-token-ws';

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

async function mcp() {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(root + '/mcp/test-token-ws')));
  return async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { error: res.isError ? res.content[0].text : null, data: res.isError ? null : JSON.parse(res.content[0].text) };
  };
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

const skip = !url && 'TEST_DATABASE_URL not set';

test('to-dos tag companies and people; search; hover digest', { skip }, async () => {
  const ro = {};
  const jo = {};
  await call(ro, 'POST', '/auth/register', { name: 'Ro', email: 'ro@x.com', password: 'password1' });
  const { body: { code } } = await call(ro, 'GET', '/workspace/invite');
  await call(jo, 'POST', '/auth/register', { name: 'Jo', email: 'jo@x.com', password: 'password1', inviteCode: code });

  const { body: { pipeline } } = await call(ro, 'POST', '/pipelines', { name: 'Cold Calls', template: 'cold_call' });
  await call(ro, 'POST', '/contacts/import', {
    pipelineId: pipeline.id,
    rows: [
      { name: 'Century Painting', phone: '(619) 555-0101', city: 'San Diego', contact_person: 'Carlos Ruiz', contact_title: 'Estimator' },
      { name: 'Express Painting', phone: '909-555-0102', city: 'Ontario' },
      { name: 'ACI Coatings', phone: '714-555-0103' },
    ],
  });
  const before = (await db.query('SELECT id, name, phone, contact_person, call_count, updated_at FROM contacts ORDER BY name')).rows;
  const century = before.find((c) => c.name === 'Century Painting');
  const express = before.find((c) => c.name === 'Express Painting');

  // Quick search finds companies by name, phone digits and city, and the lead's contact person.
  let s = (await call(ro, 'GET', '/search?q=centu')).body;
  assert.deepEqual(s.companies.map((c) => c.name), ['Century Painting']);
  assert.equal(s.companies[0].stage, 'Not Contacted');
  assert.equal((await call(ro, 'GET', '/search?q=909.555')).body.companies[0].name, 'Express Painting');
  s = (await call(ro, 'GET', '/search?q=carlos')).body;
  assert.equal(s.people.length, 1);
  assert.deepEqual([s.people[0].id, s.people[0].name, s.people[0].contact_name], [null, 'Carlos Ruiz', 'Century Painting']);
  // Wildcards in the query are literal.
  assert.equal((await call(ro, 'GET', '/search?q=%25')).body.companies.length, 0);

  // A to-do that tags a company and creates a person there by role.
  const t1 = await call(ro, 'POST', '/tasks', { title: 'Call back the estimator at 2pm', contactId: century.id, newPerson: { role: 'Estimator' } });
  assert.equal(t1.status, 201);
  assert.deepEqual([t1.body.task.contact_name, t1.body.task.person_name, t1.body.task.person_role], ['Century Painting', null, 'Estimator']);
  // Picking the lead's contact person saves them as a person; a second pick reuses that person.
  const t2 = await call(ro, 'POST', '/tasks', { title: 'Send Carlos the sample', contactId: century.id, newPerson: { name: 'Carlos Ruiz', role: 'Estimator' } });
  const t3 = await call(ro, 'POST', '/tasks', { title: 'Ask Carlos about bid day', contactId: century.id, newPerson: { name: 'carlos ruiz' } });
  assert.equal(t2.body.task.person_id, t3.body.task.person_id);
  const people = (await call(ro, 'GET', `/contacts/${century.id}/people`)).body.people;
  assert.deepEqual(people.map((p) => [p.name, p.role]), [[null, 'Estimator'], ['Carlos Ruiz', 'Estimator']]);
  // Saved people now come back from search (and the contact-person row isn't repeated).
  s = (await call(ro, 'GET', '/search?q=carlos')).body;
  assert.equal(s.people.length, 1);
  assert.ok(s.people[0].id);
  // Searching within a company lists its people.
  assert.equal((await call(ro, 'GET', `/search?contactId=${century.id}`)).body.people.length, 2);

  // A person must belong to the tagged company; a person needs a company.
  const wrong = await call(ro, 'POST', '/tasks', { title: 'x', contactId: express.id, personId: t2.body.task.person_id });
  assert.equal(wrong.status, 400);
  assert.equal((await call(ro, 'POST', '/tasks', { title: 'x', newPerson: { name: 'Nobody' } })).status, 400);
  // A plain to-do with no tags still works, and is on the creator's list only.
  await call(ro, 'POST', '/tasks', { title: 'Plan Tuesday calls' });
  await call(jo, 'POST', '/tasks', { title: "Jo's own to-do" });
  const mine = (await call(ro, 'GET', '/tasks?assignee=me&status=open')).body.tasks.map((t) => t.title);
  assert.equal(mine.length, 4);
  assert.ok(!mine.includes("Jo's own to-do"));
  assert.deepEqual((await call(jo, 'GET', '/tasks?assignee=me&status=open')).body.tasks.map((t) => t.title), ["Jo's own to-do"]);

  // Moving a to-do to another company drops the old person.
  const moved = await call(ro, 'PATCH', `/tasks/${t1.body.task.id}`, { contactId: express.id });
  assert.deepEqual([moved.body.task.contact_name, moved.body.task.person_id], ['Express Painting', null]);
  const backWithPerson = await call(ro, 'PATCH', `/tasks/${t1.body.task.id}`, { contactId: century.id, personId: t2.body.task.person_id });
  assert.equal(backWithPerson.body.task.person_name, 'Carlos Ruiz');
  assert.equal((await call(ro, 'PATCH', `/tasks/${t1.body.task.id}`, { done: true })).body.task.done, true);

  // Hover digest: notes, call notes and meetings, newest first.
  await call(ro, 'POST', `/contacts/${century.id}/notes`, { body: 'Uses PlanSwift today.' });
  await call(ro, 'POST', `/contacts/${century.id}/calls`, { outcome: 'callback', notes: 'Carlos said call at 2pm', calledAt: '2026-12-07T19:00:00Z' });
  const digest = (await call(ro, 'GET', `/contacts/${century.id}/digest`)).body;
  assert.equal(digest.company.name, 'Century Painting');
  assert.deepEqual(digest.items.map((i) => i.kind).sort(), ['call', 'note']);
  assert.ok(digest.items.some((i) => i.body === 'Carlos said call at 2pm' && i.outcome === 'callback'));

  // Nothing about the existing leads changed except what the call logged.
  const afterRows = (await db.query('SELECT id, name, phone, contact_person FROM contacts ORDER BY name')).rows;
  assert.deepEqual(afterRows, before.map(({ id, name, phone, contact_person }) => ({ id, name, phone, contact_person })));
});

test('meetings: book, calendar window, notes, reschedule', { skip }, async () => {
  const ro = {};
  await call(ro, 'POST', '/auth/login', { email: 'ro@x.com', password: 'password1' });
  const aci = (await db.query(`SELECT id FROM contacts WHERE name = 'ACI Coatings'`)).rows[0];

  const booked = await call(ro, 'POST', '/meetings', {
    contactId: aci.id, startsAt: '2026-12-09T13:00:00-08:00', durationMin: 30, newPerson: { name: 'Clayton', role: 'Founder' }, location: 'https://meet.example/abc',
  });
  assert.equal(booked.status, 201);
  const m = booked.body.meeting;
  assert.equal(m.title, 'Meeting with ACI Coatings');
  assert.equal(new Date(m.ends_at).toISOString(), '2026-12-09T21:30:00.000Z');
  assert.deepEqual([m.person_name, m.person_role, m.owner_name, m.status], ['Clayton', 'Founder', 'Ro', 'scheduled']);

  // Calendar window: in the week, not the week after.
  const week = (await call(ro, 'GET', '/meetings?from=2026-12-07T08:00:00Z&to=2026-12-14T08:00:00Z')).body.meetings;
  assert.equal(week.length, 1);
  assert.equal((await call(ro, 'GET', '/meetings?from=2026-12-14T08:00:00Z&to=2026-12-21T08:00:00Z')).body.meetings.length, 0);

  // Meeting notes are company notes linked to the meeting.
  const n = await call(ro, 'POST', `/meetings/${m.id}/notes`, { body: 'Wants a bid-back on the Anduril set.', source: 'Wispr Flow' });
  assert.equal(n.status, 201);
  const full = (await call(ro, 'GET', `/meetings/${m.id}`)).body.meeting;
  assert.equal(full.notes.length, 1);
  assert.equal(full.notes[0].source, 'Wispr Flow');
  const companyNotes = (await call(ro, 'GET', `/contacts/${aci.id}/notes`)).body.notes;
  assert.equal(companyNotes[0].meeting_title, 'Meeting with ACI Coatings');
  const digest = (await call(ro, 'GET', `/contacts/${aci.id}/digest`)).body;
  assert.deepEqual(digest.items.map((i) => i.kind).sort(), ['meeting', 'note']);

  // Moving the start keeps the length; ending before the start is refused.
  const moved = (await call(ro, 'PATCH', `/meetings/${m.id}`, { startsAt: '2026-12-10T10:00:00-08:00' })).body.meeting;
  assert.equal(new Date(moved.ends_at).toISOString(), '2026-12-10T18:30:00.000Z');
  assert.equal((await call(ro, 'PATCH', `/meetings/${m.id}`, { endsAt: '2026-12-10T09:00:00-08:00' })).status, 400);
  assert.equal((await call(ro, 'PATCH', `/meetings/${m.id}`, { status: 'held' })).body.meeting.status, 'held');

  // Deleting the meeting keeps its notes on the company.
  await call(ro, 'DELETE', `/meetings/${m.id}`);
  assert.equal((await call(ro, 'GET', `/contacts/${aci.id}/notes`)).body.notes.length, 1);
  const timeline = (await call(ro, 'GET', `/contacts/${aci.id}/timeline`)).body.activity.map((a) => a.type);
  assert.ok(timeline.includes('meeting.booked'));
  assert.ok(timeline.includes('person.added'));
});

test('mcp: to-dos, people, meetings and calls by person and Pacific date', { skip }, async () => {
  const run = await mcp();
  const ro = {};
  const jo = {};
  await call(ro, 'POST', '/auth/login', { email: 'ro@x.com', password: 'password1' });
  await call(jo, 'POST', '/auth/login', { email: 'jo@x.com', password: 'password1' });
  const lead = (await run('search', { query: 'express' })).data.companies[0];
  assert.equal(lead.name, 'Express Painting');

  // To-dos land on the acting user's list by default, or on a named teammate's.
  const todo = await run('add_todo', { title: 'Confirm Wednesday demo with Daniel', lead_id: lead.id, person_name: 'Daniel', person_role: 'Owner', due_at: '2026-12-08T09:00:00-08:00' });
  assert.equal(todo.error, null);
  assert.deepEqual([todo.data.todo.person_name, todo.data.todo.person_role, todo.data.todo.assignee_name], ['Daniel', 'Owner', 'Ro']);
  const forJo = await run('add_todo', { title: 'Call FAS Painting again', assignee: 'jo@x.com' });
  assert.equal(forJo.data.todo.assignee_name, 'Jo');
  assert.match((await run('add_todo', { title: 'x', assignee: 'Nobody' })).error, /No CRM user/);
  assert.ok((await call(jo, 'GET', '/tasks?assignee=me')).body.tasks.some((t) => t.title === 'Call FAS Painting again'));
  const joList = (await run('list_tasks', { assignee: 'Jo' })).data;
  assert.deepEqual(joList.tasks.map((t) => t.title).sort(), ['Call FAS Painting again', "Jo's own to-do"]);
  const upd = await run('update_todo', { task_id: todo.data.todo.id, done: true, title: 'Confirmed demo with Daniel' });
  assert.deepEqual([upd.data.todo.done, upd.data.todo.title], [true, 'Confirmed demo with Daniel']);
  assert.equal((await run('list_people', { lead_id: lead.id })).data.people[0].name, 'Daniel');
  assert.equal((await run('add_person', { lead_id: lead.id, name: 'Daniel', email: 'd@x.com' })).data.created, false);

  // Meetings and notes from a note taker.
  const daniel = (await run('list_people', { lead_id: lead.id })).data.people[0];
  assert.equal(daniel.email, 'd@x.com');
  const booked = await run('book_meeting', { lead_id: lead.id, starts_at: '2026-12-09T14:00:00-08:00', duration_min: 45, person_id: daniel.id, location: 'Zoom' });
  assert.equal(booked.error, null);
  const mid = booked.data.meeting.id;
  assert.equal((await run('add_meeting_notes', { meeting_id: mid, body: 'Demo went well; 6 estimators.', source: 'Wispr Flow' })).error, null);
  const dec9 = (await run('list_meetings', { from_date: '2026-12-09', to_date: '2026-12-09' })).data;
  assert.equal(dec9.count, 1);
  assert.equal(dec9.meetings[0].note_count, 1);
  assert.equal((await run('list_meetings', { from_date: '2026-12-10', to_date: '2026-12-10' })).data.count, 0);
  assert.equal((await run('get_meeting', { meeting_id: mid })).data.meeting.notes[0].source, 'Wispr Flow');
  assert.equal((await run('update_meeting', { meeting_id: mid, status: 'held' })).data.meeting.status, 'held');
  const fullLead = (await run('get_lead', { lead_id: lead.id })).data;
  assert.equal(fullLead.meetings.length, 1);
  assert.equal(fullLead.people.length, 1);

  // Calls by person and Pacific date. 11:30 PM Pacific on Dec 5 is already Dec 6 in UTC.
  const ids = (await db.query('SELECT id, name FROM contacts')).rows;
  const id = (n) => ids.find((c) => c.name === n).id;
  const log = (jar, contact, at, outcome = 'no_answer') => call(jar, 'POST', `/contacts/${id(contact)}/calls`, { outcome, calledAt: at, notes: `${contact} ${at}` });
  await log(ro, 'ACI Coatings', '2026-12-05T08:30:00Z'); // Dec 5, 12:30 AM PT
  await log(ro, 'ACI Coatings', '2026-12-06T07:30:00Z', 'connected'); // Dec 5, 11:30 PM PT
  await log(ro, 'Express Painting', '2026-12-06T08:30:00Z'); // Dec 6, 12:30 AM PT
  await log(ro, 'Express Painting', '2026-12-05T07:59:00Z'); // Dec 4, 11:59 PM PT
  await log(jo, 'Century Painting', '2026-12-05T20:00:00Z', 'voicemail'); // Dec 5, noon PT, by Jo

  let r = (await run('list_calls', { made_by: 'Ro', date: '2026-12-05' })).data;
  assert.equal(r.time_zone, 'America/Los_Angeles');
  assert.equal(r.total_logged_calls_in_window, 2);
  assert.deepEqual(r.calls.map((c) => c.local_time), ['2026-12-05 23:30', '2026-12-05 00:30']);
  assert.deepEqual(r.by_outcome, { connected: 1, no_answer: 1 });
  r = (await run('list_calls', { date: '2026-12-05' })).data;
  assert.equal(r.total_logged_calls_in_window, 3);
  assert.equal(r.made_by, 'everyone');
  r = (await run('list_calls', { made_by: 'Ro', from_date: '2026-12-04', to_date: '2026-12-06' })).data;
  assert.equal(r.total_logged_calls_in_window, 4);
  // The same day in UTC gives a different answer, as it should.
  assert.equal((await run('list_calls', { made_by: 'Ro', date: '2026-12-05', time_zone: 'UTC' })).data.total_logged_calls_in_window, 2);
  assert.match((await run('list_calls', { date: '2026-12-05', time_zone: 'Mars/Base' })).error, /Unknown time zone/);

  // Last N calls by a person, newest first (includes the earlier Dec 7 call in the first test).
  const lastN = await run('list_calls', { made_by: 'ro@x.com', limit: 3 });
  assert.equal(lastN.error, null);
  r = lastN.data;
  assert.equal(r.returned, 3);
  assert.equal(r.more_not_shown, true);
  assert.deepEqual(r.calls.map((c) => c.local_time), ['2026-12-07 11:00', '2026-12-06 00:30', '2026-12-05 23:30']);
  assert.equal((await run('list_calls', { made_by: 'Jo' })).data.calls.length, 1);

  // Board moves: a dragged card shows up separately; a move made while logging a call does not.
  const entry = (await db.query('SELECT e.id FROM pipeline_entries e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.contact_id = $1 AND p.kind = $2', [id('Express Painting'), 'board'])).rows[0];
  const stages = (await call(ro, 'GET', '/pipelines')).body.pipelines.find((p) => p.kind === 'board').stages;
  await call(ro, 'PATCH', `/entries/${entry.id}`, { stageId: stages.find((x) => x.name === 'Attempted').id });
  const aciEntry = (await db.query('SELECT e.id FROM pipeline_entries e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.contact_id = $1 AND p.kind = $2', [id('ACI Coatings'), 'board'])).rows[0];
  await call(ro, 'POST', `/contacts/${id('ACI Coatings')}/calls`, { outcome: 'connected', entryId: aciEntry.id, stageId: stages.find((x) => x.name === 'Connected').id });
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  r = (await run('list_calls', { made_by: 'Ro', date: today })).data;
  assert.deepEqual(r.board_moves_without_a_logged_call.map((m) => [m.lead, m.to_column]), [['Express Painting', 'Attempted']]);
  assert.ok(r.calls.some((c) => c.lead === 'ACI Coatings' && c.moved_to === 'Connected'));
  assert.equal((await run('list_calls', { made_by: 'Ro', date: today, include_board_moves: false })).data.board_moves_without_a_logged_call, undefined);
});

test('to-do action types and edits; a call logged as Meeting booked books the meeting', { skip }, async () => {
  const ro = {};
  await call(ro, 'POST', '/auth/login', { email: 'ro@x.com', password: 'password1' });
  const century = (await db.query("SELECT id, next_follow_up_at, call_count FROM contacts WHERE name = 'Century Painting'")).rows[0];

  // Quick action types, set on create and changed later; edits to title and time save right away.
  let r = await call(ro, 'POST', '/tasks', { title: 'Call back Carlos', kind: 'call_back_person', contactId: century.id, newPerson: { name: 'Carlos Ruiz', role: 'Estimator' } });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.task.kind, r.body.task.person_name], ['call_back_person', 'Carlos Ruiz']);
  const tid = r.body.task.id;
  r = await call(ro, 'PATCH', `/tasks/${tid}`, { title: 'Send Carlos the demo', kind: 'send_demo', dueAt: '2026-12-09T10:30:00-08:00' });
  assert.deepEqual([r.body.task.title, r.body.task.kind, new Date(r.body.task.due_at).toISOString()], ['Send Carlos the demo', 'send_demo', '2026-12-09T18:30:00.000Z']);
  assert.equal(r.body.task.person_name, 'Carlos Ruiz');
  r = await call(ro, 'PATCH', `/tasks/${tid}`, { dueAt: null, kind: null });
  assert.deepEqual([r.body.task.due_at, r.body.task.kind], [null, null]);
  assert.equal((await call(ro, 'PATCH', `/tasks/${tid}`, { kind: 'fax' })).status, 400);
  assert.equal((await call(ro, 'POST', '/tasks', { title: 'Email pricing', kind: 'email' })).body.task.kind, 'email');

  // Logging "Meeting booked" with a time puts the meeting on the calendar, linked to the call.
  r = await call(ro, 'POST', `/contacts/${century.id}/calls`, {
    outcome: 'meeting_booked', notes: 'Demo for the estimating team',
    meeting: { startsAt: '2026-12-10T13:00:00-08:00', durationMin: 45, location: 'Zoom', newPerson: { name: 'Carlos Ruiz', role: 'Estimator' } },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.meeting.existing, false);
  const m = (await call(ro, 'GET', `/meetings/${r.body.meeting.id}`)).body.meeting;
  assert.deepEqual([m.call_id, m.person_name, m.title, m.location, m.status], [r.body.call.id, 'Carlos Ruiz', 'Meeting with Century Painting', 'Zoom', 'scheduled']);
  assert.equal(new Date(m.ends_at) - new Date(m.starts_at), 45 * 60000);
  // It reused the saved person instead of adding a second Carlos.
  assert.equal((await db.query('SELECT count(*)::int AS n FROM people WHERE contact_id = $1 AND name = $2', [century.id, 'Carlos Ruiz'])).rows[0].n, 1);
  // The lead's follow-up date is left alone, and no follow-up task is made.
  const after = (await db.query('SELECT next_follow_up_at, call_count FROM contacts WHERE id = $1', [century.id])).rows[0];
  assert.deepEqual([after.next_follow_up_at, after.call_count], [century.next_follow_up_at, century.call_count + 1]);

  // Logging the same booking again links to the meeting already there.
  r = await call(ro, 'POST', `/contacts/${century.id}/calls`, { outcome: 'meeting_booked', meeting: { startsAt: '2026-12-10T21:00:00Z' } });
  assert.equal(r.body.meeting.existing, true);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM meetings WHERE contact_id = $1 AND starts_at = '2026-12-10T21:00:00Z'", [century.id])).rows[0].n, 1);
  // A call with no meeting time books nothing.
  r = await call(ro, 'POST', `/contacts/${century.id}/calls`, { outcome: 'meeting_booked' });
  assert.equal(r.body.meeting, null);
  assert.equal((await call(ro, 'POST', `/contacts/${century.id}/calls`, { outcome: 'meeting_booked', meeting: { startsAt: 'next tuesday' } })).status, 400);

  // The same from Claude.
  const run = await mcp();
  const mc = await run('log_call', { lead_id: century.id, outcome: 'meeting_booked', notes: 'Follow-up demo booked', meeting_at: '2026-12-15T09:00:00-08:00', meeting_person_name: 'Carlos Ruiz' });
  assert.equal(mc.error, null);
  assert.equal(mc.data.meeting_already_on_calendar, false);
  const dec15 = (await run('list_meetings', { from_date: '2026-12-15', to_date: '2026-12-15' })).data;
  assert.deepEqual([dec15.count, dec15.meetings[0].person_name], [1, 'Carlos Ruiz']);
  const t = await run('add_todo', { title: 'Call back the owner', type: 'call_back' });
  assert.equal(t.data.todo.kind, 'call_back');
  assert.equal((await run('update_todo', { task_id: t.data.todo.id, type: 'email' })).data.todo.kind, 'email');
});

test('deleting a tagged name from a to-do drops just that tag', { skip }, async () => {
  const ro = {};
  await call(ro, 'POST', '/auth/login', { email: 'ro@x.com', password: 'password1' });
  const express = (await db.query("SELECT id FROM contacts WHERE name = 'Express Painting'")).rows[0];
  let r = await call(ro, 'POST', '/tasks', { title: 'Call back Daniel at Express Painting', contactId: express.id, newPerson: { name: 'Daniel', role: 'Owner' } });
  const id = r.body.task.id;
  assert.deepEqual([r.body.task.contact_id, r.body.task.person_name], [express.id, 'Daniel']);
  r = await call(ro, 'PATCH', `/tasks/${id}`, { title: 'Call back at Express Painting', personId: null });
  assert.deepEqual([r.body.task.contact_id, r.body.task.person_id], [express.id, null]);
  r = await call(ro, 'PATCH', `/tasks/${id}`, { title: 'Call back', contactId: null, personId: null });
  assert.deepEqual([r.body.task.contact_id, r.body.task.person_id, r.body.task.title], [null, null, 'Call back']);
  // The person saved at the company stays saved.
  assert.equal((await db.query("SELECT count(*)::int AS n FROM people WHERE contact_id = $1 AND name = 'Daniel'", [express.id])).rows[0].n, 1);
});

test('undo: the inverse patches and restore bodies put a to-do back exactly', { skip }, async () => {
  const { inversePatch, restoreBody } = await import('../../client/src/lib.ts');
  const ro = {};
  await call(ro, 'POST', '/auth/login', { email: 'ro@x.com', password: 'password1' });
  const aci = (await db.query("SELECT id FROM contacts WHERE name = 'ACI Coatings'")).rows[0];
  let r = await call(ro, 'POST', '/tasks', { title: 'Send demo to Clayton at ACI Coatings', kind: 'send_demo', dueAt: '2026-12-09T21:00:00Z', contactId: aci.id, newPerson: { name: 'Clayton', role: 'Founder' } });
  const original = r.body.task;
  const pick = (t) => ({ title: t.title, kind: t.kind, due: t.due_at && new Date(t.due_at).toISOString(), done: t.done, contact: t.contact_id, person: t.person_id, assignee: t.assignee_id });

  // Each kind of change, then its undo.
  for (const patch of [{ title: 'Email Clayton' }, { dueAt: null }, { kind: 'email' }, { done: true }, { title: 'Send demo', contactId: null, personId: null }]) {
    const before = (await call(ro, 'GET', '/tasks?assignee=all&status=')).body.tasks.find((t) => t.id === original.id);
    await call(ro, 'PATCH', `/tasks/${original.id}`, patch);
    r = await call(ro, 'PATCH', `/tasks/${original.id}`, inversePatch(before, patch));
    assert.equal(r.status, 200);
    assert.deepEqual(pick(r.body.task), pick(original), JSON.stringify(patch));
  }

  // Delete, then undo it: it comes back with the same text, time, type, tag and owner.
  assert.equal((await call(ro, 'DELETE', `/tasks/${original.id}`)).status, 200);
  r = await call(ro, 'POST', '/tasks', restoreBody(original));
  assert.equal(r.status, 201);
  assert.deepEqual(pick(r.body.task), pick(original));
});
