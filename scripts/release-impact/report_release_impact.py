"""Read an exact Git diff and print advisory release checks. No release authority."""
import argparse
import json
import re
import subprocess
from dataclasses import asdict
from release_impact import plan

# Reviewed static artwork paths only; an application source file must never
# infer presentation-only scope merely from its name or directory.
STATIC_ARTWORK = re.compile(r"public/(announcements|events)/[A-Za-z0-9._/-]+\.(webp|png|jpe?g|avif)")
SHA = re.compile(r"[0-9a-f]{40}")


def report(base, head):
    if not all(SHA.fullmatch(rev) for rev in (base, head)):
        raise ValueError("Expected two exact full revisions")
    if subprocess.run(["git", "merge-base", "--is-ancestor", base, head], check=False).returncode != 0:
        return plan()
    raw = subprocess.check_output(
        ["git", "diff", "--raw", "--no-renames", "-z", base, head, "--"])
    fields = raw.decode("utf-8", errors="replace").split("\0")[:-1]
    if len(fields) % 2:
        return plan()
    reviewed = {}
    files = []
    for meta, path in zip(fields[::2], fields[1::2]):
        files.append(path)
        mode = meta.split()
        if mode[:2] == [":100644", "100644"] and mode[-1:] == ["M"] and STATIC_ARTWORK.fullmatch(path):
            reviewed[path] = "artwork"
    return plan(files=files, verified=True, reviewed_files=reviewed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("head")
    pair = parser.parse_args()
    print(json.dumps(asdict(report(pair.base, pair.head)), indent=2))
