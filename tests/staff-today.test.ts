import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { GET, POST } from "../app/api/admin/today/route";
import { createStaffSession, adminCookieHeader, type StaffRole } from "../lib/admin-session";
const origin = "https://tickets.becoreops.com";
async function person(role: StaffRole) {
  const id = crypto.randomUUID(),
    now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO staff_accounts (id,normalized_email,display_name,role,password_hash,password_salt,password_iterations,must_change_password,status,failed_login_count,password_changed_at,created_at,created_by,updated_at)
 VALUES (?,?,?,?,'x','x',100000,0,'active',0,?,?,'test',?)`,
  )
    .bind(id, id + "@example.com", role, role, now, now, now)
    .run();
  const cookie = adminCookieHeader(await createStaffSession(env.DB, { id })).split(";")[0];
  const call = (params = "", data?: unknown, source = origin) => {
    const request = new Request(origin + "/api/admin/today" + params, {
      method: data ? "POST" : "GET",
      headers: { cookie, origin: source, "content-type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    });
    return data ? POST(request) : GET(request);
  };
  return { id, call };
}
it("limits Today to staff and keeps staff actions scoped to the live account", async () => {
  const owner = await person("owner"),
    gate = await person("gate"),
    other = await person("gate"),
    host = await person("organizer");
  const event = "after-dark-osu",
    id = crypto.randomUUID();
  expect((await host.call()).status).toBe(403);
  expect((await gate.call("?view=people")).status).toBe(403);
  expect((await gate.call("?view=staffing&event=" + event)).status).toBe(403);
  const create = {
    id,
    title: "Prepare scanners",
    action: "create",
    event,
    assignee: gate.id,
    note: "Meet at entrance",
  };
  expect((await owner.call("", create, "https://example.com")).status).toBe(403);
  expect((await owner.call("", create)).status).toBe(409);
  expect((await owner.call("", { ...create, assignee: host.id })).status).toBe(409);
  await env.DB.prepare(
    "INSERT INTO staff_event_assignments(account_id,event_slug,assigned_by,assigned_at) VALUES (?,?,?,?)",
  )
    .bind(gate.id, event, owner.id, new Date().toISOString())
    .run();
  expect((await owner.call("", create)).status).toBe(200);
  expect((await owner.call("", create)).status).toBe(409);
  const detail = "?view=tasks&task=" + id;
  expect(await (await gate.call(detail)).json()).toMatchObject({ updates: [{ note: "Meet at entrance" }] });
  expect((await other.call(detail)).status).toBe(404);
  expect(await (await owner.call("?view=staffing&event=" + event)).json()).toMatchObject({
    staff: [{ id: gate.id }],
  });
  const note = { id, revision: 1, action: "note", note: "Ready" };
  expect((await other.call("", note)).status).toBe(409);
  expect((await gate.call("", note)).status).toBe(200);
  expect((await gate.call("", note)).status).toBe(409);
  const data = (await (await gate.call()).json()) as { notices: { key: string; version: string }[] };
  expect(data.notices).toHaveLength(1);
  expect(await (await gate.call("?view=unread")).json()).toEqual({ unread: 1 });
  expect(await (await other.call("?view=unread")).json()).toEqual({ unread: 0 });
  expect((await host.call("?view=unread")).status).toBe(403);
  expect((await gate.call("", { action: "read", ...data.notices[0] })).status).toBe(200);
  expect(await (await gate.call()).json()).toMatchObject({ notices: [{ seen: true }] });
  expect(await (await gate.call("?view=unread")).json()).toEqual({ unread: 0 });
  expect((await owner.call("", { action: "assign", id, revision: 2, assignee: other.id })).status).toBe(409);
  await env.DB.prepare("DELETE FROM staff_event_assignments WHERE account_id=?").bind(gate.id).run();
  expect((await gate.call(detail)).status).toBe(404);
  expect((await gate.call("", { ...note, revision: 2 })).status).toBe(409);
  expect((await owner.call("", { action: "assign", id, revision: 2, assignee: owner.id })).status).toBe(200);
  expect((await owner.call("", { action: "complete", id, revision: 3 })).status).toBe(200);
  expect(await (await owner.call("", { action: "activity", query: id, page: 1 })).json()).toMatchObject({
    total: 4,
  });
  expect((await gate.call("", { action: "activity", query: "", page: 1 })).status).toBe(403);
  await env.DB.prepare("UPDATE staff_accounts SET must_change_password=1 WHERE id=?").bind(owner.id).run();
  expect((await owner.call()).status).toBe(403);
});
it("only searches records that belong to the role and never returns QR data", async () => {
  const owner = await person("owner"),
    gate = await person("gate"),
    finance = await person("finance"),
    support = await person("support"),
    curator = await person("curator");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO orders (id,reference,event_slug,ticket_type,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,payment_channel,status,created_at) VALUES (?,?,'after-dark-osu','general',1,10000,0,10000,'GHS','guest@example.com','233000000000','mobile_money:mtn','paid',?)",
  )
    .bind(id, "BCT-" + id, new Date().toISOString())
    .run();
  await env.DB.prepare(
    "INSERT INTO tickets (id,order_id,event_slug,ticket_type,admission_number,qr_token_hash,status,issued_at) VALUES (?,?,'after-dark-osu','general',1,'secret-value','issued',?)",
  )
    .bind(id, id, new Date().toISOString())
    .run();
  for (const user of [owner, gate, finance, support, curator, await person("moderator")]) {
    expect((await user.call()).status).toBe(200);
    const result = await (await user.call("", { action: "search", query: id, page: 1 })).json();
    expect(result).toMatchObject({ total: [owner, finance].includes(user) ? 2 : 0 });
    expect(JSON.stringify(result)).not.toContain("secret-value");
  }
  expect(
    await (await finance.call("", { action: "search", query: "guest@example.com", page: 1 })).json(),
  ).toMatchObject({ results: [{ kind: "Customer" }] });
});

it("surfaces only approvals the current user can review and keeps read status personal", async () => {
  const owner = await person("owner"),
    curator = await person("curator"),
    finance = await person("finance");
  for (const kind of ["mass_refund", "event_cancellation"]) {
    await env.DB.prepare(
      "INSERT INTO approval_requests (id,kind,event_slug,payload_json,requested_by,requested_by_email,requested_at) VALUES (?,?,'after-dark-osu','{}',?,'test@example.com',?)",
    )
      .bind(crypto.randomUUID(), kind, owner.id, new Date().toISOString())
      .run();
  }
  const approvals = async (user: typeof owner) => {
    const data = (await (await user.call()).json()) as {
      notices: { kind: string; label: string; href: string }[];
    };
    return data.notices.filter((n) => n.kind === "approval");
  };
  expect(await approvals(owner)).toHaveLength(0);
  expect(await approvals(curator)).toEqual([
    expect.objectContaining({
      label: "Review cancellation requests · 1",
      href: "/admin/operations?event=after-dark-osu&view=approvals",
    }),
  ]);
  const [notice] = await approvals(finance);
  expect(notice.label).toBe("Review financial approvals · 1");
  expect((await finance.call("", { action: "read", ...notice })).status).toBe(200);
  expect(await approvals(finance)).toMatchObject([{ seen: true }]);
  expect(await approvals(await person("finance"))).toMatchObject([{ seen: false }]);
});
