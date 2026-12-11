import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env as publicEnv } from '$env/dynamic/public';
import Locket from '../../../models/locket.schema';
import { dbConnect } from '$lib/db';
import { encryptMessage } from '$lib/server/crypto';
import { generateToken } from '$lib/server/token';

const MAX_MESSAGE_LENGTH = 5000;
const MAX_LOCK_YEARS = 100;

/**
 * Seal a new locket.
 *
 * Body: { message: string, unlockAt: string }
 * Returns: { token, unlockAt }  — the plaintext is never echoed back.
 *
 * The creator picks the exact date and time the locket should open. We keep the
 * server-enforced guarantee: nothing decrypts before `now >= unlockAt`.
 *
 * Reminders are opt-in and wired up afterwards: the creator taps "Connect
 * Telegram", which deep-links to the bot with this token, and the webhook
 * stamps their chat id onto the locket.
 */
export const POST: RequestHandler = async ({ request, url }) => {
  let body: { message?: unknown; unlockAt?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const rawUnlockAt = typeof body.unlockAt === 'string' ? body.unlockAt : '';

  if (!message) {
    return json({ error: 'Message cannot be empty' }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return json({ error: `Message exceeds ${MAX_MESSAGE_LENGTH} characters` }, { status: 400 });
  }

  const createdAt = new Date();
  const unlockAt = new Date(rawUnlockAt);

  if (!rawUnlockAt || Number.isNaN(unlockAt.getTime())) {
    return json({ error: 'Choose a valid unlock date and time' }, { status: 400 });
  }
  if (unlockAt.getTime() <= createdAt.getTime()) {
    return json({ error: 'The unlock date must be in the future' }, { status: 400 });
  }
  if (unlockAt.getFullYear() > createdAt.getFullYear() + MAX_LOCK_YEARS) {
    return json({ error: `Choose an unlock date within ${MAX_LOCK_YEARS} years` }, { status: 400 });
  }

  await dbConnect();

  // Remember the public origin this locket was sealed from, so the reminder
  // scheduler can build an absolute link even without PUBLIC_BASE_URL/ORIGIN.
  const baseUrl = (publicEnv.PUBLIC_BASE_URL || url.origin).replace(/\/$/, '');

  // Mint a unique token, retrying on the (astronomically rare) collision.
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = generateToken();
    const { ciphertext, iv, authTag } = encryptMessage(message, token);

    try {
      await Locket.create({
        token,
        ciphertext,
        iv,
        authTag,
        createdAt,
        unlockAt,
        baseUrl
      });
      return json({ token, unlockAt: unlockAt.toISOString() }, { status: 201 });
    } catch (err: unknown) {
      // Duplicate key on `token` — try again with a fresh one.
      if (err && typeof err === 'object' && 'code' in err && (err as { code: number }).code === 11000) {
        continue;
      }
      console.error('[lockets] create failed:', err);
      return json({ error: 'Failed to seal locket' }, { status: 500 });
    }
  }

  return json({ error: 'Could not generate a unique token, please retry' }, { status: 500 });
};
