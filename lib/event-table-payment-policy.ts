/** Use the event's checkout-time schedule, not a global deposit deadline. */
export function openTableBalanceDeadline(startsAt: string | null | undefined, now = Date.now()) {
  return startsAt && Date.parse(startsAt) > now ? startsAt : null;
}

export function tableBalancePath(slug: string) {
  return `/my-nights/${encodeURIComponent(slug)}/balance`;
}

export function formatTableDeadline(deadline: string) {
  return new Intl.DateTimeFormat('en-GH', {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Accra',
  }).format(new Date(deadline)) + ' Accra time';
}

/** Browsers store timeout delays as signed 32-bit milliseconds. Recheck the
 * absolute deadline after each bounded wait, including after a suspended tab. */
export function watchTableDeadline(deadline: string, onReached: () => void) {
  const due = Date.parse(deadline);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function check() {
    const remaining = due - Date.now();
    if (!(remaining > 0)) {
      onReached();
      return;
    }
    timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
  }
  check();
  return () => clearTimeout(timer);
}
