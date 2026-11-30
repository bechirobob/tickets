#!/usr/bin/env python3
"""Read-only Tickets release planning. A plan never authorizes activation."""
import argparse
import json
import re
import subprocess

BROWSERS = ("desktop-chromium", "mobile-chromium", "mobile-webkit")
ARTWORK = re.compile(r"public/announcements/[a-z0-9]+(?:-[a-z0-9]+)*\.(?:webp|png|jpeg|jpg)")
DISCOVERY = frozenset({"app/event-explorer.tsx", "app/discovery.css"})
MANDATORY = ("exact candidate build", "artifact identity", "active revision", "rollback readiness")
SENSITIVE = re.compile(r"(?:^|/)(?:api|checkout|payments?|auth|admin|organizer|db|worker|ops|\.github)(?:/|$)")


def plan(changes):
    """Only explicitly reviewed single-surface shapes can propose focused work."""
    affected = []
    for status, path, old_mode, new_mode in changes:
        if not (status in ("A", "M") and new_mode == "100644"
                and old_mode == ("000000" if status == "A" else "100644")):
            return {"scope": "full", "reason": "file deletion, permission, or type change", "required": list(MANDATORY)}
        if SENSITIVE.search(path):
            return {"scope": "full", "reason": "sensitive or release infrastructure path", "required": list(MANDATORY)}
        if ARTWORK.fullmatch(path):
            affected.append("artwork")
        elif path in DISCOVERY and status == "M":
            affected.append("shared discovery")
        else:
            return {"scope": "full", "reason": "unclassified change", "required": list(MANDATORY)}
    if not affected:
        return {"scope": "no-change", "required": [], "reuse_allowed": False}
    scope = "discovery" if "shared discovery" in affected else "artwork"
    checks = ["The Drop and Events, including artwork load and link target"]
    if scope == "discovery":
        checks += ["date and filter navigation", "empty-state accessibility", "event-to-checkout navigation without a payment"]
    return {"scope": scope, "required": [*MANDATORY, *checks], "browsers": list(BROWSERS),
            "reuse_allowed": False, "pending": "Authenticate prior evidence and match all inputs for each unaffected lane before reuse."}


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args], timeout=20)


def changes_between(base, candidate):
    for rev in (base, candidate):
        if not re.fullmatch(r"[0-9a-f]{40}", rev):
            raise ValueError("Use complete reviewed Git commit IDs")
        if git("rev-parse", "--verify", rev + "^{commit}").strip() != rev.encode():
            raise ValueError("Expected an immutable commit")
    if git("merge-base", base, candidate).strip() != base.encode():
        raise ValueError("Base is not an ancestor of the candidate")
    raw = git("diff", "--no-ext-diff", "--raw", "-z", "--no-renames", base, candidate, "--")
    if not raw:
        return []
    records = raw[:-1].split(b"\0")
    if not raw.endswith(b"\0") or len(records) % 2:
        raise ValueError("Unrecognized Git change inventory")
    result = []
    for header, path in zip(records[::2], records[1::2]):
        fields = header.removeprefix(b":").decode("ascii").split()
        if len(fields) != 5:
            raise ValueError("Unrecognized Git change header")
        result.append((fields[4], path.decode("utf-8"), fields[0], fields[1]))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("candidate")
    args = parser.parse_args()
    try:
        result = plan(changes_between(args.base, args.candidate))
    except (ValueError, subprocess.SubprocessError, OSError) as error:
        parser.exit(2, f"No release plan: {error}\n")
    print(json.dumps({"base": args.base, "candidate": args.candidate, **result}, sort_keys=True))


if __name__ == "__main__":
    main()
