import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { notFound, parse } from '../util.js';

// Call-queue claims: the lead on someone's dialer card is leased to them, so teammates working the
// same list are dealt different cards. The client renews the lease while the card is open and
// releases it when they move on; a lease left behind by a closed tab simply expires.
export const router = Router();

export const CLAIM_MINUTES = 20;

const claimSchema = z.object({
  contactId: z.string().uuid(),
  // When the caller's session started: a lead someone else called since then is skipped, even once
  // their claim is gone.
  since: z.string().datetime({ offset: true }).optional(),
});

const conflict = (res, reason, error, user) =>
  res.status(409).json({ error, reason, claimedBy: user ? { id: user.id, name: user.name } : null });

router.post('/claim', async (req, res) => {
  const { contactId, since } = parse(claimSchema, req.body);
  const userId = req.user.id;
  await query('DELETE FROM call_claims WHERE expires_at < now()');

  if (since) {
    const { rows } = await query(
      `SELECT u.id, u.name FROM calls cl LEFT JOIN users u ON u.id = cl.user_id
       WHERE cl.contact_id = $1 AND cl.called_at > $2 AND cl.user_id IS DISTINCT FROM $3
       ORDER BY cl.called_at DESC LIMIT 1`,
      [contactId, since, userId],
    );
    if (rows.length) {
      return conflict(res, 'called', `${rows[0].name || 'A teammate'} already called this lead`, rows[0].id && rows[0]);
    }
  }

  // Take the lead if it's free, already ours (renewal), or the holder's lease ran out. One statement,
  // so two people asking at the same moment can't both get it. A second try covers a holder who let
  // go between the insert and the lookup.
  for (let attempt = 0; attempt < 2; attempt++) {
    let rows;
    try {
      ({ rows } = await query(
        `INSERT INTO call_claims (contact_id, user_id, expires_at)
         VALUES ($1, $2, now() + make_interval(mins => $3))
         ON CONFLICT (contact_id) DO UPDATE
           SET user_id = EXCLUDED.user_id,
               claimed_at = CASE WHEN call_claims.user_id = EXCLUDED.user_id THEN call_claims.claimed_at ELSE now() END,
               expires_at = EXCLUDED.expires_at
           WHERE call_claims.user_id = EXCLUDED.user_id OR call_claims.expires_at < now()
         RETURNING contact_id, claimed_at, expires_at`,
        [contactId, userId, CLAIM_MINUTES],
      ));
    } catch (err) {
      if (err.code === '23503') throw notFound('Contact');
      throw err;
    }
    if (rows.length) {
      const [claim] = rows;
      return res.json({ claim: { contactId: claim.contact_id, claimedAt: claim.claimed_at, expiresAt: claim.expires_at } });
    }
    const holder = await query(
      `SELECT u.id, u.name FROM call_claims cc JOIN users u ON u.id = cc.user_id WHERE cc.contact_id = $1`,
      [contactId],
    );
    if (holder.rows.length) return conflict(res, 'claimed', `${holder.rows[0].name} is calling this lead`, holder.rows[0]);
  }
  return conflict(res, 'claimed', 'Someone else is calling this lead', null);
});

const releaseSchema = z.object({ contactId: z.string().uuid().optional() });

// Let go of one lead, or of everything the caller holds when no contactId is given.
router.post('/release', async (req, res) => {
  const { contactId } = parse(releaseSchema, req.body);
  const { rowCount } = contactId
    ? await query('DELETE FROM call_claims WHERE user_id = $1 AND contact_id = $2', [req.user.id, contactId])
    : await query('DELETE FROM call_claims WHERE user_id = $1', [req.user.id]);
  res.json({ released: rowCount });
});
