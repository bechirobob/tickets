import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [distributionArg, fixtureArg, revision, portArg = '33411', extra] = process.argv.slice(2);
if (!distributionArg || !fixtureArg || !revision || extra || !/^[0-9a-f]{40}$/.test(revision)
    || !/^[1-9]\d{3,4}$/.test(portArg) || Number(portArg) < 1024 || Number(portArg) > 65535) {
  throw new Error('Usage: node serve-preview.mjs DIST_DIRECTORY SYNTHETIC_SQLITE EXPECTED_SHA [PORT]');
}
const loopback = '127.0.0.1';
const host = `${loopback}:${portArg}`;
const origin = `http://${host}`;
const slug = 'shuko-clubhouse';
const listing = `/event/${slug}`;
const checkout = `/checkout/${slug}`;
const distribution = path.resolve(distributionArg);
const fixture = path.resolve(fixtureArg);
const release = JSON.parse(readFileSync(path.join(distribution, 'release.json'), 'utf8'));
assert(release.revision === revision && release.dirty === false, 'Expected an exact, clean preview build.');
assert(lstatSync(fixture).isFile() && !existsSync(`${fixture}-wal`) && !existsSync(`${fixture}-shm`),
  'Expected a stand-alone synthetic SQLite fixture with no WAL or SHM.');

const approvedTiers = new Map([
  ['single', [20_000, 200, 1]], ['pair', [30_000, 50, 2]],
  ['bundle-for-3', [50_000, 4, 3]], ['bundle-for-5', [90_000, 4, 5]],
  ['table-for-3', [400_000, 8, 3]], ['table-for-4', [500_000, 6, 4]], ['table-for-5', [700_000, 4, 5]],
]);
const checkoutNetworks = new Set(['mtn', 'telecel', 'at']);
const availableAssets = new Set([
  '/announcements/clubhouse-flyer-mark.webp', '/announcements/yorke-way-flyer-mark.webp',
  '/announcements/shuko-clubhouse.webp', '/announcements/shuko-display.woff', '/announcements/shuko-paper.webp',
  '/favicon.ico', '/favicon.svg', '/favicon-32x32.png', '/favicon-64x64.png', '/apple-touch-icon.png', '/manifest.webmanifest',
]);
const forwardedHeaders = new Set(['accept', 'accept-language', 'rsc', 'next-router-state-tree',
  'next-router-prefetch', 'next-router-segment-prefetch', 'next-url', 'x-vinext-navigation']);
const readHeaderOverrides = new Set(['connection', 'transfer-encoding', 'keep-alive', 'set-cookie', 'strict-transport-security',
  'cache-control', 'referrer-policy', 'content-security-policy']);
// Applied alongside the application's own per-request nonce policy. This policy
// narrows any external assets or network destinations allowed by the live app.
const previewCsp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
  + "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'self'; object-src 'none'; "
  + "form-action 'self'; frame-src 'none'; frame-ancestors 'none'; worker-src 'none'";

process.umask(0o077);
const state = mkdtempSync(path.join(os.tmpdir(), 'shuko-private-preview-'));
let app;
let browserServer;
let closing = false;

function shutdown() {
  if (closing) return;
  closing = true;
  browserServer?.close();
  browserServer?.closeAllConnections();
  if (app && app.exitCode === null && app.signalCode === null) {
    app.once('exit', () => rmSync(state, { recursive: true, force: true }));
    app.kill('SIGTERM');
  } else rmSync(state, { recursive: true, force: true });
}

function fixtureDetails() {
  const databaseFile = path.join(state, 'tickets.sqlite');
  copyFileSync(fixture, databaseFile);
  chmodSync(databaseFile, 0o600);
  const db = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    assert(db.prepare('PRAGMA application_id').get().application_id === 1397246800, 'Missing synthetic preview fixture marker.');
    for (const table of ['orders', 'inventory_reservations', 'event_registrations']) {
      assert(!db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get(), `Synthetic ${table} must be empty.`);
    }
    const event = db.prepare('SELECT capacity, status FROM curated_event_records WHERE slug = ?').get(slug);
    assert(event?.capacity === 400 && event.status === 'published', 'Expected the 400-admission Shuko fixture.');
    const now = new Date().toISOString();
    const fee = db.prepare(`SELECT percentage_basis_points AS bps FROM booking_fee_rules
      WHERE scope = 'event' AND scope_id = ? AND effective_at <= ? ORDER BY effective_at DESC LIMIT 1`).get(slug, now);
    assert(fee?.bps === 600, 'Expected the 6% Shuko fixture fee.');
    const tiers = db.prepare(`SELECT code,name,price_minor AS price,capacity_admissions AS capacity,
      admissions_per_unit AS admissions,max_units_per_order AS maxUnits,status FROM event_ticket_tiers WHERE event_slug = ?`).all(slug);
    assert(tiers.length === approvedTiers.size, 'Fixture tier inventory differs from approval.');
    for (const tier of tiers) {
      const [price, units, admissions] = approvedTiers.get(tier.code) ?? [];
      assert(tier.price === price && tier.admissions === admissions && tier.capacity === units * admissions
        && tier.status === 'available' && Number.isInteger(tier.maxUnits) && tier.maxUnits > 0,
      'Fixture tier terms differ from approval.');
    }
    return { feeBps: fee.bps, tiers: new Map(tiers.map(tier => [tier.code, tier])) };
  } finally { db.close(); }
}

function isAsset(pathname) {
  return availableAssets.has(pathname) || /^\/(?:_next\/static|brand|icons|payment-providers)\/[\w./-]+$/.test(pathname);
}

function proxiedRead(url) {
  if (url.pathname === listing || url.pathname === checkout || url.pathname === '/terms' || url.pathname === '/privacy'
      || url.pathname === '/api/version' || url.pathname === '/healthz') return true;
  if (url.pathname === '/api/config/booking-fee') return url.searchParams.get('event') === slug;
  if (url.pathname === '/_next/image') {
    const image = url.searchParams.get('url');
    return Boolean(image && isAsset(image) && /^\d{1,4}$/.test(url.searchParams.get('w') ?? '')
      && /^\d{1,3}$/.test(url.searchParams.get('q') ?? ''));
  }
  return isAsset(url.pathname);
}

function response(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store, private', 'Content-Security-Policy': previewCsp,
    'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer',
    'X-Becore-Preview': 'simulated',
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function jsonBody(incoming) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of incoming) {
    bytes += chunk.length;
    if (bytes > 8192) throw new Error('Invalid checkout payload.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function paymentOrder(payload, { tiers, feeBps }) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.eventSlug !== slug
      || payload.paymentProvider !== 'paystack' || !['mobile_money', 'card'].includes(payload.paymentMethod)
      || payload.acceptedPolicies !== true || payload.offer || payload.promoterCode || payload.couponCode || payload.paymentChoice) {
    return { error: 'This preview supports the Shuko Paystack choices without codes or instalments.', status: 400 };
  }
  if (payload.paymentMethod === 'mobile_money' && !checkoutNetworks.has(payload.network)) {
    return { error: 'Select one displayed mobile money network.', status: 400 };
  }
  const tier = tiers.get(payload.ticketTierId);
  const units = payload.quantity;
  if (!tier || !Number.isSafeInteger(units) || units < 1 || units > tier.maxUnits || units * tier.admissions > Math.min(tier.capacity, 10)) {
    return { error: 'Choose an available number of tickets.', status: 400 };
  }
  const subtotal = tier.price * units;
  const fee = Math.round(subtotal * feeBps / 10000);
  const total = subtotal + fee;
  if (payload.expectedTotalMinor !== total) return { error: 'The preview total changed. Please retry.', status: 409 };
  return { tier: tier.name, units, admissions: tier.admissions * units, subtotal, fee, total, method: payload.paymentMethod };
}

const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const cedi = new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' });

function mockCheckout(order, token, complete) {
  const title = complete ? 'Simulated payment complete' : 'Simulated Paystack checkout';
  const amount = minor => escape(cedi.format(minor / 100));
  const method = order.method === 'card' ? 'Card' : 'Mobile Money';
  const next = complete
    ? `<a href="${listing}">Back to Shuko Clubhouse</a>`
    : `<a class="button" href="/__shuko-preview/payment/${token}?complete=1">Simulate payment</a><a href="${checkout}">Back to ticket choices</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Shuko Clubhouse</title><style>
*{box-sizing:border-box}body{margin:0;padding:24px 16px;background:#171719;color:#f7f3e8;font:1rem/1.45 system-ui,sans-serif}
main{max-width:560px;margin:clamp(18px,8vh,88px) auto;padding:clamp(20px,5vw,36px);background:#202023;border:1px solid #414143;border-radius:12px}
h1{margin:8px 0;font-size:clamp(1.7rem,7vw,2.25rem);line-height:1.1}.label{color:#ffd72f;font-weight:800}
dl{margin:20px 0 24px}dl div{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #414143}dd{margin:0;text-align:right}.total{font-weight:800}
a{color:#ffd72f;display:inline-flex;min-height:44px;align-items:center;margin:0 12px 8px 0}a.button{background:#ffd72f;color:#151515;padding:8px 14px;border-radius:6px;text-decoration:none;font-weight:700}a:focus-visible{outline:2px solid #fff;outline-offset:4px}
</style></head><body><main><p class="label">Private preview · Simulation only</p><h1>${title}</h1><p>${complete ? 'No charge was made, no order was created, and no message was sent.' : 'This is a local demonstration. No payment details are needed.'}</p>
<dl><div><dt>Selection</dt><dd>${escape(order.tier)} × ${order.units}</dd></div><div><dt>Admissions</dt><dd>${order.admissions}</dd></div><div><dt>Payment method</dt><dd>${method}</dd></div><div><dt>Ticket subtotal</dt><dd>${amount(order.subtotal)}</dd></div><div><dt>Booking fee</dt><dd>${amount(order.fee)}</dd></div><div class="total"><dt>Total</dt><dd>${amount(order.total)}</dd></div></dl>${next}</main></body></html>`;
}

async function proxy(incoming, outgoing, url, upstreamPort) {
  const headers = { host };
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (forwardedHeaders.has(name) && typeof value === 'string') headers[name] = value;
  }
  const upstream = await new Promise((resolve, reject) => {
    const upstreamRequest = request({ hostname: loopback, port: upstreamPort, method: incoming.method,
      path: url.pathname + url.search, headers, timeout: 10000 }, resolve);
    upstreamRequest.once('error', reject);
    upstreamRequest.once('timeout', () => upstreamRequest.destroy(new Error('Preview app timed out.')));
    upstreamRequest.end();
  });
  if (upstream.headers.location) {
    const target = new URL(upstream.headers.location, origin);
    if (target.origin !== origin || !proxiedRead(target)) {
      upstream.resume();
      return response(outgoing, 502, { error: 'The preview refused an external destination.' });
    }
    upstream.headers.location = target.pathname + target.search + target.hash;
  }
  for (const [key, value] of Object.entries(upstream.headers)) {
    if (!readHeaderOverrides.has(key) && value !== undefined) outgoing.setHeader(key, value);
  }
  const upstreamCsp = upstream.headers['content-security-policy'];
  outgoing.setHeader('Content-Security-Policy', upstreamCsp ? [upstreamCsp, previewCsp] : previewCsp);
  outgoing.setHeader('Cache-Control', 'no-store, private');
  outgoing.setHeader('Referrer-Policy', 'no-referrer');
  outgoing.setHeader('X-Robots-Tag', 'noindex, nofollow');
  outgoing.setHeader('X-Becore-Preview', 'simulated');
  outgoing.writeHead(upstream.statusCode ?? 502);
  await pipeline(upstream, outgoing);
}

async function appHealth(port) {
  return new Promise((resolve, reject) => {
    const probe = request({ hostname: loopback, port, path: '/healthz', headers: { host },
      signal: AbortSignal.timeout(1000) }, async incoming => {
      try { resolve(incoming.statusCode === 200 ? await jsonBody(incoming) : null); }
      catch (error) { reject(error); }
      finally { incoming.resume(); }
    });
    probe.once('error', reject);
    probe.end();
  }).catch(() => null);
}

async function run() {
  const details = fixtureDetails();
  const config = path.join(state, 'config.json');
  writeFileSync(config, JSON.stringify({ ENVIRONMENT: 'test', PAYSTACK_SECRET_KEY: 'sk_test_shuko_local_simulation_only' }), { mode: 0o600 });
  const reserved = createServer();
  reserved.listen(0, loopback);
  await once(reserved, 'listening');
  const { port: upstreamPort } = reserved.address();
  await new Promise(resolve => reserved.close(resolve));
  const localGuard = fileURLToPath(new URL('./loopback-only.mjs', import.meta.url));
  app = spawn(path.join(distribution, 'bin/node'), ['--import', localGuard, path.join(distribution, 'server.mjs')], {
    cwd: distribution,
    env: { NODE_ENV: 'production', LANG: 'C.UTF-8', TMPDIR: state, TICKETS_CONFIG: config, TICKETS_STATE: state,
      TICKETS_HOST: host, TICKETS_PORT: String(upstreamPort), TICKETS_ACTIVE: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  app.once('error', error => { console.error(error.message); process.exitCode = 1; shutdown(); });
  app.once('exit', () => { if (!closing) { console.error('Isolated preview app exited.'); process.exitCode = 1; shutdown(); } });
  for (let attempt = 0; ; attempt += 1) {
    const health = await appHealth(upstreamPort);
    if (health?.revision === revision && health.active === false && health.runtime === 'vps') break;
    if (closing || attempt >= 48) throw new Error('Isolated preview app did not attest the expected inactive release.');
    await delay(250);
  }
  const simulations = new Map();
  browserServer = createServer((incoming, outgoing) => {
    const handle = async () => {
      if (incoming.socket.remoteAddress !== loopback || incoming.headers.host !== host
          || !incoming.url?.startsWith('/') || incoming.url.startsWith('//')) {
        return response(outgoing, 403, { error: 'This private preview only accepts local browser requests.' });
      }
      const url = new URL(incoming.url, origin);
      if (url.origin !== origin) return response(outgoing, 403, { error: 'External destinations are unavailable.' });
      if (incoming.method === 'POST' && url.pathname === '/api/payments/initialize' && !url.search) {
        if (incoming.headers.origin !== origin || !/^application\/json(?:\s*;|$)/i.test(incoming.headers['content-type'] ?? '')) {
          return response(outgoing, 403, { error: 'The simulation only accepts its own browser form.' });
        }
        let body;
        try { body = await jsonBody(incoming); } catch { return response(outgoing, 400, { error: 'Invalid checkout payload.' }); }
        const order = paymentOrder(body, details);
        if (order.error) return response(outgoing, order.status, { error: order.error });
        for (const [key, value] of simulations) if (value.expires <= Date.now()) simulations.delete(key);
        if (simulations.size >= 128) simulations.delete(simulations.keys().next().value);
        const token = randomUUID();
        simulations.set(token, { order, expires: Date.now() + 900000 });
        return response(outgoing, 200, { authorizationUrl: `/__shuko-preview/payment/${token}` });
      }
      if (!['GET', 'HEAD'].includes(incoming.method)) {
        return response(outgoing, 405, { error: 'This preview does not send or save requests.' });
      }
      if (url.pathname === '/') {
        outgoing.writeHead(302, { Location: listing, 'Cache-Control': 'no-store, private', 'X-Becore-Preview': 'simulated' });
        return outgoing.end();
      }
      const token = /^\/__shuko-preview\/payment\/([a-f\d-]{36})$/.exec(url.pathname)?.[1];
      if (token) {
        const simulation = simulations.get(token);
        if (!simulation || simulation.expires <= Date.now()) return response(outgoing, 404, { error: 'This simulation has expired.' });
        return response(outgoing, 200, mockCheckout(simulation.order, token, url.searchParams.get('complete') === '1'), 'text/html; charset=utf-8');
      }
      if (!proxiedRead(url)) return response(outgoing, 404, { error: 'This route is outside the Shuko preview.' });
      return proxy(incoming, outgoing, url, upstreamPort);
    };
    handle().catch(() => {
      if (!outgoing.headersSent && !outgoing.destroyed) response(outgoing, 502, { error: 'Preview app could not complete the request.' });
      else outgoing.destroy();
    });
  });
  browserServer.on('upgrade', (_request, socket) => socket.destroy());
  browserServer.listen(Number(portArg), loopback);
  await once(browserServer, 'listening');
  console.log(`Preview ready: ${origin}${listing}`);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
try { await run(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
  shutdown();
}
