import mongoose from 'mongoose';

const LocketSchema = new mongoose.Schema({
  // The link id — what goes in /l/[token]. Unique + indexed.
  token: { type: String, required: true, unique: true, index: true },

  // AES-256-GCM encrypted payload, all base64-encoded.
  ciphertext: { type: String, required: true },
  iv: { type: String, required: true },
  authTag: { type: String, required: true },

  // Telegram chat id of the creator, captured when they tap "Connect Telegram"
  // and press Start on the bot. Null = they opted out of reminders.
  telegramChatId: { type: String, default: null },

  createdAt: { type: Date, default: Date.now },
  unlockAt: { type: Date, required: true },

  // Public origin captured when the locket was sealed. Reminders use this to
  // build an absolute link even if the server has no PUBLIC_BASE_URL/ORIGIN.
  baseUrl: { type: String, default: null },

  // Null until the reminder has been sent (idempotency for the reminder job).
  reminderSentAt: { type: Date, default: null },

  // Set while a worker is sending the reminder, so two workers (the in-app
  // scheduler and the cron endpoint) can never message the same locket twice.
  // Cleared on failure so it can be retried.
  reminderSendingAt: { type: Date, default: null },

  // Null until the locket is first opened after unlocking (light analytics).
  openedAt: { type: Date, default: null }
});

export interface ILocket {
  token: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  telegramChatId: string | null;
  createdAt: Date;
  unlockAt: Date;
  baseUrl: string | null;
  reminderSentAt: Date | null;
  reminderSendingAt: Date | null;
  openedAt: Date | null;
}

export default mongoose.models.Locket || mongoose.model('Locket', LocketSchema);
