# Resume Tickets release checks without replaying unrelated work

This shadow rule is a separate change. It does not publish Shuko or change
any required release check, payment routing, or Cloudflare deployment.

| Change | What to run |
| --- | --- |
| Runner or artifact transport fails, no source change | Use the existing authenticated failed-job retry when eligible. Check its producer and exact source. |
| Announcement artwork only | Fresh exact build, artwork and link checks on all three browsers, active revision, rollback verification. |
| Isolated discovery or accessibility fix | Fresh exact build, discovery interaction and filtered empty states, and a no-charge navigation check through to checkout on all three browsers. |
| Payments, booking rules, permissions, databases, shared dependencies, release code, or unknown changes | Full current release checks. Never infer a narrow scope. |

Before activating reuse for a lane, derive its complete dependency and fixture
inventory on independently trusted controls. Bind paths, Git object content
and modes, dependency lock and runtime versions, workflow and runner identity,
and fixture configuration. Require a successful authenticated receipt for
the exact same inputs and make the comparison independently of applicant
code. Any absent, stale, unknown or mixed evidence means run the lane.
Do not use cached artifacts or this planner as release approval. Rollback
readiness, final checks against the actual build, and release provenance stay
mandatory. Keep prior full checks until validated shadow results agree across
normal changes and negative cases.
