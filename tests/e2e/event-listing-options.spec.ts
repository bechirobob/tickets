import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, test } from "./analytics-fixture";

test("publish an open-ended announcement and explicitly open sales on its existing link", async ({ page, baseURL, request }) => {
  test.skip(!baseURL || new URL(baseURL).origin !== "https://127.0.0.1:8791", "Synthetic Operations server only.");
  const fixture = JSON.parse(readFileSync(".wrangler/operations-fixture.json", "utf8")) as {token:string};
  const headers = { Origin: baseURL!, Cookie: `bct_staff=${fixture.token}` };
  const title = `A night without a last dance ${randomUUID().slice(0, 10)}`;
  const start = new Date(Date.now() + 15 * 86400000);
  start.setUTCHours(21,0,0,0);
  const uploaded = await request.post("/api/submissions", {
    headers,
    multipart: {
      organizerName: "Accra Test Collective", contactName: "Fixture host", contactEmail: `announcement-${randomUUID().slice(0, 8)}@example.com`,
      contactPhone: "+233240000000", title, concept: "A synthetic announcement to check a real publish and explicitly open inventory.",
      venueName: "Example venue", venueMapUrl: "https://maps.google.com/?q=Accra", area: "Osu",
      startsAt: start.toISOString().slice(0,16), endsAt: "", vibe: "Late night", lineup: "Fixture selector",
      ageRestriction: "18+", listingMode: "announce", acceptedPolicies: "yes",
      poster: { name: "fixture.webp", mimeType: "image/webp", buffer: readFileSync("public/atmospheres/behind-the-night.webp") },
    },
  });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const { id } = await uploaded.json();
  const line = `Meet on the dance floor ${id.slice(0, 10)}`;
  for (const action of ["start_review", "approve", "publish"]) {
    const reviewed = await request.patch("/api/admin/submissions", { headers,
      data: { id, action, tagline:line, curationNote:"A synthetic event listing used only to verify the private test release." },
    });
    if (!reviewed.ok()) throw new Error(`${action} returned ${reviewed.status()}: ${await reviewed.text()}`);
  }
  const ops = await request.get("/api/admin/events", {headers});
  expect(ops.ok()).toBe(true);
  const announced = (await ops.json()).events.find((event:{title:string}) => event.title === title);
  expect(announced).toMatchObject({ announcementOnly:1, openEnded:1, capacity:0, tiers:[] });
  const location = `/event/${announced.slug}`;
  await page.goto(location);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("Tickets coming soon", { exact: true })).toBeVisible();
  await expect(page.getByText("Last dance", { exact: true })).toHaveCount(0);
  await expect(page.getByText("GH₵0", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Get tickets" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Request RSVP" })).toHaveCount(0);
  const publicOutput = await request.get("/api/public/events");
  const collection = await publicOutput.json();
  expect(collection.events.find((event:{slug:string}) => event.slug===announced.slug)).toMatchObject({ announcementOnly:true, registrationOpen:false, ticketsAvailable:false, startsAt:start.toISOString() });
  const calendar = await request.get(`/api/calendar/${announced.slug}`);
  expect(await calendar.text()).not.toContain("DTEND:");
  for (const prefix of ["checkout", "rsvp"]) {
    const attempted = await request.get(`/${prefix}/${announced.slug}`, { maxRedirects:0 });
    expect(attempted.headers().location).toContain(location);
  }
  const tier = { code:"general", name:"General admission", description:"One admission", priceMinor:10000, admissionsPerUnit:1, capacityAdmissions:150, maxUnitsPerOrder:5, status:"available" };
  const cannotOpenIncidentally = await request.patch("/api/admin/events", {headers,data:{ ...announced, endsAt:"", tiers:[tier] }});
  expect(cannotOpenIncidentally.ok()).toBe(false);
  const publishedSale = await request.patch("/api/admin/events", {headers,data:{ ...announced, endsAt:"", action:"open_sales", tiers:[tier] }});
  if (!publishedSale.ok()) throw new Error(`Open sale returned ${publishedSale.status()}: ${await publishedSale.text()}`);
  const saved = (await (await request.get("/api/admin/events", {headers})).json()).events.find((event:{slug:string}) => event.slug === announced.slug);
  expect(saved).toMatchObject({ announcementOnly:0, openEnded:1, capacity:150, salesCloseAt:start.toISOString() });
  // The public route has a 45-second edge TTL. A freshness probe uses the same
  // pathname with a query string so it doesn't have to wait out that cache.
  await page.goto(location + "?fresh=1");
  expect(new URL(page.url()).pathname).toBe(location);
  await expect(page.getByRole("link", { name: "Get tickets", exact: true })).toBeVisible();
  await expect(page.getByText("Last dance", { exact: true })).toHaveCount(0);
});
