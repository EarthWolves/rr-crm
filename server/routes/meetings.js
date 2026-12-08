// Booked meetings with a company, shown on a calendar, with meeting notes (typed, or pasted from
// Wispr Flow or another note taker) attached. Meeting notes are ordinary notes on the company, so they
// also show on its timeline and in the hover card.
import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { HttpError, logActivity, notFound, parse } from '../util.js';
import { addNote } from './activity.js';
import { resolvePerson } from './people.js';

export const router = Router();

const dt = z.string().datetime({ offset: true });
export const MEETING_STATUSES = ['scheduled', 'held', 'cancelled', 'no_show'];
const newPerson = z.object({ name: z.string().trim().max(200).nullable().optional(), role: z.string().trim().max(200).nullable().optional() });

export const meetingSchema = z.object({
  contactId: z.string().uuid(),
  personId: z.string().uuid().nullable().optional(),
  newPerson: newPerson.nullable().optional(),
  title: z.string().trim().max(300).optional(),
  startsAt: dt,
  endsAt: dt.nullable().optional(),
  durationMin: z.number().int().min(1).max(24 * 60).optional(),
  location: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(MEETING_STATUSES).optional(),
  ownerId: z.string().uuid().nullable().optional(),
  callId: z.string().uuid().nullable().optional(),
});

export const MEETING_SELECT = `SELECT m.*, c.name AS contact_name, c.phone AS contact_phone,
  p.name AS person_name, p.role AS person_role, u.name AS owner_name, u.color AS owner_color,
  (SELECT count(*)::int FROM notes n WHERE n.meeting_id = m.id) AS note_count
  FROM meetings m JOIN contacts c ON c.id = m.contact_id
  LEFT JOIN people p ON p.id = m.person_id LEFT JOIN users u ON u.id = m.owner_id`;

const endOf = (startsAt, endsAt, durationMin) =>
  endsAt !== undefined ? endsAt : new Date(new Date(startsAt).getTime() + (durationMin || 30) * 60000).toISOString();

export async function getMeeting(db, id) {
  const { rows } = await db.query(`${MEETING_SELECT} WHERE m.id = $1`, [id]);
  if (!rows[0]) throw notFound('Meeting');
  const { rows: notes } = await db.query(
    `SELECT n.*, u.name AS user_name, u.color AS user_color FROM notes n LEFT JOIN users u ON u.id = n.user_id
     WHERE n.meeting_id = $1 ORDER BY n.created_at`,
    [id],
  );
  return { ...rows[0], notes };
}

export async function bookMeeting(db, input, userId) {
  const body = parse(meetingSchema, input);
  const { rows: c } = await db.query('SELECT id, name FROM contacts WHERE id = $1', [body.contactId]);
  if (!c[0]) throw notFound('Company');
  const { personId } = await resolvePerson(db, c[0].id, body, userId);
  const endsAt = endOf(body.startsAt, body.endsAt, body.durationMin);
  if (endsAt && new Date(endsAt) < new Date(body.startsAt)) throw new HttpError(400, 'The meeting ends before it starts');
  const { rows } = await db.query(
    `INSERT INTO meetings (contact_id, person_id, title, starts_at, ends_at, location, status, owner_id, created_by, call_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [c[0].id, personId, body.title || `Meeting with ${c[0].name}`, body.startsAt, endsAt, body.location || null,
      body.status || 'scheduled', body.ownerId === undefined ? userId : body.ownerId, userId, body.callId ?? null],
  );
  await logActivity(db, { contactId: c[0].id, userId, type: 'meeting.booked', data: { meetingId: rows[0].id, startsAt: body.startsAt, ...(body.callId ? { callId: body.callId } : {}) } });
  return getMeeting(db, rows[0].id);
}

export async function updateMeeting(db, id, input, userId) {
  const body = parse(meetingSchema.omit({ contactId: true }).partial(), input);
  const { rows: cur } = await db.query('SELECT * FROM meetings WHERE id = $1', [id]);
  if (!cur[0]) throw notFound('Meeting');
  const sets = [];
  const params = [id];
  const set = (col, v) => sets.push(`${col} = $${params.push(v)}`);
  if (body.personId !== undefined || body.newPerson) {
    set('person_id', (await resolvePerson(db, cur[0].contact_id, body, userId)).personId);
  }
  if (body.title !== undefined) set('title', body.title || cur[0].title);
  if (body.startsAt !== undefined) {
    set('starts_at', body.startsAt);
    // Moving a meeting keeps its length unless a new end is given.
    if (body.endsAt === undefined && body.durationMin === undefined && cur[0].ends_at) {
      set('ends_at', new Date(new Date(body.startsAt).getTime() + (new Date(cur[0].ends_at) - new Date(cur[0].starts_at))).toISOString());
    }
  }
  if (body.endsAt !== undefined) set('ends_at', body.endsAt);
  else if (body.durationMin !== undefined) set('ends_at', endOf(body.startsAt || cur[0].starts_at.toISOString(), undefined, body.durationMin));
  if (body.location !== undefined) set('location', body.location || null);
  if (body.status !== undefined) set('status', body.status);
  if (body.ownerId !== undefined) set('owner_id', body.ownerId);
  if (!sets.length) throw new HttpError(400, 'Nothing to update');
  await db.query(`UPDATE meetings SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
  const m = await getMeeting(db, id);
  if (m.ends_at && new Date(m.ends_at) < new Date(m.starts_at)) throw new HttpError(400, 'The meeting ends before it starts');
  if (body.startsAt !== undefined || body.status !== undefined) {
    await logActivity(db, { contactId: m.contact_id, userId, type: 'meeting.updated', data: { meetingId: id, startsAt: m.starts_at, status: m.status } });
  }
  return m;
}

export async function addMeetingNote(db, meetingId, { body, source }, userId) {
  const { rows } = await db.query('SELECT id, contact_id FROM meetings WHERE id = $1', [meetingId]);
  if (!rows[0]) throw notFound('Meeting');
  return addNote(db, rows[0].contact_id, { body, meetingId, source: source || null }, userId);
}

// Meetings overlapping a time window, soonest first.
export async function listMeetings(db, { from, to, contactId, ownerId, status, limit = 500 } = {}) {
  const params = [];
  const where = [];
  if (from) where.push(`coalesce(m.ends_at, m.starts_at) >= $${params.push(from)}`);
  if (to) where.push(`m.starts_at < $${params.push(to)}`);
  if (contactId) where.push(`m.contact_id = $${params.push(contactId)}`);
  if (ownerId) where.push(`m.owner_id = $${params.push(ownerId)}`);
  if (status) where.push(`m.status = $${params.push(status)}`);
  const { rows } = await db.query(
    `${MEETING_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.starts_at LIMIT ${Math.min(limit, 1000)}`,
    params,
  );
  return rows;
}

const isoOrNull = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

router.get('/meetings', async (req, res) => {
  const owner = req.query.owner;
  const meetings = await listMeetings({ query }, {
    from: isoOrNull(req.query.from),
    to: isoOrNull(req.query.to),
    contactId: typeof req.query.contactId === 'string' && req.query.contactId ? req.query.contactId : null,
    ownerId: owner === 'me' ? req.user.id : typeof owner === 'string' && owner && owner !== 'all' ? owner : null,
    status: MEETING_STATUSES.includes(req.query.status) ? req.query.status : null,
    limit: parseInt(req.query.limit, 10) || 500,
  });
  res.json({ meetings });
});

router.post('/meetings', async (req, res) => {
  const meeting = await tx((db) => bookMeeting(db, req.body, req.user.id));
  res.status(201).json({ meeting });
});

router.get('/meetings/:id', async (req, res) => {
  res.json({ meeting: await getMeeting({ query }, req.params.id) });
});

router.patch('/meetings/:id', async (req, res) => {
  const meeting = await tx((db) => updateMeeting(db, req.params.id, req.body, req.user.id));
  res.json({ meeting });
});

router.delete('/meetings/:id', async (req, res) => {
  // Notes stay on the company; they just lose their link to the meeting.
  const { rowCount } = await query('DELETE FROM meetings WHERE id = $1', [req.params.id]);
  if (!rowCount) throw notFound('Meeting');
  res.json({ ok: true });
});

router.post('/meetings/:id/notes', async (req, res) => {
  const body = parse(z.object({ body: z.string().trim().min(1).max(100000), source: z.string().trim().max(60).nullable().optional() }), req.body);
  const note = await addMeetingNote({ query }, req.params.id, body, req.user.id);
  res.status(201).json({ note });
});
