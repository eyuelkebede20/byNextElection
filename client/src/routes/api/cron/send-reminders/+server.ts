import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env as privateEnv } from '$env/dynamic/private';
import { sendDueReminders } from '$lib/server/reminders';

/**
 * Reminder job endpoint.
 *
 * The app also runs this check in-process every minute (see
 * `src/lib/server/reminders.ts`), so this endpoint is now a fallback / manual
 * trigger. It is still useful as a cron hit that keeps the Node app awake and
 * catches anything missed while the process was down.
 *
 *   GET /api/cron/send-reminders?key=$CRON_SECRET
 *   (the x-cron-secret and Authorization: Bearer headers are also accepted.)
 *
 * Finds lockets that have unlocked, opted into Telegram reminders, and haven't
 * been reminded yet; messages each creator their link via the bot and stamps
 * reminderSentAt so it never double-sends.
 */
export const GET: RequestHandler = async ({ url, request }) => {
  if (!privateEnv.CRON_SECRET) {
    return json({ error: 'CRON_SECRET is not configured' }, { status: 500 });
  }

  const provided =
    url.searchParams.get('key') ??
    request.headers.get('x-cron-secret') ??
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    '';

  if (provided !== privateEnv.CRON_SECRET) {
    return json({ error: 'Unauthorized' }, { status: 401 });
  }

  const result = await sendDueReminders(url.origin);
  return json(result);
};
