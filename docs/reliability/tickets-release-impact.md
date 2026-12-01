# Tickets release impact rules

Check the actual change, not the event, PR title, or page name.

| Change | Tests |
|---|---|
| Artwork only | Render the correct image at affected surfaces on desktop, mobile Chrome, and WebKit. |
| Price or fee | Check displayed and charged totals using the payment provider's test environment. |
| Inventory | Check availability, reservations and releases, and no overselling under concurrency. |
| Payment | Test affected provider flow, confirmation, balance and ticket issuance without real charges. |
| Announcement or schedule | Check listing, links, timezone and sales window. |
| Staff access | Check allowed and denied actions, role boundaries and event isolation. |
| Shared code, controls, dependencies, unknown or mixed categories | Default to the full required suite. |

One release lead and checklist. Check for an existing run; build once and test the same revision. Reuse verifications only when still valid. Retain all mandatory gates, approved rollback and independent admission. After activation, verify the revision and the affected live customer screens. Leave standby unchanged unless separately planned.

The local classifier is advisory and does not publish, modify credentials, or bypass any gate. Integrate it initially in shadow mode with a trusted independently reviewed file map and independently computed exact diff. A candidate must not choose its lane. Prefer verified one-event data changes over app builds whenever an audited Box Office operation exists.

The PR job prints a recommendation only; the current mandatory checks still run. Static flyer modifications receive an artwork recommendation as a starting point, not as authority to skip required checks. Additions, removals, changes to application code, and mixed or unreviewed scope are never assumed safe from the filename.

The active VPS browser audit runs after a successful guarded VPS activation, or by manual request. Completion of the Cloudflare standby workflow does not start that audit. Cloudflare keeps its own deployment verification. Changes limited to these release tools do not deploy the standby.
