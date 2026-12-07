// People (saved roles at a company), the quick search behind the home search bar and @-tags,
// and the compact note timeline shown when hovering a to-do.
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { HttpError, logActivity, notFound, parse } from '../util.js';

export const router = Router();

const optStr = z.string().trim().max(500).nullable().optional().transform((v) => (v === '' ? null : v ?? null));

export const personSchema = z.object({
  name: optStr,
  role: optStr,
  phone: optStr,
  email: optStr,
});

export const PERSON_SELECT = `SELECT p.id, p.contact_id, p.name, p.role, p.phone, p.email, p.created_at, c.name AS contact_name
  FROM people p JOIN contacts c ON c.id = p.contact_id`;

// Turn "Carlos (estimator)", "Carlos, estimator", "Carlos - estimator" or just "estimator" into a name and role.
const ROLE_WORDS = /\b(owner|founder|co-?founder|estimator|chief estimator|pm|project manager|manager|admin|administrator|office|receptionist|ceo|coo|cfo|cto|president|vp|vice president|gm|general manager|superintendent|super|foreman|sales|account manager|bookkeeper|accountant|partner|principal|director|operations|ops|coordinator|assistant|engineer|precon|preconstruction|purchasing|buyer|controller|lead|head)\b/i;

export function parsePersonText(text) {
  const t = String(text || '').trim().replace(/\s+/g, ' ');
  if (!t) return { name: null, role: null };
  const paren = t.match(/^(.+?)\s*\((.+)\)\s*$/);
  if (paren) return { name: paren[1].trim(), role: paren[2].trim() };
  const split = t.match(/^(.+?)\s*(?:,| - | – |\/)\s*(.+)$/);
  if (split) return { name: split[1].trim(), role: split[2].trim() };
  if (ROLE_WORDS.test(t)) return { name: null, role: t };
  return { name: t, role: null };
}

// Find a person at a company by name (or by role when there is no name), or create them.
export async function findOrCreatePerson(db, contactId, input, userId) {
  const body = parse(personSchema, input);
  if (!body.name && !body.role) throw new HttpError(400, 'A person needs a name or a role');
  const { rows: c } = await db.query('SELECT id FROM contacts WHERE id = $1', [contactId]);
  if (!c[0]) throw notFound('Company');
  const { rows: existing } = body.name
    ? await db.query('SELECT * FROM people WHERE contact_id = $1 AND lower(name) = lower($2) LIMIT 1', [contactId, body.name])
    : await db.query(`SELECT * FROM people WHERE contact_id = $1 AND coalesce(name, '') = '' AND lower(role) = lower($2) LIMIT 1`, [contactId, body.role]);
  if (existing[0]) {
    const p = existing[0];
    const fill = ['role', 'phone', 'email'].filter((k) => body[k] && !p[k]);
    if (fill.length) {
      const { rows } = await db.query(
        `UPDATE people SET ${fill.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [p.id, ...fill.map((k) => body[k])],
      );
      return { person: rows[0], created: false };
    }
    return { person: p, created: false };
  }
  const { rows } = await db.query(
    'INSERT INTO people (contact_id, name, role, phone, email, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [contactId, body.name, body.role, body.phone, body.email, userId],
  );
  await logActivity(db, { contactId, userId, type: 'person.added', data: { name: body.name, role: body.role } });
  return { person: rows[0], created: true };
}

// Resolve the person for a to-do or meeting: an existing id (must belong to the company), or a new
// name/role to find or create at the company. Returns the person id or null.
export async function resolvePerson(db, contactId, { personId, newPerson }, userId) {
  if (personId) {
    const { rows } = await db.query('SELECT id, contact_id FROM people WHERE id = $1', [personId]);
    if (!rows[0]) throw notFound('Person');
    if (contactId && rows[0].contact_id !== contactId) throw new HttpError(400, 'That person works at a different company');
    return { personId: rows[0].id, contactId: rows[0].contact_id };
  }
  if (newPerson && (newPerson.name || newPerson.role)) {
    if (!contactId) throw new HttpError(400, 'Tag a company before adding a person');
    const { person } = await findOrCreatePerson(db, contactId, newPerson, userId);
    return { personId: person.id, contactId };
  }
  return { personId: null, contactId: contactId ?? null };
}

// Companies and people matching a query. With contactId, people are limited to that company and an
// empty query lists them all. The lead's own "contact person" field counts as a person too.
export async function search(db, q, { contactId = null, limit = 8 } = {}) {
  const text = String(q || '').trim();
  const like = `%${text.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
  const digits = text.replace(/\D/g, '');
  const companies = [];
  if (text && !contactId) {
    const params = [like, text.toLowerCase()];
    let phone = '';
    if (digits.length >= 4) {
      params.push(`%${digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits}%`);
      phone = ` OR regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g') LIKE $3`;
    }
    const { rows } = await db.query(
      `SELECT c.id, c.name, c.city, c.state, c.phone, c.website, c.contact_person, c.contact_title,
         (SELECT s.name FROM pipeline_entries e JOIN pipelines pl ON pl.id = e.pipeline_id JOIN stages s ON s.id = e.stage_id
          WHERE e.contact_id = c.id ORDER BY (pl.kind = 'funnel'), pl.position, pl.created_at LIMIT 1) AS stage
       FROM contacts c
       WHERE c.name ILIKE $1 OR c.website ILIKE $1 OR c.city ILIKE $1${phone}
       ORDER BY (lower(c.name) = $2) DESC, (lower(c.name) LIKE $2 || '%') DESC, lower(c.name)
       LIMIT ${limit}`,
      params,
    );
    companies.push(...rows);
  }
  const people = [];
  if (text || contactId) {
    const params = [];
    const where = [];
    if (contactId) where.push(`p.contact_id = $${params.push(contactId)}`);
    if (text) {
      const i = params.push(like);
      where.push(contactId ? `(p.name ILIKE $${i} OR p.role ILIKE $${i})` : `(p.name ILIKE $${i} OR p.role ILIKE $${i} OR c.name ILIKE $${i})`);
    }
    const { rows } = await db.query(
      `SELECT p.id, p.contact_id, c.name AS contact_name, p.name, p.role, p.phone, p.email FROM people p JOIN contacts c ON c.id = p.contact_id
       WHERE ${where.join(' AND ')} ORDER BY lower(coalesce(p.name, p.role)) LIMIT ${contactId ? 50 : limit}`,
      params,
    );
    people.push(...rows);
    // The lead's own contact person, when it isn't saved as a person yet (picking it saves it).
    const cp = [];
    const cw = ['c.contact_person IS NOT NULL', "c.contact_person <> ''",
      'NOT EXISTS (SELECT 1 FROM people x WHERE x.contact_id = c.id AND lower(x.name) = lower(c.contact_person))'];
    if (contactId) cw.push(`c.id = $${cp.push(contactId)}`);
    if (text) {
      const i = cp.push(like);
      cw.push(contactId ? `(c.contact_person ILIKE $${i} OR c.contact_title ILIKE $${i})` : `(c.contact_person ILIKE $${i} OR c.contact_title ILIKE $${i})`);
    }
    const { rows: primary } = await db.query(
      `SELECT NULL::uuid AS id, c.id AS contact_id, c.name AS contact_name, c.contact_person AS name, c.contact_title AS role, c.phone, c.email
       FROM contacts c WHERE ${cw.join(' AND ')} ORDER BY lower(c.contact_person) LIMIT ${limit}`,
      cp,
    );
    people.push(...primary);
  }
  return { companies, people };
}

router.get('/search', async (req, res) => {
  const contactId = typeof req.query.contactId === 'string' && req.query.contactId ? req.query.contactId : null;
  res.json(await search({ query }, req.query.q, { contactId, limit: Math.min(parseInt(req.query.limit, 10) || 8, 25) }));
});

router.get('/contacts/:id/people', async (req, res) => {
  const { rows } = await query(`${PERSON_SELECT} WHERE p.contact_id = $1 ORDER BY p.created_at`, [req.params.id]);
  res.json({ people: rows });
});

router.post('/contacts/:id/people', async (req, res) => {
  const { person, created } = await findOrCreatePerson({ query }, req.params.id, req.body, req.user.id);
  res.status(created ? 201 : 200).json({ person, created });
});

router.patch('/people/:id', async (req, res) => {
  const body = parse(personSchema.partial(), req.body);
  const keys = Object.keys(body).filter((k) => body[k] !== undefined);
  if (!keys.length) throw new HttpError(400, 'Nothing to update');
  const { rows: cur } = await query('SELECT * FROM people WHERE id = $1', [req.params.id]);
  if (!cur[0]) throw notFound('Person');
  const next = { ...cur[0], ...body };
  if (!next.name && !next.role) throw new HttpError(400, 'A person needs a name or a role');
  const { rows } = await query(
    `UPDATE people SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
    [req.params.id, ...keys.map((k) => body[k])],
  );
  res.json({ person: rows[0] });
});

router.delete('/people/:id', async (req, res) => {
  const { rowCount } = await query('DELETE FROM people WHERE id = $1', [req.params.id]);
  if (!rowCount) throw notFound('Person');
  res.json({ ok: true });
});

// Compact, newest-first history of a company for the hover card: notes, call notes and meetings.
export async function companyDigest(db, contactId, limit = 12) {
  const { rows: c } = await db.query(
    `SELECT c.id, c.name, c.phone, c.city, c.state, c.call_count, c.last_outcome, c.last_called_at,
       (SELECT s.name FROM pipeline_entries e JOIN pipelines pl ON pl.id = e.pipeline_id JOIN stages s ON s.id = e.stage_id
        WHERE e.contact_id = c.id ORDER BY (pl.kind = 'funnel'), pl.position, pl.created_at LIMIT 1) AS stage
     FROM contacts c WHERE c.id = $1`,
    [contactId],
  );
  if (!c[0]) throw notFound('Company');
  const { rows: items } = await db.query(
    `SELECT * FROM (
       SELECT 'note' AS kind, n.id, n.created_at AS at, n.body, NULL AS outcome, n.source, m.title AS meeting_title, u.name AS by
       FROM notes n LEFT JOIN users u ON u.id = n.user_id LEFT JOIN meetings m ON m.id = n.meeting_id WHERE n.contact_id = $1
       UNION ALL
       SELECT 'call', cl.id, cl.called_at, cl.notes, cl.outcome, NULL, NULL, u.name
       FROM calls cl LEFT JOIN users u ON u.id = cl.user_id WHERE cl.contact_id = $1
       UNION ALL
       SELECT 'meeting', m.id, m.starts_at, m.title, m.status, NULL, NULL, u.name
       FROM meetings m LEFT JOIN users u ON u.id = m.owner_id WHERE m.contact_id = $1
     ) t ORDER BY at DESC LIMIT $2`,
    [contactId, limit],
  );
  return { company: c[0], items };
}

router.get('/contacts/:id/digest', async (req, res) => {
  res.json(await companyDigest({ query }, req.params.id, Math.min(parseInt(req.query.limit, 10) || 12, 50)));
});
