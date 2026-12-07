# Table payments: exact VPS host admission contract

This control follows PR #497's independently authenticated manual release path. It does not authorize a release, dispatch a workflow, or replace GitHub verification with a host receipt. The ordinary `verify-ci`/`tickets-code-release.yml` path is not a producer for this lane.

## Collector prerequisites

- Repository: `bechirobob/tickets`. The authenticated tip of `release/tickets-table-payments-20261207` must be `0b4e0b914d9e0c6d8977f155b8a207c178eb25cb` (tree `9731b3141c5d560763e034ae046d7dfd03611272`); its **only** parent and expected active revision is `f9906db1ab30f77bdc1ff962c50ab2647b901bf2`. Compared with the superseded candidate, only `styles/ticket-editorial.css` changed, from blob `7fce8bbf669e3fdb72c230eb26d93a8f8d02e5da` to `7284ed0cb7b8b2d911d11121b064d15479f1396d`.
- Browser run `47720290005`, attempt `1`, must independently succeed as `workflow_dispatch` on that candidate. Browser workflow blob: `9437b186644e1b44820fd7ae02bd4a129b97269a`; `audit_trusted_base`: `78799f643909452de46b36fb3c0e3c4b8c730382` (not the release parent). The collector checks all five jobs and four receipts against the same downloaded build. Do not substitute retry, push, or legacy evidence.
- Linux run `47720336451`, attempt `1`, must independently succeed as `push` on `checks/tickets-table-payments-linux-20261207` at `eb944f7111404b0c94ecda30eb263dafed81e555`, `.github/workflows/tickets-table-payments-linux.yml` blob `b39689cd989a290820e62b8e413fdd999b7c9c5b`. The reviewed copy is byte-for-byte identical and does not trigger on `main`. The collector verifies the sole job, upload, ZIP digest, inner archive checksum, and clean audit. The host checks the regular `0644` files `migrations/0074_seev_table_completion_proofs.sql` and `migrations/0075_installment_review_refunds.sql` against their Git blobs, SHA-256 and schema before extraction and before any SQL write. Packaged historical migrations are not in the apply plan.
- Follow #497: an authorized **non-owner** opens the separate same-repository controls PR from `review/tickets-table-payments-admission-20261206`; `bechirobob` must formally approve that exact head before merge. Commit author identity does not satisfy this PR-author requirement. The collector verifies approval and byte identity across the reviewed head, merge and authenticated `main`, and supplies the reviewed `ops/vps/code-release.py`, never the copy inside the artifact. The root-owned host checks receipt shape and consistency, not GitHub API authenticity. Re-run the collector after host preflight and before any separately authorized apply; compare the input digests.

Run the collector from a trusted checkout with full history, the reviewed head, the two producer refs and (after merge) current `main`. Use a read-only GitHub token authorized for Contents, Actions and Pull Requests. With the PR open, `python3 ops/vps/tickets_table_payments_release.py --pr <number> --check-review` verifies approval and the control bytes; `--verify-only` also verifies both producers without retaining artifacts. After merge, replace the mode with `--prepare-inputs <new-private-directory>` to write the four verified inputs and report their transfer SHA-256s. No collector mode contacts the VPS or grants activation authority.

## Provenance and command interface

The collector emits version `1` host provenance with the `tickets-parallel-candidate/v2` proof in `candidateVerification`. `candidateRun` and `runtimeRun` are the pinned decimal strings; both attempt fields are JSON integer `1`. `dependencyAudit` is the normal `reportSha256`/`size`/`status`/`npmExitCode` receipt and must be `clean`/`0` over the supplied private raw audit with empty vulnerabilities and exactly six integer-zero severity counts. No `auditRelease` exception is accepted.

Two lane-specific fields are required:

- `tablePaymentApproval`: `{"pullRequest": <positive integer>, "reviewedHead": "<40 lowercase hex>", "reviewer": "bechirobob", "mergeCommit": "<40 lowercase hex>"}`. The reviewed head and merge commit cannot be the runtime source or its parent.
- `tablePaymentInventory`: array of Git raw diff records without line terminators, in Git's default order. The collector authenticates the sole parent, tree and complete diff with `git --no-replace-objects diff --raw --full-index --no-abbrev --no-renames --no-ext-diff --no-textconv --no-color --no-relative -O /dev/null <expected> <source> --`. Records with one LF apiece must hash to `2fe663e4f762bc6bd1f4e462300e778423c37e538fe0d06821dbb79591488681`. All 39 paths appear exactly once in `changedFiles`; `migrations` comes from the approved host's `migration_plan(changedFiles)` (0074 then 0075).

Stage the approved host script, runtime tarball, provenance JSON and raw npm audit in a root-owned private directory; verify transfer digests. Both host operations take:

```text
--source <pinned candidate> --expected <pinned parent> --run-id <candidateRun> --attempt 1
--archive <runtime tarball> --archive-digest <sha256>
--provenance <provenance JSON> --provenance-digest <sha256> --audit-report <0600 raw npm audit>
```

Run the staged script with `sudo -n python3 -I` and `verify-table-payments` for lock-protected preflight and archive validation only. It returns `verified`, `previous`, and `tablePaymentsOnly: true` on success; it does not extract, apply SQL, or switch the writer. Explicitly authorized activation uses the same script and inputs with `apply` and **no flags** for crypto, first-host, webhook/key changes or prepared recovery. Apply acquires the same lock and repeats the host gates. The existing private SQLite backup, transactional migration, code rollback, Cloudflare and standby boundaries remain in force.
