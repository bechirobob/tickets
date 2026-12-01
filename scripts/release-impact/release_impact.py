"""Advisory, deterministic release planner. Never authorizes a release."""
from dataclasses import dataclass
import re

CHECKS = {
    "artwork": ("image-render-desktop", "image-render-mobile", "image-render-webkit"),
    "price_fee": ("displayed-price", "fee-and-total", "provider-test-amount"),
    "inventory": ("availability", "reservation-and-release", "concurrent-no-oversell"),
    "payment": ("provider-test-flow", "payment-confirmation", "balance-and-issuance"),
    "announcement_schedule": ("event-listing", "listing-links", "sales-window-and-timezone"),
    "staff_access": ("role-matrix", "event-isolation", "denied-access"),
}
COMMON = ("existing-required-gates", "check-for-active-run", "build-once",
          "verify-exact-revision", "rollback-ready", "focused-live-smoke")
EVENT_FIELDS = {
    "flyer": "artwork", "cover_image": "artwork",
    "ticket_price": "price_fee", "booking_fee": "price_fee",
    "capacity": "inventory", "allocation": "inventory",
    "announcement": "announcement_schedule", "announce_only": "announcement_schedule",
    "starts_at": "announcement_schedule", "ends_at": "announcement_schedule",
}
PATH = re.compile(r"[A-Za-z0-9._@+\[\]/-]+", re.ASCII)
FIELD = re.compile(r"[a-z_][a-z_0-9]*", re.ASCII)


@dataclass(frozen=True)
class Plan:
    lane: str
    checks: tuple[str, ...]
    reason: str


def _full(reason):
    return Plan("full", (*COMMON, "full-required-suite"), reason)


def _valid_path(path):
    return (isinstance(path, str) and PATH.fullmatch(path) is not None
            and all(part not in ("", ".", "..") for part in path.split("/")))


def plan(*, files=(), fields=(), event_count=0, verified=False, reviewed_files=None):
    """Classify verified evidence, not branch names or a caller's desired lane.

    'files' must include every changed path, including old and new rename paths.
    'reviewed_files' is an independent exact-path policy supplied by the trusted
    release controller, not data loaded from the candidate. The planner does not
    certify that a changed code file stayed inside its reviewed semantic scope.
    'fields' are actual, independently verified changes to one event record,
    not user-supplied labels. 'verified' attests these input prerequisites only.
    """
    if (verified is not True or type(event_count) is not int
            or not isinstance(files, (tuple, list))
            or not isinstance(fields, (tuple, list))
            or reviewed_files is not None and not isinstance(reviewed_files, dict)):
        return _full("unverified or malformed change evidence")
    if not files and not fields:
        return _full("no usable change evidence")
    if fields and event_count != 1 or not fields and event_count != 0 or files and fields:
        return _full("mixed or unbounded code and event scope")
    if any(not _valid_path(path) for path in files) or any(
        not isinstance(field, str) or not FIELD.fullmatch(field) for field in fields
    ):
        return _full("invalid path or field")
    if len(set(files)) != len(files) or len(set(fields)) != len(fields):
        return _full("duplicate diff evidence")
    lanes = set()
    for path in files:
        # Control plane, shared config, and dependency/schema changes cannot
        # be overridden by a reviewed mapping to a narrow lane.
        if (path.startswith((".github/", "ops/", "scripts/", "drizzle/",
                             "migrations/", "middleware", "proxy"))
                or "/" not in path or any(part.startswith(".") for part in path.split("/"))):
            return _full("release controls, shared configuration, or schema affected")
        lane = (reviewed_files or {}).get(path)
        if not isinstance(lane, str) or lane not in CHECKS:
            return _full("unknown or shared code path")
        lanes.add(lane)
    for field in fields:
        lane = EVENT_FIELDS.get(field)
        if lane is None:
            return _full("unknown or sensitive event field")
        lanes.add(lane)
    if len(lanes) != 1:
        return _full("multiple impact categories")
    lane, = lanes
    return Plan(lane, (*COMMON, *CHECKS[lane]), "one verified impact category")
