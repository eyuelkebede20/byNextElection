import type { Handle } from '@sveltejs/kit';
import { building } from '$app/environment';
import { startReminderScheduler } from '$lib/server/reminders';

// DB connection is established lazily by the handlers that need it (via
// dbConnect()), so routes that don't touch the database — like the landing
// page — render even without a configured MongoDB.
//
// The reminder scheduler is started once when the server boots. It is skipped
// during `vite build` and guarded internally so HMR doesn't stack timers.
if (!building) {
  startReminderScheduler();
}

export const handle: Handle = async ({ event, resolve }) => {
  return await resolve(event);
};
