# Workspace navigation and ticket controls

The public submission and Help Centre pages previously showed guest navigation and sign-in copy even to signed-in staff. The staff cookie was not revoked by these links, but there was no reliable route back to the selected task.

- Staff and hosts now share one header, sidebar, spacing system and collapsible mobile menu. The owner selector switches between Operations and the host workspace; it no longer repeats every sidebar destination.
- Submission, help, account security and the Event desk open inside the host workspace. Switching these views preserves mounted drafts and event selection. Public help/submission entry points recognize an active staff session.
- Public browsing offers a role-checked return link to the most recent workspace view. Reading session presence never changes a cookie or revokes access. Only explicit sign-out calls DELETE.
- Team is the single place for co-host and door assignments. Event Requests is distinct from the general Help Centre. Host email announcements live only in Promote; RSVP review retains guest and setup tools. Legacy Door links resolve to Team; event insights remain in the shell.
- Host access requires an explicit event assignment, including for the lead host and private drafts. Matching a submission contact email alone no longer grants access to event lists, analytics, the Event desk or scheduled host reports. Aggregate reports and exports use the same scope; owner-only APIs reject hosts. Revocation is effective even when an old submission still has the host’s email.
- Hosts can edit admission allocations, names, descriptions, prices, order limits and availability, and create new ticket grades. Each write checks current authority, event lifecycle, live held/issued admissions and the displayed revision atomically. Package size and Room entitlement are immutable after booking history; create a fresh grade to change them. Existing order totals, ticket codes and passes are preserved. No schema migration is required.

Regression coverage includes anonymous/session return behavior, cross-event and role denial, stale concurrent updates, checkout and complimentary stock races, historical pass/price preservation, navigation and draft restoration, public return paths, and expanded owner/host desktop/mobile layouts. Candidate CI provides real Chromium and WebKit evidence; local browser binaries are unavailable in this environment. Final exact-commit results belong in the pull request before completion.

## Dedicated staff entry — 28 October 2026

The requested `/staff` path reuses the existing work-email/password and MFA form. The public footer and shared secondary menu link to it. An existing validated staff session continues through the current role allowlist; temporary passwords continue to `/admin/account`. Customer sessions do not authenticate staff. `/admin/login` remains compatible, including deliberate cross-tab reauthentication.

Existing destinations remain: owner and curator `/admin`; finance `/admin/orders`; support `/admin/support`; organizer `/organizer/workspace`; gate `/scan`; moderator `/admin/rooms`. Event assignment and API authorization remain unchanged. No new credentials, roles, session duration, domain or installable app were introduced.

The user explicitly requested the approved opening animation on the new entry. Fresh `/staff` documents reuse the existing artwork/controller, Skip and reduced-motion fallback. Workspace referrers and history restoration do not replay it. The login retains the existing system-font layout and controls. Customer dock/workspace-return chrome is excluded; customer notifications do not take over an open staff entry tab. The route is no-store/noindex, excluded from robots and the existing public cache allowlist, and absent from the sitemap. Customer install defaults remain unchanged.

Candidate: `feat/staff-entry`, based on freshly fetched main `8b66eeafcbcb20fc508f694c1746eb3a0f8d2bd4`, in `/workspace/tickets-staff`. Release-control work is outside this branch. No merge or deployment is authorized for this task.

Verification: focused role/open-redirect/password-change rendering, staff session lifecycle, private headers/cache, notification-tab selection and animation-controller checks are included. Browser tests in the existing Operations suite capture `staff-entry.png`, `staff-opening-animation.png` and `staff-login-after-opening.png` for the configured desktop/mobile projects and exercise retry, history and live-session continuation. Actual rendered previews and browser journeys are pending: the saved environment has no installed Playwright browser, and GitHub CLI authentication is unavailable. Do not treat the authored browser tests as executed evidence. Final local gate results are recorded below when complete.

Final local candidate gates passed: lint (one pre-existing anonymous-default-export warning), TypeScript, `npm test` (658 Node checks, 1,144 Worker tests, production build and rendered checks), `npm run test:vps` (36 Node checks and 1,144 adapter tests), `npm run build:vps`, and `node scripts/verify-vps-runtime.mjs` (HTTP/SSR/CSP, private access, bounded JSON, wallet, Room WebSocket, restart persistence and revocation). Logs are `/tmp/staff-*-final.log` in the saved task environment. Hosted exact-commit CI, browser screenshots/accessibility and physical-device checks remain unrun. Merge/deploy remains on hold for parent coordination with release-control work.

## Staff Today — implementation on work, based on d671a06

The approved owner concept replaces the default owner landing at the submission queue with `/admin/today`. Explicit allowed return links, password changes and specialist sign-in destinations stay intact. The common Operations sidebar groups destinations by task, with compact touch controls and a single-column mobile menu. Hosts retain the organiser workspace. The staff app uses the same routes.

Today combines current issues, outstanding approvals for another reviewer, event readiness within seven days, scanner queues, support, Room reports and open tasks according to role. Notifications are an in-app view of open work. Marking a version read affects one account and does not resolve it. Today and staffing refresh every 30 seconds while visible. Scanner activity is based on a two-minute heartbeat. A session timestamp does not establish attendance.

Owners can view staffing and audit history and hand tasks between internal staff. Staff can create personal tasks, add internal notes, complete and reopen accessible work. The full thread follows reassignment. Access requires a matching current role and, for gate staff and moderators, an active event assignment. No public or host access, outbound notifications, payment changes or release are included. Search follows existing role boundaries. Customer, ticket ID and order matches open the associated order. Support searches open conversations instead.

Apply additive migration `0076_staff_today.sql` before using the new code on either database. Rolling back the app can leave these tables intact. VPS release source and migration controls need separate review before release. Local verification uses synthetic data only.

Local checkpoint at `9c7a37d` on `work`: typecheck, lint (four existing warnings), npm test (734 Node checks plus 1,171 Worker tests), clean VPS production build and runtime verifier passed. Headless Chromium exercised the owner → gate handoff, failed mobile save and retry, notification reads, order and support search, readiness links and grouped navigation at 320, 390 and 1320 CSS pixels. Accessibility scans on the exercised 390px views and desktop home reported no violations. Additional long-title, pagination and enlarged-text checks at 320, 768 and 1024 found a split word in the smallest shortcut row. The follow-up CSS allows whole shortcuts to wrap. The VPS adapter suite and final CSS build are tracked in the task results. Physical iOS/Android, hosted CI and live release are unverified.

### Staff controls and responsive checks

Search, Notifications and Tasks & notes have a single position in the staff header. The narrow header keeps the same order and accessible names, with identity and workspace switching in the menu. The bell opens the whole inbox, even when Today is filtered. Its account-specific unread count refreshes while the screen is visible. The count-only response omits record details and skips the ticket attendance aggregation. These in-app items are separate from the existing opt-in host browser alerts.

Use the shared refresh control for page refreshes. Keep filters next to the list, group view choices together, and reserve the strongest action style for the main task on each page. The Operations browser suite checks shortcut order, labels, spacing, target size and duplicate destinations across the owner routes. Include the staff header, an expanded menu, filtered and empty lists, record dialogs, and task drafts in desktop and narrow-screen reviews. Long event titles, multi-page results, retry after a failed save and visible keyboard focus are part of the review.

Local check on `fb63047` with synthetic staff and guest data covered 21 signed-in views in Chromium at 320, 375 and 1280 CSS pixels. The three shortcuts remained aligned and at least 44px square. No horizontal document overflow or automated accessibility violations were reported on the tested states. Larger text, pagination, the staff handoff and a failed save with a retained draft were also exercised. The account editor follow-up distinguishes closing a dialog from removing an account. Mobile WebKit was unavailable in this workspace.

### Event hosts

Owners can open **Team & access → Hosts** to search, add, delete or restore host profiles. A new host appears in the public directory immediately. Existing internal profiles stay private until the owner credits them on a published event. **Host applications** remains the separate review queue.

In **Submit a Night**, choose one or more hosts or add a new one in the picker. Use **Make primary** to put one first. Save the selection and submit the event. The owner can change the selection during review or from the event dashboard. The published credits follow that choice even if the organiser’s name changes. Events without a manual selection retain their existing public credit.

Deletion hides the profile and keeps the event records and followers. Restore it from **Deleted** to show it again. Changing host credits never creates a staff login or changes event permissions.

Apply the additive migrations `0076_staff_today.sql` and `0077_host_directory.sql` in order before activating the app. The prior application can run against the expanded schema.

## Host workspace

Use **Host overview** to filter by event or venue, see upcoming events and open pending RSVP requests. **Search**, **Notifications** and **Tasks & notes** stay in the header on desktop and mobile. Use **Back to workspace** to return to an event or an unfinished submission.

Hosts see activity for assigned events only. Notifications group pending requests, recent confirmed RSVPs and paid orders by event. Reading an update clears it for your account. A host can create and complete their own tasks and add notes for an assigned event. Owners can read those notes. Removing the event assignment ends the host’s access.

Owners can also select **Hosts** in the Host workspace to manage the same directory used in Operations. Use **Submit a Night** to attach existing hosts to a program.
