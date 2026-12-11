import { env as privateEnv } from '$env/dynamic/private';
import { env as publicEnv } from '$env/dynamic/public';
import Locket from '../../models/locket.schema';
import { dbConnect } from '$lib/db';
import { sendTelegramMessage } from '$lib/server/telegram';

/**
 * Reminder delivery.
 *
 * The bot's "Connected" reply proves Telegram can reach the user, but the actual
 * reminder used to depend entirely on the external cron hitting
 * `/api/cron/send-reminders`. If that cron wasn't configured (or only ran once a
 * day), the bot stayed silent. We now run the same check in-process every
 * minute, and the cron endpoint reuses this exact function as a fallback.
 *
 * Reminders are claimed atomically with `reminderSendingAt` so the in-app
 * scheduler and the cron can't double-message a locket.
 */

const REMINDER_INTERVAL_MS = 60_000;
const CLAIM_TIMEOUT_MS = 15 * 60_000;

export interface ReminderResult {
  due: number;
  sent: number;
  failed: number;
}

const globalForReminders = globalThis as unknown as {
  _reminderTimer?: ReturnType<typeof setInterval>;
};

/** Absolute base URL used in links inside Telegram messages. */
function resolveBaseUrl(fallback?: string): string {
  return (publicEnv.PUBLIC_BASE_URL || fallback || privateEnv.ORIGIN || '').replace(/\/$/, '');
}

/**
 * Send a reminder to every unlocked locket that opted into Telegram and hasn't
 * been reminded yet. Safe to call concurrently — each locket is claimed first.
 */
export async function sendDueReminders(fallbackBaseUrl?: string): Promise<ReminderResult> {
  await dbConnect();

  const baseUrl = resolveBaseUrl(fallbackBaseUrl);
  if (!baseUrl) {
    console.error(
      '[reminders] PUBLIC_BASE_URL / ORIGIN is not configured — cannot build locket links.'
    );
    return { due: 0, sent: 0, failed: 0 };
  }

  const now = new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_TIMEOUT_MS);

  const candidates = await Locket.find({
    unlockAt: { $lte: now },
    reminderSentAt: null,
    telegramChatId: { $ne: null },
    $or: [{ reminderSendingAt: null }, { reminderSendingAt: { $lt: staleBefore } }]
  });

  let sent = 0;
  let failed = 0;

  for (const candidate of candidates) {
    // Claim this locket atomically. The condition re-checks the state so only
    // one worker wins even if the scheduler and cron run at the same moment.
    const locket = await Locket.findOneAndUpdate(
      {
        _id: candidate._id,
        reminderSentAt: null,
        $or: [{ reminderSendingAt: null }, { reminderSendingAt: { $lt: staleBefore } }]
      },
      { $set: { reminderSendingAt: now } },
      { new: true }
    );

    if (!locket) continue;

    const chatId = locket.telegramChatId;
    if (!chatId) {
      locket.reminderSendingAt = null;
      await locket.save().catch(() => {});
      continue;
    }

    const link = `${baseUrl}/l/${locket.token}`;
    const text = `🔓 It's time. The locket you sealed can be opened now:\n${link}`;

    try {
      const delivered = await sendTelegramMessage(chatId, text);
      if (!delivered) {
        // Don't stamp reminderSentAt when the bot token is missing — otherwise
        // the reminder would be lost forever once the token is configured.
        throw new Error('Telegram is not configured (TELEGRAM_BOT_TOKEN is missing)');
      }

      locket.reminderSentAt = new Date();
      locket.reminderSendingAt = null;
      await locket.save();
      sent++;
    } catch (err) {
      console.error(`[reminders] failed for ${locket.token}:`, err);
      locket.reminderSendingAt = null;
      await locket
        .save()
        .catch((saveErr: unknown) =>
          console.error(`[reminders] could not release claim for ${locket.token}:`, saveErr)
        );
      failed++;
    }
  }

  return { due: candidates.length, sent, failed };
}

/**
 * Start the once-a-minute in-process reminder loop. Called from
 * hooks.server.ts on boot; guarded with a global so HMR / multiple imports
 * don't stack timers.
 */
export function startReminderScheduler(): void {
  if (globalForReminders._reminderTimer) return;

  if (!privateEnv.SECRET_MONGO_URI) {
    console.warn('[reminders] SECRET_MONGO_URI is not set — scheduler disabled.');
    return;
  }

  const tick = () => {
    sendDueReminders()
      .then((result) => {
        if (result.sent || result.failed) {
          console.log(`[reminders] due=${result.due} sent=${result.sent} failed=${result.failed}`);
        }
      })
      .catch((err: unknown) => console.error('[reminders] scheduled run failed:', err));
  };

  // Check shortly after boot (so a restart picks up anything that unlocked
  // while the app was down), then every minute.
  const startup = setTimeout(tick, 10_000);
  (startup as { unref?: () => void }).unref?.();

  const timer = setInterval(tick, REMINDER_INTERVAL_MS);
  (timer as { unref?: () => void }).unref?.();

  globalForReminders._reminderTimer = timer;
  console.log('[reminders] Scheduler started — checking due lockets every minute.');
}
