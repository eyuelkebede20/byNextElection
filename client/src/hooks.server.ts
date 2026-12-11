import type { Handle } from '@sveltejs/kit';
import { building } from '$app/environment';
import { rememberBaseUrl, startReminderScheduler } from '$lib/server/reminders';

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
  // Teach the scheduler the public origin of this deployment. This is the
  // fallback it uses to build absolute locket links when PUBLIC_BASE_URL/ORIGIN
  // aren't set in the environment.
  if (!building) {
    const proto = event.request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const host = event.request.headers.get('x-forwarded-host') ?? event.request.headers.get('host');
    rememberBaseUrl(proto && host ? `${proto}://${host}` : event.url.origin);
  }
  return await resolve(event);
};
