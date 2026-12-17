import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";

test("the homepage bundles a lightweight, uncropped preview of the Shuko flyer", async () => {
  const artwork = new URL("../dist/client/events/shuko-clubhouse-2000s-night.webp", import.meta.url);
  const preview = await readFile(new URL("shuko-clubhouse-2000s-night-720.webp", artwork));
  const original = await sharp(await readFile(artwork)).metadata();
  const { width, height } = await sharp(preview).metadata();
  assert.equal(width, 720);
  assert.equal(width * original.height, height * original.width);
  assert.ok(preview.length < 350_000);
});

test("keeps the production Worker configuration portable and preserves The Room", async () => {
  const config = JSON.parse(await readFile(new URL("../dist/server/wrangler.json", import.meta.url), "utf8"));

  assert.equal(config.legacy_env, undefined);
  assert.equal(config.configPath, undefined);
  assert.equal(config.userConfigPath, undefined);
  assert.deepEqual(config.routes, [{ pattern: "tickets.becoreops.com", custom_domain: true }]);
  assert.deepEqual(config.triggers, { crons: ["* * * * *", "*/5 * * * *", "15 3 * * *"] });
  assert.equal(config.vars.EMAIL_FROM, "BeCore Tickets <tickets@becoreops.com>");
  assert.equal(config.vars.OPS_ALERT_EMAIL, "tickets@becoreops.com");
  assert.equal(config.vars.ENVIRONMENT, "production");
  assert.equal(config.vars.AI_COST_CONTROL_REQUIRED, "true");
  assert.equal(config.vars.OPENAI_GATEWAY_BASE_URL, "https://gateway.ai.cloudflare.com/v1/af75a230de2eea882606db8d9acce473/becore-tickets-ai/openai");
  assert.deepEqual(config.version_metadata, { binding: "CF_VERSION_METADATA" });
  assert.equal(config.vars.RELEASE_SHA, process.env.BECORE_RELEASE_SHA ?? process.env.GITHUB_SHA);
  assert.deepEqual(config.ratelimits.map(({ name, simple }) => ({ name, simple })), [
    { name: "LOGIN_RATE_LIMITER", simple: { limit: 10, period: 60 } },
    { name: "PUBLIC_WRITE_RATE_LIMITER", simple: { limit: 12, period: 60 } },
    { name: "PAYMENT_RATE_LIMITER", simple: { limit: 10, period: 60 } },
    { name: "ANALYTICS_RATE_LIMITER", simple: { limit: 60, period: 60 } },
    { name: "AI_RATE_LIMITER", simple: { limit: 6, period: 60 } },
    { name: "PAYMENT_NETWORK_RATE_LIMITER", simple: { limit: 600, period: 60 } },
  ]);
  assert.deepEqual(config.observability, {
    enabled: true,
    logs: { enabled: true, head_sampling_rate: 1 },
    traces: { enabled: true, head_sampling_rate: 0.05 },
  });
  assert.deepEqual(config.images, { binding: "IMAGES" });
  assert.deepEqual(config.ai, { binding: "AI" });
  assert.deepEqual(config.queues, {
    producers: [{ binding: "EMAIL_DELIVERY_QUEUE", queue: "becore-tickets-email-delivery" }],
    consumers: [{
      queue: "becore-tickets-email-delivery",
      max_batch_size: 1,
      max_batch_timeout: 5,
      max_retries: 2,
      max_concurrency: 1,
      retry_delay: 60,
    }],
  });
  assert.equal(config.r2_buckets, undefined);
  assert.deepEqual(config.durable_objects, { bindings: [{ name: "THE_ROOM", class_name: "TheRoom" }] });
  assert.deepEqual(config.migrations, [{ tag: "v1", new_sqlite_classes: ["TheRoom"] }]);
});

test("the Worker applies the production browser security baseline", async () => {
  const worker = (await Promise.all(["index.ts", "security-response.ts", "background.ts"].map(file => readFile(new URL(`../worker/${file}`, import.meta.url), "utf8")))).join("\n");

  assert.match(worker, /Content-Security-Policy/u);
  assert.match(worker, /frame-ancestors 'none'/u);
  assert.match(worker, /'nonce-\$\{nonce\}' 'strict-dynamic'/u);
  assert.doesNotMatch(worker, /script-src[^;]*'unsafe-inline'/u);
  assert.match(worker, /style-src-attr 'unsafe-inline'/u);
  assert.match(worker, /Strict-Transport-Security/u);
  assert.match(worker, /X-Content-Type-Options/u);
  assert.match(worker, /Cross-Origin-Opener-Policy/u);
  assert.match(worker, /display-capture=\(\)/u);
  assert.match(worker, /recordSecurityEvent/u);
  assert.match(worker, /sendOperationalAlert/u);
  assert.match(worker, /queue: processQueue/u);
  assert.match(worker, /export async function processQueue/u);
  assert.match(worker, /deliverQueuedEventAnnouncement/u);
  assert.match(worker, /message\.retry\(\{ delaySeconds: 60 \}\)/u);
});

test("does not ship editor preview metadata or workspace paths in customer assets", async () => {
  const manifest = await readFile(new URL("../dist/client/.vite/manifest.json", import.meta.url), "utf8");
  assert.doesNotMatch(manifest, /codex-preview|\/workspace\/scratch|\.sites\//iu);
});

test("ships the BeCore Tickets tab icon in modern and fallback formats", async () => {
  const client = new URL("../dist/client/", import.meta.url);
  const svg = await readFile(new URL("favicon.svg", client), "utf8");

  assert.match(svg, /aria-label="BeCore Tickets"/u);
  const embeddedIcon = svg.match(/href="data:image\/png;base64,([^"]+)"/u)?.[1];
  assert.ok(embeddedIcon, "SVG favicon embeds the rendered identity");
  assert.deepEqual(Buffer.from(embeddedIcon, "base64"), await readFile(new URL("favicon-64x64.png", client)));
  assert.ok((await stat(new URL("favicon.ico", client))).size > 100);
  assert.ok((await stat(new URL("favicon-32x32.png", client))).size > 100);
  assert.ok((await stat(new URL("apple-touch-icon.png", client))).size > 100);
});


test("every RSC script and stylesheet points to an emitted client asset", async () => {
  const client = new URL("../dist/client/", import.meta.url);
  for (const file of ["__vite_rsc_assets_manifest.js", "ssr/__vite_rsc_assets_manifest.js"]) {
    const raw = await readFile(new URL(`../dist/server/${file}`, import.meta.url), "utf8");
    const manifest = JSON.parse(raw.replace(/^export default /u, ""));
    const groups = [manifest.clientEntryDeps, ...Object.values(manifest.clientReferenceDeps), ...Object.values(manifest.serverResources)];
    const assets = new Set(groups.flatMap(group => [...group.js, ...group.css]));
    assert.ok(assets.size > 0, "RSC asset manifest must not be empty");
    for (const asset of assets) {
      assert.ok(asset.startsWith("/_next/static/"), `Unexpected local asset: ${asset}`);
      assert.ok((await stat(new URL(asset.slice(1), client))).isFile(), `${file}: missing ${asset}`);
    }
  }
});
