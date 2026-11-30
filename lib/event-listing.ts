const hour = 60 * 60 * 1000;

/** The staff window is not an advertised closing time. Accra's event night rolls at 06:00. */
export function unlistedEnd(start: number) {
  const morning = Math.floor((start - 6 * hour) / (24 * hour)) * 24 * hour + 30 * hour;
  return Math.max(morning, start + 8 * hour);
}

export function readEventSchedule(startValue: string, endValue: string) {
  const date = (value: string) => Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? value + "Z" : value);
  const start = date(startValue);
  if (!Number.isFinite(start)) throw new Error("Enter the event start in Accra time.");
  const end = endValue ? date(endValue) : unlistedEnd(start);
  if (!Number.isFinite(end) || end <= start) throw new Error("The end time must be after the start time.");
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(), openEnded: !endValue };
}
