"""Immutable identities for the mixed Tickets table payments evidence lane."""

REPOSITORY = "bechirobob/tickets"
REPO_ID = 1330037012
OWNER = "bechirobob"
OWNER_ID = 85619137
MAIN_BASE = "2dabe99fe72ca705639bd0161e52e1ca0e66c9bd"
REVIEW_BRANCH = "review/tickets-table-payments-admission-20261206"
BASE = "f9906db1ab30f77bdc1ff962c50ab2647b901bf2"
SOURCE = "0b4e0b914d9e0c6d8977f155b8a207c178eb25cb"
TREE = "9731b3141c5d560763e034ae046d7dfd03611272"
CANDIDATE_BRANCH = "release/tickets-table-payments-20261207"
DELTA = "2fe663e4f762bc6bd1f4e462300e778423c37e538fe0d06821dbb79591488681"
PATH_COUNT = 39
BROWSER_BASE = "78799f643909452de46b36fb3c0e3c4b8c730382"
BROWSER_BLOB = "9437b186644e1b44820fd7ae02bd4a129b97269a"
BROWSER_RUN = 47720290005
LINUX_SHA = "eb944f7111404b0c94ecda30eb263dafed81e555"
LINUX_BLOB = "b39689cd989a290820e62b8e413fdd999b7c9c5b"
LINUX_BRANCH = "checks/tickets-table-payments-linux-20261207"
LINUX_WORKFLOW = ".github/workflows/tickets-table-payments-linux.yml"
LINUX_RUN = 47720336451
LINUX_ARTIFACT = f"tickets-table-payments-linux-{SOURCE}"
LINUX_ARTIFACT_ID = 16017291895
ATTEMPT = 1
HOST = "ops/vps/code-release.py"
DEPLOY = ".github/workflows/deploy.yml"
DEPLOY_BASE_BLOB = "f5e05f00a9029693061a706bccb6d9080869ac99"
DEPLOY_BLOB = "1bbc1396dc85ac3ead51c82049db84cd389c8488"
ADDED_CONTROLS = (
    LINUX_WORKFLOW,
    "docs/runbooks/tickets-table-payments-host-admission.md",
    "ops/vps/test_table_payment_admission.py",
    "ops/vps/test_table_payment_migrations.py",
    "ops/vps/test_tickets_table_payments_release.py",
    "ops/vps/tickets_table_payments_pins.py",
    "ops/vps/tickets_table_payments_release.py",
)
DEPLOY_ADDITION = "".join(f"      - '{path}'\n" for path in ADDED_CONTROLS).encode()
MIGRATIONS = (
    "drizzle/0074_seev_table_completion_proofs.sql",
    "drizzle/0075_installment_review_refunds.sql",
)
