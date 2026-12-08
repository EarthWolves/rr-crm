// MCP server so an AI assistant can work the cold-call loop: look up a lead, log the call with
// detailed notes, move the lead to the right column, and record action items as tasks.
// Stateless Streamable HTTP at /mcp. Enabled only when MCP_TOKEN is set; the token is accepted
// as "Authorization: Bearer <token>" or as the last path segment (/mcp/<token>) for clients that
// can't send headers. Writes are made as the user named by MCP_USER_EMAIL (default: first admin).
import crypto from 'node:crypto';
import { Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { query, tx } from './db.js';
import { HttpError, broadcast, notFound, parse } from './util.js';
import { OUTCOMES, TASK_KINDS, addNote, createTask, logCall, updateTask } from './routes/activity.js';
import { PERSON_SELECT, findOrCreatePerson, search } from './routes/people.js';
import { MEETING_STATUSES, addMeetingNote, bookMeeting, getMeeting, listMeetings, updateMeeting } from './routes/meetings.js';
import { addEntries, moveEntry } from './routes/pipelines.js';
import { contactSchema, createContact, normPhone, normSite, updateContact } from './routes/contacts.js';
import { TRADE_NAMES } from './trades.js';

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

function tokenOk(req) {
  const expected = process.env.MCP_TOKEN;
  if (!expected) return false;
  const header = req.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : req.params.token;
  return Boolean(given) && crypto.timingSafeEqual(digest(given), digest(expected));
}

async function actingUser() {
  const email = process.env.MCP_USER_EMAIL?.trim().toLowerCase();
  const { rows } = email
    ? await query('SELECT id, name, email FROM users WHERE email = $1', [email])
    : await query(`SELECT id, name, email FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1`);
  return rows[0] || null;
}

const iso = z.string().datetime({ offset: true });
const leadId = z.string().uuid().describe('Lead (contact) id from find_leads');
const stageHint = 'Column name on the pipeline board, e.g. "Voicemail Left" or "Meeting Booked" (case-insensitive; a unique partial match works)';
const pipelineHint = 'Pipeline name or id. Optional when the lead is on exactly one pipeline, or only one pipeline exists';

const LEAD_COLUMNS = `c.id, c.name, c.phone, c.email, c.website, c.contact_person, c.contact_title, c.city, c.state,
  c.company_type, c.trades, c.tags, c.call_count, c.last_called_at, c.last_outcome, c.next_follow_up_at,
  (SELECT u.name FROM users u WHERE u.id = c.owner_id) AS owner,
  COALESCE((SELECT json_agg(json_build_object('entry_id', e.id, 'pipeline', p.name, 'pipeline_id', p.id, 'stage', s.name) ORDER BY p.position, p.created_at)
    FROM pipeline_entries e JOIN pipelines p ON p.id = e.pipeline_id JOIN stages s ON s.id = e.stage_id
    WHERE e.contact_id = c.id), '[]') AS columns`;

// Match a name (or id) against a list: exact id, exact name, then a unique partial match.
function pick(list, wanted, what) {
  const w = String(wanted).trim().toLowerCase();
  const found = list.find((x) => x.id === wanted) || list.find((x) => x.name.toLowerCase() === w);
  if (found) return found;
  const partial = list.filter((x) => x.name.toLowerCase().includes(w));
  if (partial.length === 1) return partial[0];
  const names = list.map((x) => x.name).join(', ');
  throw new HttpError(400, partial.length ? `"${wanted}" matches more than one ${what}: ${partial.map((x) => x.name).join(', ')}` : `No ${what} called "${wanted}". Options: ${names}`);
}

async function resolvePipeline(db, contactId, pipeline) {
  const { rows: pipelines } = await db.query('SELECT id, name FROM pipelines ORDER BY position, created_at');
  if (!pipelines.length) throw new HttpError(400, 'There are no pipelines yet');
  if (pipeline) return pick(pipelines, pipeline, 'pipeline');
  const { rows: on } = await db.query(
    'SELECT p.id, p.name FROM pipeline_entries e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.contact_id = $1',
    [contactId],
  );
  if (on.length === 1) return on[0];
  if (!on.length && pipelines.length === 1) return pipelines[0];
  const among = on.length ? on : pipelines;
  throw new HttpError(400, `Say which pipeline: ${among.map((p) => p.name).join(', ')}`);
}

// With no pipeline named and the lead on several, use the one pipeline that has a column matching
// the name (e.g. "Meeting Booked" is only on Cold Calls, "Customer" only on the Sales Funnel).
async function pipelineByColumn(db, contactId, stage) {
  const { rows: on } = await db.query(
    'SELECT p.id, p.name FROM pipeline_entries e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.contact_id = $1',
    [contactId],
  );
  if (on.length < 2) return null;
  const w = String(stage).trim().toLowerCase();
  const matches = [];
  for (const p of on) {
    const { rows: stages } = await db.query('SELECT name FROM stages WHERE pipeline_id = $1', [p.id]);
    const exact = stages.some((s) => s.name.toLowerCase() === w);
    const partial = stages.filter((s) => s.name.toLowerCase().includes(w)).length === 1;
    if (exact || partial) matches.push({ p, exact });
  }
  const exact = matches.filter((m) => m.exact);
  if (exact.length === 1) return exact[0].p;
  return matches.length === 1 ? matches[0].p : null;
}

// Find (or create, at the first column) the lead's entry on a pipeline and resolve the target column.
async function resolveMove(db, contactId, stage, pipeline, userId) {
  const p = (!pipeline && (await pipelineByColumn(db, contactId, stage))) || (await resolvePipeline(db, contactId, pipeline));
  const { rows: stages } = await db.query('SELECT id, name FROM stages WHERE pipeline_id = $1 ORDER BY position', [p.id]);
  const target = pick(stages, stage, `column on ${p.name}`);
  let { rows: entry } = await db.query('SELECT id FROM pipeline_entries WHERE pipeline_id = $1 AND contact_id = $2', [p.id, contactId]);
  if (!entry[0]) {
    await addEntries(db, p.id, [contactId], null, userId);
    ({ rows: entry } = await db.query('SELECT id FROM pipeline_entries WHERE pipeline_id = $1 AND contact_id = $2', [p.id, contactId]));
  }
  return { entryId: entry[0].id, stageId: target.id };
}

async function assertLead(db, id) {
  const { rows } = await db.query('SELECT id, name FROM contacts WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Lead');
  return rows[0];
}

async function leadSummary(db, id) {
  const { rows } = await db.query(`SELECT ${LEAD_COLUMNS} FROM contacts c WHERE c.id = $1`, [id]);
  return rows[0];
}

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] });

export function buildServer(user) {
  const server = new McpServer({ name: 'rr-crm', version: '1.0.0' });
  const changed = () => broadcast({ path: '/mcp', method: 'POST', by: 'mcp' });

  const findUser = async (db, who) => {
    if (!who || who === 'me') return user;
    const { rows } = await db.query('SELECT id, name, email FROM users ORDER BY created_at');
    const w = String(who).trim().toLowerCase();
    const byEmail = rows.find((u) => u.email.toLowerCase() === w);
    return byEmail || pick(rows, who, 'CRM user');
  };
  const tool = (name, description, inputSchema, run, { write = false } = {}) => {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: !write, destructiveHint: false } }, async (args) => {
      try {
        const result = write ? await tx((db) => run(db, args)) : await run({ query }, args);
        if (write) changed();
        return ok(result);
      } catch (err) {
        const message = err instanceof HttpError ? err.message : err.code === '22P02' ? 'Invalid id' : 'Something went wrong';
        if (!(err instanceof HttpError)) console.error('MCP tool error', name, err);
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    });
  };

  tool(
    'find_leads',
    'Search leads by company name, phone number (any format), website, email, contact person or city. Returns each lead with its phone, website, call history summary and current pipeline column.',
    { query: z.string().trim().min(1).describe('Name, phone, website, email, person or city'), limit: z.number().int().min(1).max(50).optional() },
    async (db, { query: q, limit }) => {
      const digits = q.replace(/\D/g, '');
      const params = [`%${q}%`, q];
      let phone = '';
      if (digits.length >= 4) {
        params.push(`%${digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits}%`);
        phone = ` OR regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g') LIKE $3`;
      }
      const { rows } = await db.query(
        `SELECT ${LEAD_COLUMNS} FROM contacts c
         WHERE c.name ILIKE $1 OR c.website ILIKE $1 OR c.email ILIKE $1 OR c.contact_person ILIKE $1 OR c.city ILIKE $1 OR c.phone ILIKE $1${phone}
         ORDER BY (lower(c.name) = lower($2)) DESC, lower(c.name) LIMIT ${limit || 10}`,
        params,
      );
      return { count: rows.length, leads: rows };
    },
  );

  tool(
    'get_lead',
    'Everything about one lead: contact details, current columns, saved people, meetings, recent calls, notes and open to-dos.',
    { lead_id: leadId },
    async (db, { lead_id }) => {
      await assertLead(db, lead_id);
      const [lead, calls, notes, tasks, extra, people, meetings] = await Promise.all([
        leadSummary(db, lead_id),
        db.query(`SELECT cl.id, cl.called_at, cl.outcome, cl.duration_sec, cl.notes, u.name AS by FROM calls cl LEFT JOIN users u ON u.id = cl.user_id
                  WHERE cl.contact_id = $1 ORDER BY cl.called_at DESC LIMIT 10`, [lead_id]),
        db.query(`SELECT n.id, n.created_at, n.body, n.pinned, n.meeting_id, n.source, u.name AS by FROM notes n LEFT JOIN users u ON u.id = n.user_id
                  WHERE n.contact_id = $1 ORDER BY n.pinned DESC, n.created_at DESC LIMIT 20`, [lead_id]),
        db.query(`SELECT t.id, t.title, t.due_at, t.done, p.name AS person, p.role AS person_role, u.name AS assignee
                  FROM tasks t LEFT JOIN people p ON p.id = t.person_id LEFT JOIN users u ON u.id = t.assignee_id
                  WHERE t.contact_id = $1 AND NOT t.done ORDER BY t.due_at NULLS LAST`, [lead_id]),
        db.query('SELECT description, employees, est_revenue, custom FROM contacts WHERE id = $1', [lead_id]),
        db.query('SELECT id, name, role, phone, email FROM people WHERE contact_id = $1 ORDER BY created_at', [lead_id]),
        db.query(`SELECT m.id, m.title, m.starts_at, m.ends_at, m.status, m.location, p.name AS person, p.role AS person_role,
                    (SELECT count(*)::int FROM notes n WHERE n.meeting_id = m.id) AS note_count
                  FROM meetings m LEFT JOIN people p ON p.id = m.person_id WHERE m.contact_id = $1 ORDER BY m.starts_at DESC LIMIT 20`, [lead_id]),
      ]);
      return {
        ...lead, ...extra.rows[0], people: people.rows, meetings: meetings.rows,
        recent_calls: calls.rows, notes: notes.rows, open_tasks: tasks.rows,
      };
    },
  );

  tool(
    'list_pipelines',
    'List pipelines and their columns (stages) in board order, with how many leads sit in each.',
    {},
    async (db) => {
      const { rows } = await db.query(`
        SELECT p.id, p.name, p.kind, COALESCE((SELECT json_agg(json_build_object('name', s.name, 'kind', s.kind,
          'leads', (SELECT count(*)::int FROM pipeline_entries e WHERE e.stage_id = s.id)) ORDER BY s.position)
          FROM stages s WHERE s.pipeline_id = p.id), '[]') AS columns
        FROM pipelines p ORDER BY p.position, p.created_at`);
      return { pipelines: rows };
    },
  );

  tool(
    'log_call',
    `Log a cold call on a lead, exactly like the call logger in the app: records the outcome and notes, bumps the call count and last outcome, optionally moves the lead to a column and sets a follow-up (which also creates a "Follow up with ..." task). When the call booked a meeting, pass meeting_at (and who it's with) to put it on the meetings calendar too. Write notes as detailed as possible: who you spoke with, what was said, objections, current suppliers or tools, budget, timing, next steps. Outcomes: ${OUTCOMES.join(', ')}.`,
    {
      lead_id: leadId,
      outcome: z.enum(OUTCOMES),
      notes: z.string().trim().max(20000).describe('Detailed call notes'),
      move_to_column: z.string().trim().min(1).optional().describe(stageHint),
      pipeline: z.string().trim().min(1).optional().describe(pipelineHint),
      follow_up_at: iso.optional().describe('ISO 8601 date-time with timezone offset for the next follow-up'),
      duration_sec: z.number().int().min(0).max(86400).optional(),
      called_at: iso.optional().describe('When the call happened; defaults to now'),
      meeting_at: iso.optional().describe('When the call booked a meeting: its start (ISO 8601 with offset). Puts it on the CRM calendar, linked to this call'),
      meeting_minutes: z.number().int().min(5).max(1440).optional().describe('Meeting length; default 30'),
      meeting_title: z.string().trim().max(300).optional(),
      meeting_location: z.string().trim().max(2000).optional().describe('Address, phone or video link'),
      meeting_person_id: z.string().uuid().optional().describe('Saved person the meeting is with'),
      meeting_person_name: z.string().trim().max(200).optional().describe('Name of who the meeting is with; saved as a person if new'),
      meeting_person_role: z.string().trim().max(200).optional(),
    },
    async (db, a) => {
      const lead = await assertLead(db, a.lead_id);
      const move = a.move_to_column ? await resolveMove(db, lead.id, a.move_to_column, a.pipeline, user.id) : {};
      const meeting = a.meeting_at ? {
        startsAt: a.meeting_at, durationMin: a.meeting_minutes, title: a.meeting_title, location: a.meeting_location,
        personId: a.meeting_person_id,
        newPerson: a.meeting_person_name || a.meeting_person_role ? { name: a.meeting_person_name || null, role: a.meeting_person_role || null } : undefined,
      } : undefined;
      const call = await logCall(db, lead.id, {
        outcome: a.outcome, notes: a.notes, durationSec: a.duration_sec, calledAt: a.called_at,
        entryId: move.entryId, stageId: move.stageId, followUpAt: a.follow_up_at, meeting,
      }, user.id);
      return {
        logged_call_id: call.id,
        ...(call.meeting ? { meeting_id: call.meeting.id, meeting_already_on_calendar: call.meeting.existing } : {}),
        lead: await leadSummary(db, lead.id),
      };
    },
    { write: true },
  );

  tool(
    'add_note',
    'Add a note to a lead (shows on the lead page and the board card). Use for details that are not a call, or extra context after a call.',
    { lead_id: leadId, body: z.string().trim().min(1).max(50000), pinned: z.boolean().optional().describe('Pin to the top of the lead\'s notes') },
    async (db, { lead_id, body, pinned }) => {
      await assertLead(db, lead_id);
      const note = await addNote(db, lead_id, { body, pinned }, user.id);
      return { note_id: note.id, created_at: note.created_at };
    },
    { write: true },
  );

  tool(
    'move_lead',
    'Move a lead to a column on a pipeline board, e.g. a Cold Calls column or a Sales Funnel stage (Cold calling, Identifying ICP, Call with them, Design partner / pilot, Customer, Not a fit). Adds the lead to the pipeline first if it is not on it. With no pipeline named, the pipeline that has that column is used.',
    { lead_id: leadId, column: z.string().trim().min(1).describe(stageHint), pipeline: z.string().trim().min(1).optional().describe(pipelineHint) },
    async (db, { lead_id, column, pipeline }) => {
      await assertLead(db, lead_id);
      const { entryId, stageId } = await resolveMove(db, lead_id, column, pipeline, user.id);
      await moveEntry(db, entryId, stageId, user.id);
      return { lead: await leadSummary(db, lead_id) };
    },
    { write: true },
  );

  tool(
    'add_action_item',
    'Record an action item from a call (send an email, book a meeting, send a quote, call back) as a task on the lead, assigned to the CRM user. With a due date it also sets the lead\'s next follow-up unless set_follow_up is false.',
    {
      lead_id: leadId,
      title: z.string().trim().min(1).max(500).describe('e.g. "Email pricing sheet to Mike (mike@acme.com)"'),
      due_at: iso.optional().describe('ISO 8601 date-time with timezone offset'),
      set_follow_up: z.boolean().optional(),
      person_id: z.string().uuid().optional().describe('A saved person at the company to tag'),
      person_name: z.string().trim().max(200).optional().describe('Tag a person by name; saved at the company if new'),
      person_role: z.string().trim().max(200).optional().describe('Their role, e.g. "Estimator"; a role alone is fine'),
    },
    async (db, { lead_id, title, due_at, set_follow_up, person_id, person_name, person_role }) => {
      await assertLead(db, lead_id);
      const task = await createTask(db, {
        title, contactId: lead_id, dueAt: due_at, personId: person_id,
        newPerson: person_name || person_role ? { name: person_name || null, role: person_role || null } : undefined,
      }, user.id);
      if (due_at && set_follow_up !== false) {
        await db.query('UPDATE contacts SET next_follow_up_at = $2, updated_at = now() WHERE id = $1', [lead_id, due_at]);
      }
      return { task: { id: task.id, title: task.title, due_at: task.due_at, person: task.person_name, person_role: task.person_role } };
    },
    { write: true },
  );

  tool(
    'list_tasks',
    'List to-dos / tasks (action items), open by default. Filter by lead, or by whose list they are on (assignee: "me" for the user Claude acts as, a CRM user name or email, or "all", the default).',
    {
      lead_id: leadId.optional(),
      status: z.enum(['open', 'done', 'all']).optional(),
      assignee: z.string().trim().max(200).optional(),
      due_before: iso.optional().describe('Only to-dos due before this time, e.g. the end of today'),
    },
    async (db, { lead_id, status = 'open', assignee, due_before }) => {
      const params = [];
      const where = [];
      if (lead_id) where.push(`t.contact_id = $${params.push(lead_id)}`);
      if (assignee && assignee !== 'all') where.push(`t.assignee_id = $${params.push((await findUser(db, assignee)).id)}`);
      if (due_before) where.push(`t.due_at < $${params.push(due_before)}`);
      if (status !== 'all') where.push(status === 'open' ? 'NOT t.done' : 't.done');
      const { rows } = await db.query(
        `SELECT t.id, t.title, t.due_at, t.done, t.done_at, c.id AS lead_id, c.name AS lead, c.phone, c.email, u.name AS assignee,
           p.id AS person_id, p.name AS person, p.role AS person_role
         FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id LEFT JOIN users u ON u.id = t.assignee_id
         LEFT JOIN people p ON p.id = t.person_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.done, t.due_at NULLS LAST, t.created_at DESC LIMIT 200`,
        params,
      );
      return { count: rows.length, tasks: rows };
    },
  );

  tool(
    'complete_task',
    'Mark a task done (or reopen it with done: false).',
    { task_id: z.string().uuid(), done: z.boolean().optional() },
    async (db, { task_id, done = true }) => {
      const { rows } = await db.query(
        `UPDATE tasks SET done = $2, done_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1 RETURNING id, title, done, done_at`,
        [task_id, done],
      );
      if (!rows[0]) throw notFound('Task');
      return { task: rows[0] };
    },
    { write: true },
  );

  // Plain schemas for the tool's input (JSON Schema can't express the app's transforms);
  // values are then validated by the app's own contact schema.
  const text = z.string().trim().max(10000).nullable().optional();
  const editable = {
    phone: text, email: text, website: text, contact_person: text, contact_title: text,
    city: text, state: text, description: text,
    tags: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  };
  tool(
    'update_lead',
    'Update a lead\'s details learned on a call, such as the decision maker\'s name, title or email. Only the fields given change; the change is recorded on the lead\'s timeline. Tags replace the existing tag list.',
    { lead_id: leadId, ...editable },
    async (db, { lead_id, ...fields }) => {
      await assertLead(db, lead_id);
      if (!Object.keys(fields).length) throw new HttpError(400, 'Nothing to update');
      await updateContact(db, lead_id, contactSchema.partial().parse(fields), user.id);
      return { lead: await leadSummary(db, lead_id) };
    },
    { write: true },
  );

  tool(
    'create_lead',
    `Add a new lead (a company) to the CRM, e.g. from research. First checks for a lead with the same phone, website or name and returns it instead of creating a duplicate (allow_duplicate: true creates anyway). The lead is owned by the CRM user and placed on a pipeline: the given pipeline and column, or by default the first column of the cold-call list (the first pipeline). add_to_pipeline: false skips that. Trades are detected from the name and description when not given. Known trades: ${TRADE_NAMES.join(', ')}.`,
    {
      name: z.string().trim().min(1).max(500).describe('Company name'),
      ...editable,
      company_type: text,
      employees: text.describe('Headcount, e.g. "25" or "10-50"'),
      est_revenue: text,
      trades: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
      note: z.string().trim().max(50000).optional().describe('A first note on the lead, e.g. research findings, estimators found and sources'),
      pipeline: z.string().trim().min(1).optional().describe('Pipeline name or id; defaults to the first pipeline that is not a funnel (the cold-call list)'),
      column: z.string().trim().min(1).optional().describe('Column to place the lead in; defaults to the first column'),
      add_to_pipeline: z.boolean().optional(),
      allow_duplicate: z.boolean().optional(),
    },
    async (db, { note, pipeline, column, add_to_pipeline, allow_duplicate, trades, ...fields }) => {
      if (!allow_duplicate) {
        const phone = normPhone(fields.phone).slice(-10);
        const site = normSite(fields.website).split('/')[0];
        const { rows } = await db.query(
          `SELECT id, name, phone, website FROM contacts
           WHERE lower(name) = lower($1)
              OR ($2 <> '' AND right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $2)
              OR ($3 <> '' AND website ILIKE '%' || $3 || '%')
           LIMIT 5`,
          [fields.name, phone.length >= 7 ? phone : '', site],
        );
        const dupes = rows.filter((r) => r.name.toLowerCase() === fields.name.toLowerCase()
          || (phone.length >= 7 && normPhone(r.phone).slice(-10) === phone)
          || (site && normSite(r.website).split('/')[0] === site));
        if (dupes.length) {
          return {
            created: false,
            message: 'A lead with the same name, phone or website already exists; nothing was created. Use update_lead to add details, or allow_duplicate: true.',
            existing: await Promise.all(dupes.map((d) => leadSummary(db, d.id))),
          };
        }
      }
      const known = (t) => TRADE_NAMES.find((n) => n.toLowerCase() === t.toLowerCase()) || t;
      const body = parse(contactSchema, { ...fields, ...(trades?.length ? { trades: [...new Set(trades.map(known))] } : {}) });
      const contact = await createContact(db, body, user.id);
      if (note) await addNote(db, contact.id, { body: note }, user.id);
      if (add_to_pipeline !== false) {
        const { rows: pipelines } = await db.query(`SELECT id, name FROM pipelines ORDER BY (kind = 'funnel'), position, created_at`);
        if (pipeline || pipelines.length) {
          const p = pipeline ? pick(pipelines, pipeline, 'pipeline') : pipelines[0];
          const { rows: stages } = await db.query('SELECT id, name FROM stages WHERE pipeline_id = $1 ORDER BY position', [p.id]);
          const stage = column ? pick(stages, column, `column on ${p.name}`) : stages[0];
          if (stage) await addEntries(db, p.id, [contact.id], stage.id, user.id);
        }
      }
      return { created: true, lead: await leadSummary(db, contact.id) };
    },
    { write: true },
  );

  // ---------- People, to-dos, meetings, search, call history ----------

  const personArgs = {
    person_id: z.string().uuid().optional().describe('A saved person at the company (from search, get_lead or list_people)'),
    person_name: z.string().trim().max(200).optional().describe('Name of a person at the company; saved as a new person if they are not saved yet'),
    person_role: z.string().trim().max(200).optional().describe('Their role, e.g. "Estimator" or "Owner". A role alone (no name) is fine'),
  };
  const personInput = (a) => ({
    personId: a.person_id,
    newPerson: a.person_name || a.person_role ? { name: a.person_name || null, role: a.person_role || null } : undefined,
  });
  const tzArg = z.string().trim().max(64).optional().describe('IANA time zone for dates; defaults to America/Los_Angeles (Pacific)');
  const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const checkTz = async (db, tz) => {
    const zone = tz || 'America/Los_Angeles';
    const { rows } = await db.query('SELECT count(*)::int AS n FROM pg_timezone_names WHERE name = $1', [zone]);
    if (!rows[0].n) throw new HttpError(400, `Unknown time zone "${zone}"`);
    return zone;
  };

  tool(
    'search',
    'Quick search across the CRM: companies (by name, website, phone or city) and saved people (by name or role, or by their company\'s name). Use it to find the ids to tag on to-dos and meetings.',
    { query: z.string().trim().min(1).max(200), lead_id: leadId.optional().describe('Only people at this company') },
    async (db, { query: q, lead_id }) => search(db, q, { contactId: lead_id || null, limit: 15 }),
  );

  tool(
    'list_people',
    'People saved at a company (name, role, phone, email), plus the lead\'s own contact person field.',
    { lead_id: leadId },
    async (db, { lead_id }) => {
      await assertLead(db, lead_id);
      const { rows } = await db.query(`${PERSON_SELECT} WHERE p.contact_id = $1 ORDER BY p.created_at`, [lead_id]);
      const { rows: c } = await db.query('SELECT contact_person, contact_title FROM contacts WHERE id = $1', [lead_id]);
      return { people: rows, lead_contact_person: c[0].contact_person ? { name: c[0].contact_person, role: c[0].contact_title } : null };
    },
  );

  tool(
    'add_person',
    'Save a person at a company by name and/or role (e.g. name "Carlos", role "Estimator"). If someone with that name (or that role with no name) is already saved there, returns them and fills in any missing details.',
    {
      lead_id: leadId,
      name: z.string().trim().max(200).optional(),
      role: z.string().trim().max(200).optional(),
      phone: z.string().trim().max(100).optional(),
      email: z.string().trim().max(300).optional(),
    },
    async (db, { lead_id, ...fields }) => findOrCreatePerson(db, lead_id, fields, user.id),
    { write: true },
  );

  tool(
    'add_todo',
    'Add a to-do to a CRM user\'s home-screen list (yours by default). It can tag a company (lead_id) and a person there: a saved person_id, or person_name / person_role, which saves a new person when needed. Use this for any action item, with or without a company.',
    {
      title: z.string().trim().min(1).max(500),
      type: z.enum(TASK_KINDS).optional().describe('Quick action type: call_back, email, call_back_person (call back a specific person) or send_demo'),
      lead_id: leadId.optional(),
      ...personArgs,
      due_at: iso.optional().describe('ISO 8601 date-time with timezone offset'),
      assignee: z.string().trim().max(200).optional().describe('CRM user name or email; defaults to the user Claude acts as'),
    },
    async (db, a) => {
      const who = await findUser(db, a.assignee);
      if (a.lead_id) await assertLead(db, a.lead_id);
      const task = await createTask(db, { title: a.title, kind: a.type, contactId: a.lead_id, dueAt: a.due_at, assigneeId: who.id, ...personInput(a) }, user.id);
      return { todo: task };
    },
    { write: true },
  );

  tool(
    'update_todo',
    'Change a to-do: its title, action type, due date (null clears it), done state, company or person.',
    {
      task_id: z.string().uuid(),
      title: z.string().trim().min(1).max(500).optional(),
      type: z.enum(TASK_KINDS).nullable().optional().describe('call_back, email, call_back_person, send_demo, or null to clear'),
      due_at: iso.nullable().optional(),
      done: z.boolean().optional(),
      lead_id: leadId.nullable().optional(),
      ...personArgs,
      assignee: z.string().trim().max(200).optional(),
    },
    async (db, a) => {
      const patch = {};
      if (a.title !== undefined) patch.title = a.title;
      if (a.type !== undefined) patch.kind = a.type;
      if (a.due_at !== undefined) patch.dueAt = a.due_at;
      if (a.done !== undefined) patch.done = a.done;
      if (a.lead_id !== undefined) patch.contactId = a.lead_id;
      if (a.assignee) patch.assigneeId = (await findUser(db, a.assignee)).id;
      Object.assign(patch, Object.fromEntries(Object.entries(personInput(a)).filter(([, v]) => v !== undefined)));
      return { todo: await updateTask(db, a.task_id, patch, user.id) };
    },
    { write: true },
  );

  tool(
    'book_meeting',
    'Put a booked meeting with a company on the CRM calendar. Give the start time with its timezone offset, and either an end time or a length in minutes (default 30). It can name the person you are meeting (person_id, or person_name / person_role to save them). Location can be an address or a video link.',
    {
      lead_id: leadId,
      starts_at: iso,
      ends_at: iso.optional(),
      duration_min: z.number().int().min(1).max(1440).optional(),
      title: z.string().trim().max(300).optional().describe('Defaults to "Meeting with <company>"'),
      location: z.string().trim().max(2000).optional(),
      ...personArgs,
      owner: z.string().trim().max(200).optional().describe('CRM user who owns the meeting (name or email); defaults to the user Claude acts as'),
    },
    async (db, a) => {
      await assertLead(db, a.lead_id);
      const owner = await findUser(db, a.owner);
      const meeting = await bookMeeting(db, {
        contactId: a.lead_id, startsAt: a.starts_at, endsAt: a.ends_at, durationMin: a.duration_min, title: a.title,
        location: a.location, ownerId: owner.id, ...personInput(a),
      }, user.id);
      return { meeting };
    },
    { write: true },
  );

  tool(
    'list_meetings',
    'Meetings on the CRM calendar, soonest first. By default the ones from today on (Pacific time). Filter by date range (YYYY-MM-DD, inclusive, in the given time zone), company or status.',
    {
      from_date: dateArg.optional(),
      to_date: dateArg.optional(),
      lead_id: leadId.optional(),
      status: z.enum(MEETING_STATUSES).optional(),
      time_zone: tzArg,
    },
    async (db, a) => {
      const tz = await checkTz(db, a.time_zone);
      const { rows } = await db.query(
        `SELECT (coalesce($1::date, (now() AT TIME ZONE $3)::date)::timestamp AT TIME ZONE $3) AS f,
                CASE WHEN $2::date IS NULL THEN NULL ELSE (($2::date + 1)::timestamp AT TIME ZONE $3) END AS t`,
        [a.from_date ?? (a.lead_id ? '1970-01-01' : null), a.to_date ?? null, tz],
      );
      const meetings = await listMeetings(db, { from: rows[0].f, to: rows[0].t, contactId: a.lead_id, status: a.status, limit: 200 });
      return { time_zone: tz, count: meetings.length, meetings };
    },
  );

  tool(
    'get_meeting',
    'One meeting with all the notes attached to it.',
    { meeting_id: z.string().uuid() },
    async (db, { meeting_id }) => ({ meeting: await getMeeting(db, meeting_id) }),
  );

  tool(
    'update_meeting',
    'Reschedule or change a meeting, or mark it held, cancelled or no_show.',
    {
      meeting_id: z.string().uuid(),
      starts_at: iso.optional(),
      ends_at: iso.nullable().optional(),
      duration_min: z.number().int().min(1).max(1440).optional(),
      title: z.string().trim().max(300).optional(),
      location: z.string().trim().max(2000).nullable().optional(),
      status: z.enum(MEETING_STATUSES).optional(),
      ...personArgs,
    },
    async (db, a) => {
      const patch = { startsAt: a.starts_at, endsAt: a.ends_at, durationMin: a.duration_min, title: a.title, location: a.location, status: a.status, ...personInput(a) };
      return { meeting: await updateMeeting(db, a.meeting_id, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), user.id) };
    },
    { write: true },
  );

  tool(
    'add_meeting_notes',
    'Attach notes to a meeting, e.g. a Wispr Flow summary or your own meeting notes. They are saved as a note on the company, linked to the meeting, so they also show on the company timeline. Set source to where they came from, e.g. "Wispr Flow".',
    { meeting_id: z.string().uuid(), body: z.string().trim().min(1).max(100000), source: z.string().trim().max(60).optional() },
    async (db, { meeting_id, body, source }) => {
      const note = await addMeetingNote(db, meeting_id, { body, source }, user.id);
      return { note_id: note.id, meeting_id, created_at: note.created_at };
    },
    { write: true },
  );

  tool(
    'list_calls',
    'Calls logged in the CRM, newest first, with who made them, the company, outcome and notes. Filter by person (CRM user name or email, or "all"), by a day or a date range (YYYY-MM-DD, inclusive, in Pacific time unless time_zone says otherwise), by company or outcome. With no dates it returns the latest calls (limit, default 20). Also returns the cards that person dragged on a cold-call board in the same window, which the dashboard counts as calls too; those are listed separately and never mixed in with logged calls.',
    {
      made_by: z.string().trim().max(200).optional().describe('CRM user name or email, "me", or "all" (default all)'),
      date: dateArg.optional().describe('One day, e.g. 2026-12-05'),
      from_date: dateArg.optional(),
      to_date: dateArg.optional(),
      lead_id: leadId.optional(),
      outcome: z.enum(OUTCOMES).optional(),
      limit: z.number().int().min(1).max(500).optional().describe('Most calls to return (default 20 with no dates, 500 with dates)'),
      include_board_moves: z.boolean().optional().describe('Default true'),
      time_zone: tzArg,
    },
    async (db, a) => {
      const tz = await checkTz(db, a.time_zone);
      if (a.date && (a.from_date || a.to_date)) throw new HttpError(400, 'Give either date or from_date/to_date, not both');
      const from = a.date || a.from_date || null;
      const to = a.date || a.to_date || null;
      if (from && to && from > to) throw new HttpError(400, 'from_date is after to_date');
      const who = a.made_by && a.made_by !== 'all' ? await findUser(db, a.made_by) : null;
      const limit = a.limit || (from || to ? 500 : 20);
      const params = [tz];
      const where = [];
      if (who) where.push(`cl.user_id = $${params.push(who.id)}`);
      if (from) where.push(`cl.called_at >= ($${params.push(from)}::date::timestamp AT TIME ZONE $1)`);
      if (to) where.push(`cl.called_at < (($${params.push(to)}::date + 1)::timestamp AT TIME ZONE $1)`);
      if (a.lead_id) where.push(`cl.contact_id = $${params.push(a.lead_id)}`);
      if (a.outcome) where.push(`cl.outcome = $${params.push(a.outcome)}`);
      const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
      const { rows: calls } = await db.query(
        `SELECT cl.id, to_char(cl.called_at AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI') AS local_time, cl.called_at,
           u.name AS made_by, c.id AS lead_id, c.name AS lead, c.phone, cl.outcome, cl.duration_sec, cl.notes,
           ts.name AS moved_to
         FROM calls cl JOIN contacts c ON c.id = cl.contact_id LEFT JOIN users u ON u.id = cl.user_id
         LEFT JOIN stages ts ON ts.id = cl.to_stage_id
         ${w} ORDER BY cl.called_at DESC, cl.id LIMIT ${limit + 1}`,
        params,
      );
      const { rows: tot } = !(from || to) ? { rows: [{}] } : await db.query(
        `SELECT coalesce(sum(k), 0)::int AS n, json_object_agg(outcome, k) AS by_outcome FROM (
           SELECT cl.outcome, count(*)::int AS k FROM calls cl ${w} GROUP BY cl.outcome) x`,
        params,
      );
      const out = {
        time_zone: tz,
        made_by: who ? who.name : 'everyone',
        window: from || to ? { from_date: from, to_date: to } : `latest ${limit}`,
        total_logged_calls_in_window: from || to ? tot[0].n : undefined,
        by_outcome: from || to ? tot[0].by_outcome || {} : undefined,
        returned: Math.min(calls.length, limit),
        more_not_shown: calls.length > limit,
        calls: calls.slice(0, limit),
      };
      if (a.include_board_moves !== false) {
        const mp = [tz];
        const mw = [`a.type = 'stage.changed'`, 'a.user_id IS NOT NULL', 'a.contact_id IS NOT NULL'];
        if (who) mw.push(`a.user_id = $${mp.push(who.id)}`);
        if (from) mw.push(`a.created_at >= ($${mp.push(from)}::date::timestamp AT TIME ZONE $1)`);
        if (to) mw.push(`a.created_at < (($${mp.push(to)}::date + 1)::timestamp AT TIME ZONE $1)`);
        if (a.lead_id) mw.push(`a.contact_id = $${mp.push(a.lead_id)}`);
        const { rows: moves } = await db.query(
          `SELECT to_char(a.created_at AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI') AS local_time, u.name AS moved_by,
             c.id AS lead_id, c.name AS lead, a.data->>'pipeline' AS pipeline, a.data->>'from' AS from_column, a.data->>'to' AS to_column
           FROM activity a JOIN contacts c ON c.id = a.contact_id LEFT JOIN users u ON u.id = a.user_id
           WHERE ${mw.join(' AND ')}
             AND NOT EXISTS (SELECT 1 FROM pipelines p WHERE p.name = a.data->>'pipeline' AND p.kind = 'funnel')
             -- a move made while logging a call is part of that call, not a separate touch
             AND NOT EXISTS (SELECT 1 FROM activity x WHERE x.type = 'call.logged' AND x.contact_id = a.contact_id
                             AND x.user_id = a.user_id AND x.created_at = a.created_at)
           ORDER BY a.created_at DESC LIMIT ${from || to ? 500 : limit}`,
          mp,
        );
        out.board_moves_without_a_logged_call = moves;
      }
      return out;
    },
  );

  return server;
}

export const mcpRouter = Router();

async function handle(req, res) {
  if (!process.env.MCP_TOKEN) return res.status(404).json({ error: 'MCP is not enabled' });
  if (!tokenOk(req)) return res.status(401).json({ error: 'Unauthorized' });
  if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ error: 'Method not allowed' });
  const user = await actingUser();
  if (!user) return res.status(503).json({ error: 'No CRM user to act as. Set MCP_USER_EMAIL to an existing user.' });
  const server = buildServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

mcpRouter.all('/', handle);
mcpRouter.all('/:token', handle);
