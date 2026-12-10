<script lang="ts">
  import { onMount } from 'svelte';
  import { fade, scale } from 'svelte/transition';
  import { env as publicEnv } from '$env/dynamic/public';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Textarea } from '$lib/components/ui/textarea';
  import { formatDateTime, isUnlocked, unlockDateFrom } from '$lib/utils/duration';
  import Lock from 'phosphor-svelte/lib/Lock';
  import CalendarBlank from 'phosphor-svelte/lib/CalendarBlank';
  import Clock from 'phosphor-svelte/lib/Clock';
  import Copy from 'phosphor-svelte/lib/Copy';
  import Check from 'phosphor-svelte/lib/Check';
  import Spinner from 'phosphor-svelte/lib/Spinner';
  import TelegramLogo from 'phosphor-svelte/lib/TelegramLogo';

  const MAX = 5000;
  const botUsername = publicEnv.PUBLIC_TELEGRAM_BOT_USERNAME ?? '';

  let message = $state('');
  let confirming = $state(false);
  let sealing = $state(false);
  let errorMsg = $state('');

  // The exact moment the creator wants the memento to open, chosen as local
  // date + time. Defaults are filled in on mount to avoid SSR clock mismatch.
  let unlockDate = $state('');
  let unlockTime = $state('');
  let minDate = $state('');

  // Success state
  let link = $state('');
  let token = $state('');
  let unlockLabel = $state('');
  let copied = $state(false);

  // Reminder opt-in: null = not asked yet, 'yes' | 'no' once chosen.
  let remindChoice = $state<'yes' | 'no' | null>(null);

  const telegramLink = $derived(
    botUsername && token ? `https://t.me/${botUsername}?start=${token}` : ''
  );

  const pad = (n: number) => String(n).padStart(2, '0');

  const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const toTimeInput = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  function combineDateTime(date: string, time: string): Date | null {
    if (!date || !time) return null;
    const [year, month, day] = date.split('-').map(Number);
    const [hours, minutes] = time.split(':').map(Number);
    if (![year, month, day, hours, minutes].every(Number.isFinite)) return null;
    const dt = new Date(year, month - 1, day, hours, minutes, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  const unlockAt = $derived(combineDateTime(unlockDate, unlockTime));
  const unlockPreview = $derived(unlockAt ? formatDateTime(unlockAt) : '');
  const unlockError = $derived(
    !unlockDate || !unlockTime
      ? ''
      : !unlockAt
        ? 'Pick a valid date and time.'
        : isUnlocked(unlockAt)
          ? 'Choose a moment in the future.'
          : ''
  );
  const hasValidUnlock = $derived(!!unlockAt && !isUnlocked(unlockAt));
  const canSeal = $derived(message.trim().length > 0 && hasValidUnlock && !sealing);

  onMount(() => {
    const now = new Date();
    minDate = toDateInput(now);
    // Suggest a five-year lock, but keep the exact current time as the default.
    const preset = unlockDateFrom(now);
    unlockDate = toDateInput(preset);
    unlockTime = toTimeInput(preset);
  });

  async function seal() {
    if (!canSeal || !unlockAt) return;
    sealing = true;
    errorMsg = '';

    try {
      const res = await fetch('/api/lockets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: message.trim(), unlockAt: unlockAt.toISOString() })
      });
      const data = await res.json();

      if (!res.ok) {
        errorMsg = data.error ?? 'Something went wrong. Please try again.';
        confirming = false;
        return;
      }

      token = data.token;
      link = `${window.location.origin}/l/${data.token}`;
      unlockLabel = formatDateTime(data.unlockAt);
      // Clear the plaintext from memory — it's sealed now.
      message = '';
    } catch {
      errorMsg = 'Network error. Please try again.';
      confirming = false;
    } finally {
      sealing = false;
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
      setTimeout(() => (copied = false), 1800);
    } catch {
      /* ignore */
    }
  }
</script>

<div
  class="container mx-auto flex min-h-screen max-w-2xl flex-col p-8"
>
  <div class="flex flex-1 flex-col items-center justify-center gap-8 pb-6">
  <span class="flex flex-col items-center gap-2 text-center">
    <h1 class="text-2xl font-extralight md:text-3xl lg:text-4xl">Locket</h1>
    <p class="text-muted-foreground text-md font-extralight md:text-lg">
      Store your memento. Seal it until the exact moment you choose.
    </p>
  </span>

  {#if link}
    <!-- Sealed: show the one link, then offer a reminder -->
    <div class="flex w-full flex-col items-center gap-6" in:scale={{ start: 0.98, duration: 350 }}>
      <div class="flex flex-col items-center gap-2 text-center">
        <Lock class="size-9" weight="duotone" />
        <h2 class="text-lg font-light md:text-xl">Sealed.</h2>
        <p class="text-muted-foreground max-w-md text-sm font-light">
          Your message is locked until <span class="text-foreground">{unlockLabel}</span>. This is
          the only link to it — save it, and share it with anyone you'd like to open it with you.
        </p>
      </div>

      <div class="flex w-full max-w-md items-center gap-2">
        <input
          readonly
          value={link}
          class="border-input bg-background h-9 w-full truncate border px-3 text-sm font-light"
        />
        <Button variant="outline" onclick={copyLink}>
          {#if copied}
            <Check class="size-4" weight="bold" /> Copied
          {:else}
            <Copy class="size-4" weight="duotone" /> Copy
          {/if}
        </Button>
      </div>

      <!-- Reminder opt-in -->
      <div class="border-border bg-card flex w-full max-w-md flex-col items-center gap-3 border p-5 text-center">
        {#if remindChoice === null}
          <p class="text-sm font-light">Want a nudge when it unlocks?</p>
          <div class="flex gap-2">
            <Button onclick={() => (remindChoice = 'yes')}>
              <TelegramLogo class="size-5" weight="duotone" /> Remind me on Telegram
            </Button>
            <Button variant="outline" onclick={() => (remindChoice = 'no')}>No thanks</Button>
          </div>
        {:else if remindChoice === 'yes'}
          <div class="flex flex-col items-center gap-2" in:fade>
            {#if telegramLink}
              <Button
                href={telegramLink}
                target="_blank"
                rel="noopener"
                class="bg-[#229ED9] text-white hover:bg-[#1d8cc0]"
              >
                <TelegramLogo class="size-5" weight="fill" /> Connect Telegram
              </Button>
              <p class="text-muted-foreground text-sm font-light">
                Opens our bot — press <strong>Start</strong> and you're set. We'll message you the link
                when the locket opens.
              </p>
            {:else}
              <p class="text-muted-foreground text-sm font-light">
                Telegram reminders aren't configured on this server yet. Keep your link safe — it's
                all you need to open the locket.
              </p>
            {/if}
          </div>
        {:else}
          <p class="text-muted-foreground text-sm font-light" in:fade>
            All set — just keep your link somewhere safe.
          </p>
        {/if}
      </div>

      <Button href={link} variant="link">Open the locket page →</Button>
    </div>
  {:else}
    <!-- Compose -->
    <div class="flex w-full flex-col gap-5">
      <div class="flex w-full flex-col gap-3">
        <div class="flex w-full items-center justify-between">
          <label for="message" class="text-sm font-light">Your message</label>
          <span class="text-muted-foreground text-sm font-light">{message.length}/{MAX}</span>
        </div>
        <Textarea
          id="message"
          bind:value={message}
          maxlength={MAX}
          disabled={confirming || sealing}
          placeholder="Dear future me…"
          class="min-h-48 border border-black p-4"
        />
      </div>

      <!-- Precise date + time picker -->
      <fieldset class="border-border bg-card flex flex-col gap-4 border p-5">
        <legend class="px-1 text-sm font-light">When should it open?</legend>

        <div class="grid gap-4 sm:grid-cols-2">
          <label class="flex flex-col gap-2">
            <span class="text-muted-foreground flex items-center gap-1.5 text-xs font-light uppercase">
              <CalendarBlank class="size-4" weight="duotone" /> Date
            </span>
            <Input
              type="date"
              bind:value={unlockDate}
              min={minDate}
              disabled={confirming || sealing}
              class="h-11 border-black px-3 text-base font-light"
            />
          </label>

          <label class="flex flex-col gap-2">
            <span class="text-muted-foreground flex items-center gap-1.5 text-xs font-light uppercase">
              <Clock class="size-4" weight="duotone" /> Time
            </span>
            <Input
              type="time"
              bind:value={unlockTime}
              step="60"
              disabled={confirming || sealing}
              class="h-11 border-black px-3 text-base font-light"
            />
          </label>
        </div>

        <p class="text-muted-foreground text-sm font-light">
          {#if unlockError}
            <span class="text-destructive">{unlockError}</span>
          {:else if unlockPreview}
            Opens <span class="text-foreground">{unlockPreview}</span>.
          {:else}
            Pick the exact date and time your memento should open.
          {/if}
        </p>
      </fieldset>

      {#if errorMsg}
        <p class="text-destructive text-sm font-light" in:fade>{errorMsg}</p>
      {/if}

      {#if !confirming}
        <Button
          size="lg"
          class="mt-1"
          disabled={!canSeal}
          onclick={() => (confirming = true)}
        >
          <Lock class="size-5" weight="duotone" /> Seal this memento
        </Button>
      {:else}
        <div class="border-border bg-card flex flex-col gap-3 border p-4" in:fade>
          <p class="text-sm font-light">
            Once sealed, <strong>you won't be able to read or change this message until {unlockPreview}.</strong>
            You'll get one link to keep and share. Continue?
          </p>
          <div class="flex gap-2">
            <Button class="flex-1" disabled={!canSeal} onclick={seal}>
              {#if sealing}
                <Spinner class="size-5 animate-spin" weight="duotone" /> Sealing…
              {:else}
                Yes, seal it
              {/if}
            </Button>
            <Button variant="outline" disabled={sealing} onclick={() => (confirming = false)}>
              Go back
            </Button>
          </div>
        </div>
      {/if}
    </div>
  {/if}
  </div>

  <footer class="text-muted-foreground p-1 text-center text-sm font-extralight">
    Inspired by <a class="underline" href="https://sma.robi.work">S.M.A</a> by robi
  </footer>
</div>
