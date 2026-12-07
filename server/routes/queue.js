import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { HttpError, notFound, parse } from '../util.js';
import { ENTRIES_JSON, QUEUE_ORDER, buildFilters } from './contacts.js';

// Call lists that never overlap. Starting a list deals the caller a batch of leads and claims them
// (lead_claims), so a teammate who starts a list at the same moment is dealt different leads. The
// list tops itself up a batch at a time as the caller works through it, keeps its claims alive with a
// heartbeat while it's open, and hands everything back when it ends. A list left open in a closed tab
// lapses after CLAIM_TTL_MINUTES and its leads go back into everyone's queue.

export const router = Router();

export const CLAIM_TTL_MINUTES = 15;
export const DEFAULT_BATCH = 20;
const TTL = `now() + make_interval(mins => ${CLAIM_TTL_MINUTES})`;

const filterSchema = z.object({
  pipelineId: z.string().optional(),
  stageId: z.string().optional(),
  owner: z.string().optional(),
  followUp: z.enum(['due', 'upcoming']).optional(),
  state: z.string().optional(),
  trade: z.string().optional(),
  tag: z.string().optional(),
  outcome: z.string().optional(),
  called: z.enum(['never', 'yes']).optional(),
  q: z.string().optional(),
}).strip();

const batchSchema = z.object({
  filters: filterSchema.default({}),
  size: z.number().int().min(1).max(100).default(DEFAULT_BATCH),
});

// Claim up to `size` more leads for a list. Claims are taken one at a time across the whole workspace
// (an advisory lock), so two people starting lists at once each get a full batch with nothing in
// common; the primary key on lead_claims is a second guard that no lead can be held twice.
export async function claimBatch(db, { userId, sessionId, filters, size }) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('rrcrm:lead_claims'))`);
  await db.query('DELETE FROM lead_claims WHERE expires_at <= now()');
  const { where, params, p } = buildFilters(filters);
  const free = 'NOT EXISTS (SELECT 1 FROM lead_claims lc WHERE lc.contact_id = c.id)';
  const cond = where ? `${where} AND ${free}` : `WHERE ${free}`;
  const sid = p(sessionId);
  const uid = p(userId);
  const { rows } = await db.query(
    `WITH start AS (SELECT coalesce(max(position), 0) AS n FROM lead_claims WHERE session_id = ${sid}),
     picked AS (
       SELECT c.id, row_number() OVER (ORDER BY ${QUEUE_ORDER}) AS rn FROM contacts c ${cond}
       ORDER BY ${QUEUE_ORDER} LIMIT ${p(size)}
     )
     INSERT INTO lead_claims (contact_id, user_id, session_id, position, expires_at)
     SELECT picked.id, ${uid}, ${sid}, start.n + picked.rn, ${TTL} FROM picked, start
     ON CONFLICT (contact_id) DO NOTHING
     RETURNING contact_id`,
    params,
  );
  // Renew the rest of this list while we're here.
  await db.query(`UPDATE lead_claims SET expires_at = ${TTL} WHERE session_id = $1`, [sessionId]);
  const ids = rows.map((r) => r.contact_id);
  const { rows: contacts } = await db.query(
    `SELECT c.*, ${ENTRIES_JSON}, lc.position AS queue_position FROM contacts c
     JOIN lead_claims lc ON lc.contact_id = c.id WHERE c.id = ANY($1::uuid[]) ORDER BY lc.position`,
    [ids],
  );
  // How many more leads this list could still be dealt.
  const left = await db.query(`SELECT count(*)::int AS n FROM contacts c ${cond}`, params.slice(0, params.length - 3));
  return { contacts, remaining: left.rows[0].n };
}

async function ownSession(db, sessionId, userId) {
  const { rows } = await db.query('SELECT user_id FROM lead_claims WHERE session_id = $1 AND expires_at > now() LIMIT 1', [sessionId]);
  if (!rows[0]) throw new HttpError(410, 'This call list has ended or lapsed. Start a new one.');
  if (rows[0].user_id !== userId) throw notFound('Call list');
}

// Start a list: hand back anything this person still holds from an earlier list, then deal a batch.
router.post('/call-queue', async (req, res) => {
  const body = parse(batchSchema, req.body);
  const sessionId = crypto.randomUUID();
  const result = await tx(async (db) => {
    await db.query('DELETE FROM lead_claims WHERE user_id = $1', [req.user.id]);
    return claimBatch(db, { userId: req.user.id, sessionId, filters: body.filters, size: body.size });
  });
  res.status(201).json({ sessionId, ...result });
});

// Deal the next batch onto an open list.
router.post('/call-queue/:sessionId/more', async (req, res) => {
  const sessionId = parse(z.string().uuid(), req.params.sessionId);
  const body = parse(batchSchema, req.body);
  const result = await tx(async (db) => {
    await ownSession(db, sessionId, req.user.id);
    return claimBatch(db, { userId: req.user.id, sessionId, filters: body.filters, size: body.size });
  });
  res.json({ sessionId, ...result });
});

// Keep an open list's leads reserved. Quiet: teammates' screens don't need to refresh for this.
router.post('/call-queue/:sessionId/heartbeat', async (req, res) => {
  res.locals.quiet = true;
  const sessionId = parse(z.string().uuid(), req.params.sessionId);
  const { rowCount } = await query(
    `UPDATE lead_claims SET expires_at = ${TTL} WHERE session_id = $1 AND user_id = $2 AND expires_at > now()`,
    [sessionId, req.user.id],
  );
  if (!rowCount) throw new HttpError(410, 'This call list has ended or lapsed. Start a new one.');
  res.json({ held: rowCount });
});

// End a list and put its leads back into everyone's queue.
router.delete('/call-queue/:sessionId', async (req, res) => {
  const sessionId = parse(z.string().uuid(), req.params.sessionId);
  const { rowCount } = await query('DELETE FROM lead_claims WHERE session_id = $1 AND user_id = $2', [sessionId, req.user.id]);
  res.json({ released: rowCount });
});
