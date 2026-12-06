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
