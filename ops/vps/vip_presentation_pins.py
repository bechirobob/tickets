"""Immutable identities and control-PR inventory for the VIP presentation only."""

REPOSITORY = "bechirobob/tickets"
REPO_ID = 1330037012
OWNER = "bechirobob"
OWNER_ID = 85619137
MAIN_BASE = "dea1e0bfba25ae39ac9c5bace3bb92888af59537"
REVIEW_BRANCH = "review/vip-table-presentation-vps"
BASE = "0b4e0b914d9e0c6d8977f155b8a207c178eb25cb"
SOURCE = "7217881c5eb6fea06c20c462224d97f14ae50ab1"
TREE = "6b1a97fb1f4ab6f722bf369d278a2e2436fe778e"
CANDIDATE_BRANCH = "fix/vip-table-presentation"
DELTA = "bd6a1d16580c1259c2b0adbe7bcdadf6320fddc10963639b67608534dc64fa7d"
PATH_COUNT = 15
BROWSER_BASE = "78799f643909452de46b36fb3c0e3c4b8c730382"
BROWSER_BLOB = "9437b186644e1b44820fd7ae02bd4a129b97269a"
BROWSER_RUN = 47736967227
BROWSER_WORKFLOW_ID = 383758862
LINUX_SHA = "6d96113024fe39faf45d822ab93ef91fe7aca63c"
LINUX_PARENT = "9ac8866370c517ae2f5771341d5bf70fd2dbbc15"
LINUX_BLOB = "58de841cd2d37ee453f2ebc5d11ef9fca66ff21b"
LINUX_BRANCH = "checks/vip-table-presentation-linux"
LINUX_WORKFLOW = ".github/workflows/tickets-vip-presentation-linux.yml"
LINUX_RUN = 47737374543
LINUX_WORKFLOW_ID = 443609776
LINUX_ARTIFACT = f"tickets-vip-presentation-linux-{SOURCE}"
LINUX_ARTIFACT_ID = 16024222081
LINUX_ARTIFACT_DIGEST = "sha256:06720ab6177b44cf48affa400beb3c4b4afc868af7e81a62f350f43001a2c190"
ARCHIVE_DIGEST = "15035fa1e56c3329087abc6506dc68821163c22455c03a7dc62c715ce846112f"
MANIFEST_DIGEST = "9e8b2ec36dfff4de73878e7f11dc8bdc715c67f37302d5dbeb755ef2ab3bf49e"
AUDIT_DIGEST = "e2cee673d7fc5db8c141d721ffa8f0041662031c615a109ed585e274b4c1fe88"
ATTEMPT = 1
HOST = "ops/vps/code-release.py"
DEPLOY = ".github/workflows/deploy.yml"
DEPLOY_BASE_BLOB = "1bbc1396dc85ac3ead51c82049db84cd389c8488"
DEPLOY_BLOB = "7aa4edf6bfe69277b442413e9259d45ce9984d4f"
ADDED_CONTROLS = (
    ".github/workflows/tickets-vip-presentation-linux.yml",
    "docs/runbooks/tickets-vip-presentation-host-admission.md",
    "ops/vps/test_vip_presentation_release.py",
    "ops/vps/vip_presentation_pins.py",
    "ops/vps/vip_presentation_release.py",
)
MODIFIED_CONTROLS = (DEPLOY, HOST, "ops/vps/recovery_maintenance_test_support.py", "ops/vps/test_code_release.py",
                     "ops/vps/test_tickets_table_payments_release.py", "ops/vps/test_yorkeway_release.py",
                     "tests/browser-environment.test.mjs", "tests/d1-recovery-privacy.test.mjs")
DEPLOY_ADDITION = "".join(f"      - '{path}'\n" for path in ADDED_CONTROLS).encode()
