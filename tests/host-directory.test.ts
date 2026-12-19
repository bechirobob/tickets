import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { createStaffSession } from "../lib/admin-session";
import { publicCredits, publicProfiles } from "../lib/site-host";
import { GET, POST } from "../app/api/admin/hosts/route";
import { POST as submit } from "../app/api/submissions/route";
import { PATCH as review } from "../app/api/admin/submissions/route";
import { findEventHosts, findHostBySlug } from "../lib/event-experience";
import type { DirectoryHost, HostDirectory } from "../lib/host-directory";

vi.mock("../lib/email-delivery", async (load) => ({
  ...(await load<typeof import("../lib/email-delivery")>()),
  retryFailedDeliveries: vi.fn(),
}));

const origin = "https://tickets.becoreops.com";
async function staff(role = "owner") {
  const id = crypto.randomUUID(),
    now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO staff_accounts(id,normalized_email,display_name,role,password_hash,password_salt,password_iterations,must_change_password,status,password_changed_at,created_at,created_by,updated_at)
 VALUES (?,?,'Host test',?,'x','x',100000,0,'active',?,?,'test',?)`,
  )
    .bind(id, id + "@example.com", role, now, now, now)
    .run();
  return "bct_staff=" + (await createStaffSession(env.DB, { id }));
}
const read = (cookie: string, params = "") =>
  GET(new Request(origin + "/api/admin/hosts" + params, { headers: { cookie } }));
const write = (cookie: string, body: unknown, source = origin) =>
  POST(
    new Request(origin + "/api/admin/hosts", {
      method: "POST",
      headers: { cookie, origin: source, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
async function create(cookie: string, name: string) {
  const res = await write(cookie, { action: "create", name, city: "Accra", bio: "Local collective" });
  expect(res.status).toBe(201);
  return ((await res.json()) as { host: DirectoryHost }).host;
}
function validSubmission(includeFlyer = true) {
  const form = new FormData();
  form.set("organizerName", "Night Test Collective");
  form.set("contactName", "Nana Test");
  form.set("contactEmail", "nana@example.com");
  form.set("contactPhone", "+233240000000");
  form.set("title", `Runtime Party ${crypto.randomUUID().slice(0, 6)}`);
  form.set(
    "concept",
    "A deliberately detailed late-night event concept with a confirmed venue, line-up and a clear reason for guests to attend.",
  );
  form.set("venueName", "Test Venue");
  form.set("venueMapUrl", "https://maps.google.com/?q=Test+Venue+Osu");
  form.set("area", "Osu");
  form.set("startsAt", "2027-02-14T21:00");
  form.set("endsAt", "2027-02-15T03:00");
  form.set("vibe", "Late night");
  form.set("ageRestriction", "21+");
  form.set("capacity", "500");
  form.set("priceFrom", "120");
  form.set("lineup", "DJ Test and friends");
  form.set("acceptedPolicies", "yes");
  if (includeFlyer) {
    form.set(
      "poster",
      new File([new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80])], "flyer.webp", {
        type: "image/webp",
      }),
    );
  }
  return form;
}

function intake(cookie: string, ids?: string[]) {
  const body = validSubmission();
  if (ids) body.set("hostIds", JSON.stringify(ids));
  return submit(
    new Request(origin + "/api/submissions", { method: "POST", headers: { cookie, origin }, body }),
  );
}
it("restricts profiles and program host selection to owners", async () => {
  const owner = await staff(),
    h = await create(owner, "North Hall");
  for (const cookie of ["", await staff("organizer"), await staff("curator")]) {
    expect((await read(cookie)).status).toBe(403);
    expect((await write(cookie, { action: "delete", id: h.id })).status).toBe(403);
    expect((await intake(cookie, [h.id])).status).toBe(403);
  }
  expect((await write(owner, { action: "delete", id: h.id }, "https://other.example")).status).toBe(403);
  expect((await write(owner, { action: "create", name: "north hall", city: "Accra" })).status).toBe(409);
  expect((await intake(owner, ["unknown"])).status).toBe(409);
  expect((await intake(owner, [h.id, h.id])).status).toBe(409);
  expect(await findHostBySlug(env.DB, h.slug)).toMatchObject({
    name: h.name,
    verificationStatus: "reviewed",
  });
});
it("preserves ordered public credits across review, publication and owner changes", async () => {
  const owner = await staff(),
    a = await create(owner, "Blue Sky"),
    b = await create(owner, "Green River");
  const res = await intake(owner, [b.id, a.id]);
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  const selection = async () =>
    ((await (await read(owner, "?submission=" + id)).json()) as HostDirectory).selection;
  expect((await selection())?.ids).toEqual([b.id, a.id]);
  const act = async (action: string) => {
    const out = await review(
      new Request(origin + "/api/admin/submissions", {
        method: "PATCH",
        headers: { origin, cookie: owner, "content-type": "application/json" },
        body: JSON.stringify({
          id,
          action,
          curationNote: "Live music by two independent collectives at dusk.",
          tagline: "Meet the bands " + id,
        }),
      }),
    );
    expect(out.status, await out.text()).toBe(200);
  };
  await act("start_review");
  await act("approve");
  await act("publish");
  const row = await env.DB.prepare("SELECT event_slug AS slug FROM party_submissions WHERE id=?")
    .bind(id)
    .first<{ slug: string }>();
  const event = row!.slug;
  const credits = async () => (await findEventHosts(env.DB, event)).map((h) => h.name);
  expect(await credits()).toEqual([b.name, a.name]);
  expect((await publicCredits(env.DB, [event])).get(event)?.map((h) => h.name)).toEqual([b.name, a.name]);
  expect((await publicProfiles(env.DB)).map((h) => h.slug)).toContain(b.slug);
  expect(await findHostBySlug(env.DB, "night-test-collective")).toBeNull();
  expect(
    (await write(owner, { action: "set", event, ids: [a.id], revision: (await selection())?.revision }))
      .status,
  ).toBe(200);
  expect((await write(owner, { action: "set", event, ids: [b.id], revision: null })).status).toBe(409);
  await act("unpublish");
  await act("publish");
  expect(await credits()).toEqual([a.name]);
  expect((await write(owner, { action: "delete", id: a.id })).status).toBe(200);
  expect(await findHostBySlug(env.DB, a.slug)).toBeNull();
  expect(await credits()).toEqual([]);
  expect((await intake(owner, [a.id])).status).toBe(409);
  expect((await write(owner, { action: "restore", id: a.id })).status).toBe(200);
  expect(await credits()).toEqual([a.name]);
  expect(
    (await write(owner, { action: "set", submission: id, ids: [], revision: (await selection())?.revision }))
      .status,
  ).toBe(200);
  await act("unpublish");
  await act("publish");
  expect(await credits()).toEqual([]);
  expect(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM operational_audit_events WHERE action='hosts.set' AND target_id=?",
    )
      .bind(event)
      .first(),
  ).toEqual({ n: 2 });
});
it("keeps automatic host creation for ordinary public submissions", async () => {
  const owner = await staff();
  const { id } = (await (await intake("")).json()) as { id: string };
  for (const action of ["start_review", "approve", "publish"]) {
    const res = await review(
      new Request(origin + "/api/admin/submissions", {
        method: "PATCH",
        headers: { origin, cookie: owner, "content-type": "application/json" },
        body: JSON.stringify({
          id,
          action,
          curationNote: "An early set at the local community hall.",
          tagline: "Early sets " + id,
        }),
      }),
    );
    expect(res.status, await res.text()).toBe(200);
  }
  expect(await findHostBySlug(env.DB, "night-test-collective")).toMatchObject({
    name: "Night Test Collective",
  });
});
