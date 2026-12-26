import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../app/api/public/events/route';
import { checkoutEvent, customerEvent } from '../lib/customer-screen';
import { ticketSelectionEvent } from './fixtures';
import type { PublicCatalogue } from '../lib/public-event';

it('keeps stock private for admissions and tables while enforcing purchase limits and sold-out status', () => {
  const [admission, vip, table] = ticketSelectionEvent.ticketTiers;
  const event = { ...ticketSelectionEvent, ticketTiers: [
    { ...admission, remainingAdmissions: 2 },
    { ...vip, remainingAdmissions: 0, status: 'sold_out' as const },
    { ...table, roomBadge: 'VIP' as const, remainingAdmissions: 5 },
    { ...admission, id: 'private', status: 'hidden' as const },
  ] };
  for (const screen of [customerEvent(event), checkoutEvent(event)]) {
    expect(screen.ticketTiers.map(tier => tier.status)).toEqual(['available', 'sold_out', 'available']);
    expect(JSON.stringify(screen)).not.toMatch(/remainingAdmissions|capacity|scarcityLabel|Only \d+ left/i);
  }
  const [single, , bundle] = checkoutEvent(event).ticketTiers;
  expect(single.maxUnitsPerOrder).toBe(2);
  expect(bundle.maxUnitsPerOrder).toBe(1);
  expect(checkoutEvent(ticketSelectionEvent).ticketTiers[0].maxUnitsPerOrder).toBe(admission.maxUnitsPerOrder);
});

describe('packaged app public catalogue', () => {
  beforeEach(async () => {
    await env.DB.prepare("UPDATE curated_event_records SET schedule_status='coming_soon',schedule_label='October · Coming soon',sales_open_at=NULL,sales_close_at=NULL WHERE slug='sun-chasers-labadi'").run();
  });
  it('returns only real listings, redacts pending dates and excludes private inventory', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
    expect(response.headers.has('set-cookie')).toBe(false);
    const catalogue = await response.json() as PublicCatalogue;
    expect(catalogue.version).toBe(1);
    expect(catalogue.events.map(event => event.slug)).toEqual(['the-weekend-braai', 'sun-chasers-labadi']);
    expect(catalogue.events.every(event => event.isVerified)).toBe(true);
    expect(catalogue.events[1]).toMatchObject({ startsAt: null, fullDate: 'October · Coming soon', ticketsAvailable: false });
    expect(catalogue.events[0]).toMatchObject({ priceFromMinor: 35000, ticketsAvailable: false });
    expect(JSON.stringify(catalogue)).not.toMatch(/bookingFeeBasisPoints|remainingAdmissions|capacity|scarcityLabel|customer|token_hash/);
    expect(JSON.stringify({ events: catalogue.events, screens: catalogue.screens })).not.toContain('2026-10-04');
  });
  it('keeps a pending event date private when the catalogue refreshes on that date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-04T12:00:00.000Z'));
    try {
      const catalogue = await (await GET()).json() as PublicCatalogue;
      expect(catalogue.updatedAt).toBe('2026-10-04T12:00:00.000Z');
      expect(catalogue.events.find(event => event.slug === 'sun-chasers-labadi')).toMatchObject({
        startsAt: null, fullDate: 'October · Coming soon', time: 'Time to be announced', scheduleStatus: 'coming_soon',
      });
      expect(catalogue.screens?.find(screen => screen.event.slug === 'sun-chasers-labadi')?.event).toMatchObject({
        startsAt: null, endsAt: null, fullDate: 'October · Coming soon', shortDate: 'October · Coming soon', time: 'Time to be announced', scheduleStatus: 'coming_soon',
      });
      expect(JSON.stringify({ events: catalogue.events, screens: catalogue.screens })).not.toContain('2026-10-04');
    } finally { vi.useRealTimers(); }
  });
  it('excludes test events even when explicitly published', async () => {
    await env.DB.prepare("UPDATE curated_event_records SET status = 'published' WHERE slug = 'after-dark-osu'").run();
    const data = await (await GET()).json() as PublicCatalogue;
    expect(data.events.some(event => event.slug === 'after-dark-osu')).toBe(false);
  });
  it('reports an unavailable database as an error, not an empty catalogue', async () => {
    const db = vi.spyOn(env.DB, 'prepare').mockImplementation(() => { throw new Error('offline'); });
    try {
      const response = await GET();
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
    } finally { db.mockRestore(); }
  });
});
