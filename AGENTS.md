# Delivery standard

Treat every increment as production engineering, including early device builds.
Do not distribute disposable debug-signed APKs, introduce temporary customer
identities, or defer durable configuration merely because testing has just begun.
Preserve the signing identity and installed data across updates. Never commit
private signing material. Release builds must fail when credentials are missing.

Verify the actual release configuration and exact commit. State incomplete
customer journeys and external account dependencies plainly; a successful build
alone does not establish store or product readiness. Use the existing shared
event presentation rules for current and future events.

## Cloudflare access

Use the existing GitHub Actions `CLOUDFLARE_API_TOKEN` to manage this project's
Cloudflare resources through the API or Wrangler. The deployment workflow is the
verified access path; the token need not be available in the local shell.
Do not send the owner through the Cloudflare cloud-browser security challenge:
it repeatedly blocks this environment. Inspect the existing workflow and API
permissions first. Keep tokens and payment credentials in secret stores, never
source, logs, artifacts, or chat. Missing new provider credentials are separate
from missing Cloudflare access.

## BeCore Tickets release standard
1. Routine event updates shouldn’t need a site deployment. Flyer, schedule, ticket bundles, VIP tables, allocations, fees, and announce-only should be editable in Box Office, with a preview and a record of who published what.
2. Test what the change can affect. Artwork gets visual checks; prices and fees get checkout and provider-amount checks; inventory gets overselling checks; payments and deposits get confirmation, balance, and ticket-issuance checks. Use the full suite when shared behavior changes or the impact is unclear.
3. One release lead, one checklist, one build. Dot and Codex check for an existing run before starting anything. Test the same build across browsers in parallel, and check Safari early if the change affects it.
4. Fix forward from the last pass. Reuse evidence that still applies. Don’t restart for an unrelated fix, and don’t add new work after the release starts.
5. Make production and standby separate. A Tickets update goes to the live server first; it doesn’t touch the backup unless that’s part of the plan. Keep a rollback ready.
6. Verify what buyers actually see. A green build or a merge isn’t a live release. Check the affected screens on production, and don’t make a real charge just to verify a change.

Read [Tickets release impact rules](docs/reliability/tickets-release-impact.md) before selecting and running release checks. Treat the impact report as advisory until the appropriate focused production lane is exercised and independently admitted.

When a change can be verified with a focused check but none exists, create and validate one during that release. Keep the checks that still apply. Don’t restart the full suite just because a focused check is missing. Broaden testing only when the impact is unclear or a required safeguard calls for it.
