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

interface ReminderState {
  timer?: ReturnType<typeof setInterval>;
  /** Public origin learned from real requests, used when env vars are absent. */
  baseUrl?: string;
  lastRunAt?: string;
  lastResult?: ReminderResult;
  lastError?: string;
}

const globalForReminders = globalThis as unknown as { _reminders?: ReminderState };
const state: ReminderState = (globalForReminders._reminders ??= {});

/** Absolute base URL used in links inside Telegram messages. */
function resolveBaseUrl(fallback?: string): string {
  return (
    publicEnv.PUBLIC_BASE_URL ||
    fallback ||
    state.baseUrl ||
    privateEnv.ORIGIN ||
    ''
  ).replace(/\/$/, '');
}

function normaliseOrigin(origin: string): string {
  try {
    const url = new URL(origin);
    // Ignore internal/local origins — Telegram links must be publicly reachable.
    if (['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(url.hostname)) return '';
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

/**
 * Learn the public origin from real requests. Called from hooks.server.ts so the
 * scheduler can build locket links even when PUBLIC_BASE_URL/ORIGIN are missing.
 */
export function rememberBaseUrl(origin: string): void {
  const normalised = normaliseOrigin(origin);
  if (normalised) state.baseUrl = normalised;
}

/** Diagnostics for the secret-protected `?dry=1` cron check. */
export function getReminderDiagnostics() {
  return {
    schedulerRunning: !!state.timer,
    baseUrl: resolveBaseUrl() || null,
    telegramConfigured: !!privateEnv.TELEGRAM_BOT_TOKEN,
    mongoConfigured: !!privateEnv.SECRET_MONGO_URI,
    lastRunAt: state.lastRunAt ?? null,
    lastResult: state.lastResult ?? null,
    lastError: state.lastError ?? null
  };
}

/**
 * Send a reminder to every unlocked locket that opted into Telegram and hasn't
 * been reminded yet. Safe to call concurrently — each locket is claimed first.
 */
export async function sendDueReminders(fallbackBaseUrl?: string): Promise<ReminderResult> {
  await dbConnect();

  const fallback = resolveBaseUrl(fallbackBaseUrl);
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
  let missingBaseUrl = 0;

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

    // Prefer the origin captured when the locket was sealed, then env, then the
    // request origin (cron) / remembered public origin (scheduler).
    const baseUrl = (locket.baseUrl || fallback || '').replace(/\/$/, '');
    if (!baseUrl) {
      missingBaseUrl++;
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

  if (missingBaseUrl) {
    console.error(
      `[reminders] ${missingBaseUrl} reminder(s) skipped: no public base URL yet. ` +
        'Set PUBLIC_BASE_URL or ORIGIN, or make sure the app handles a request first.'
    );
  }

  return { due: candidates.length, sent, failed };
}

/**
 * Start the once-a-minute in-process reminder loop. Called from
 * hooks.server.ts on boot; guarded with a global so HMR / multiple imports
 * don't stack timers.
 */
export function startReminderScheduler(): void {
  if (state.timer) return;

  if (!privateEnv.SECRET_MONGO_URI) {
    console.warn('[reminders] SECRET_MONGO_URI is not set — scheduler disabled.');
    return;
  }

  const tick = () => {
    sendDueReminders()
      .then((result) => {
        state.lastRunAt = new Date().toISOString();
        state.lastResult = result;
        state.lastError = undefined;
        if (result.sent || result.failed) {
          console.log(`[reminders] due=${result.due} sent=${result.sent} failed=${result.failed}`);
        }
      })
      .catch((err: unknown) => {
        state.lastError = err instanceof Error ? err.message : String(err);
        console.error('[reminders] scheduled run failed:', err);
      });
  };

  // Check shortly after boot (so a restart picks up anything that unlocked
  // while the app was down), then every minute.
  const startup = setTimeout(tick, 10_000);
  (startup as { unref?: () => void }).unref?.();

  const timer = setInterval(tick, REMINDER_INTERVAL_MS);
  (timer as { unref?: () => void }).unref?.();

  state.timer = timer;
  console.log('[reminders] Scheduler started — checking due lockets every minute.');
}
