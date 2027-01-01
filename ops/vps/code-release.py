#!/usr/bin/env python3
"""Explicit Tickets VPS release with narrowly reviewed database changes.

The CI verifier binds successful main-runtime and browser runs to exact Git trees.
The host transaction runs under the existing deployment lock, keeps private rollback
snapshots, and never edits the private credential bridge or original handover fields.
"""
import argparse
import builtins
import copy
from contextlib import ExitStack, closing, contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import hmac
import json
import os
import pwd
from pathlib import Path, PurePosixPath
import re
import signal
import sqlite3
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import types
import urllib.error
import urllib.request

SHA = re.compile(r"[a-f0-9]{40}\Z")
DIGEST = re.compile(r"[a-f0-9]{64}\Z")
NUMBER = re.compile(r"[1-9][0-9]*\Z")
HOST = "tickets.becoreops.com"
SERVICE = "becore-tickets.service"
ORIGINAL_TRANSFER_REVISION = "8a46eeaae8296ab588104ea2406f5287c08e5fb6"
ROUTES = (("/", 200), ("/events", 200), ("/api/public/events", 200),
          ("/api/version", 200), ("/api/admin/events", 403))
# Keep the one-hour safety margin unless the exact retention policy and stable
# topology prove continued protection across every deployment/rollback snapshot.
RETENTION_SAFE_AGE = 2 * 86400 - 3600
RETENTION_MAX_ENTRIES = 128
RETENTION_HASHES = {
    "retention.py": "2df470525d55bc8d69a3c45402e28a12a9b17dfa66f2eb477789cb207a043134",
    "becore-tickets-retention.service": "89a312bbe7c96886530c05f0a253dbc388dd5bcb3696bbb79e11489aef84379b",
    "becore-tickets-retention.timer": "94d560a6cbe162529ee750e7fb67d987c5dbd62fe5a898f1476efb97bbfc1699",
}


def retention_identity(info, directory=False):
    fields = ("st_dev", "st_ino", "st_mode", "st_uid", "st_gid")
    if not directory:
        fields += ("st_size", "st_mtime_ns", "st_ctime_ns", "st_nlink")
    return tuple(getattr(info, field) for field in fields)

# Only individually reviewed blobs below may extend the application/runtime or
# perform the exact reviewed additive/schema transitions and public corrections.
# Handover, routing, service units and arbitrary scripts remain outside this
# operator. Existing customer rows are never rewritten.
APPLICATION_FILES = {
    "app/api/payments/initialize/route.ts", "app/checkout/[slug]/checkout-form.tsx",
    "app/checkout/[slug]/page.tsx", "app/globals.css", "lib/seevplus.ts",
    "app/checkout-preview/page.tsx", "app/checkout-preview/preview.css",
    "app/api/payments/preview/route.ts", "lib/checkout-preview.ts", "lib/retired-checkout.ts",
    "cloudflare-env.d.ts", ".dev.vars.example", "README.md",
    "scripts/browser-worker.mjs", "scripts/prepare-seev-browser-fixture.mjs",
    "playwright.seev-crypto.config.ts", "package.json", "package-lock.json",
    "ops/vps/code-release.py", "ops/vps/test_code_release.py",
    ".github/workflows/tickets-code-release.yml",
    ".github/workflows/tickets-release-operator-checks.yml", "mobile/package-lock.json",
    ".github/workflows/candidate-checks.yml", ".github/workflows/tickets-backup.yml",
    ".github/workflows/tickets-vps-diagnostics.yml",
}
# Exact reviewed application outputs for the app-experience increment. This is
# deliberately a blob manifest, never an app/**, runtime/** or db/** wildcard.
# Operator transport may advance while the already-verified application stays pinned.
# These pins validate staged operator bytes; they do not expand application approval.
REVIEWED_OPERATOR_BLOBS = {'ops/vps/runtime_release.py': '043e310a41ff28d23adc20383c88566b181232a6', 'ops/vps/test_runtime_release.py': '210a2cd8f445c0fc2e0716fa8bcbbe00dbd48a14', 'ops/vps/public_runtime_guard.py': '9a9739f1bd88cbd02dc420001efa3de5b85e3538', 'ops/vps/test_public_runtime_guard.py': 'eb1fd8a6909c7c0634326da1d35c7a4606fbebe7'}

# The independently staged control baseline retains these older test/producer
# files; the application candidate must still match REVIEWED_APPLICATION_BLOBS.
REVIEWED_CONTROL_BLOBS = {
    ".github/workflows/vps-runtime.yml": "06d83690ed40675dae9f5e423cfcc73b3022fc1f",
    "ops/vps/test_runtime_packaging.py": "c7bb8a5bdb6a17c547a29d1289d15bdce4a57228",
    "tests/test_audit_release_source.py": "9d987c3d720d119d1bc3834d04af20a1e8efdc6c",
}
EMAIL_RELEASE_BASELINE = "4ec84f8645e237596129669205565eb214b6e09e"
RESOURCE_RELEASE_BASELINE = "5e1b1aada332d8ce4986c26291594a929aa95d53"

REVIEWED_APPLICATION_BLOBS = {
    "public/sw.js": "5e59b045ded41b5e6033fea174993349d5742373",
    "lib/organizer-rsvp-push.ts": "f843394ca5c7c4f9d823aa37e78ecb4f25585126",
    "lib/event-audience.ts": "fb8e73aee376426e9b58abb02dc6dc8ba85e3892",
    "app/organizer/workspace/suite.css": "427038c93ca19550c65e7cbafe4eb95c5ad250c7",
    "app/organizer/workspace/host-rsvp-alerts.tsx": "eac1f7be6fa0a3515dc87549b0cdd1fc6b870832",
    "app/api/organizer/notifications/subscription/route.ts": "1326df418932f18b8007e3410232a725f105f7eb",
    ".github/workflows/native-apps.yml": "426a9b8219d3f2ca73d3ad0de93b9a7d73ab3c89",
    "ops/vps/test_pink_edition.py": "be26c898ac1e19f7f737dbe5112c5e40b6e90c68",
    "tests/preview-events.test.ts": "2b209daa6b801aa82d642b2c30ce307c38586929",
    "tests/guest-experience.test.ts": "3b34f2afea56fc64c445595f4e2e6c70e6d943e0",
    "tests/event-copy.test.ts": "039fb82e0afad0ca0b4defe63de62fb19a336cb3",
    "tests/e2e/host-profile.spec.ts": "f06375db38ea245da55096aed7ed6f5fb658b48e",
    "tests/e2e/event-details.spec.ts": "76775953efa8ef1a4358e6a25acdf26a53c14736",
    "tests/e2e/cuppy-guest.spec.ts": "eed6faa0bc527217cba95a9d3f53163a6638bd1f",
    "scripts/prepare-registration-browser-fixture.mjs": "75b999087d6be1c3d38e82532fc675c1e541aeec",
    "public/events/on-the-guest-list-20261025.webp": "72e1f93f21289f16ff62de525d7ace61cea05219",
    "public/events/on-the-guest-list-20261025-email.jpg": "f62f1cfeaf6e2d91974acb38c9171352905101ab",
    "app/event/[slug]/event-story.tsx": "240ab3fdc28ec358307446aa773e8f01e89bef07",
    "tests/cloudflare-image-budget.test.mjs": "6b67fac15bc5e620ddd666ff85bbe20299c4e276",
    "tests/cloudflare-notification-metering.test.mjs": "0b226d1cce9c255c92c49f62fee3aee0296041ae",
    "tests/notification-read-budget.test.ts": "c7d44367f67124f70f3c10c26d6c84a7d8f8a9e8",
    "worker/index.ts": "620c06554292d8a8236d35349462f53371ab7415",
    "app/admin/operations/organizer-activity.tsx": "c4ad962d9b1d3d9d13817f88c7673a6fda850aea",
    "docs/reliability/event-capacity.md": "e52c861a5ce2465610aafc58d9c37ffdd2fb1fc6",
    "lib/flashes.ts": "94c8df484d3872ff60d2ff46ebc093edd82d280b",
    "tests/flashes.test.ts": "694627fbedeafaa80e0e6cb61513450b667b2142",
    "tests/organizer-activity-polling.test.mjs": "6cd0bf5c0b30953f8b9eb917c646b6a49e010527",
    "tests/room-abuse-boundaries.test.ts": "df61c41a01867ceebf123216e16e6c10f7c2bd3d",
    "tests/the-room.test.ts": "9431b1eb7231a2e36382d351441c1b3034366096",
    "tests/vps-operations.test.mjs": "a8fe59356a29502889fd2af41f3338225582f556",
    "tests/d1-recovery-privacy.test.mjs": "a88e879d0fdb6f00160a58fcd1cb077631e70fbf",
    ".github/workflows/d1-recovery-rehearsal.yml": "aea42d1acb19d54cbe9beba2962aed6c98ac3312",
    "tests/e2e/operations.spec.ts": "08e358438752ec391e41bfa3eea6e4774974fc3c",
    "tests/webhook-signatures.test.ts": "3645102ec5e8bc978ce9735ab34ef6e06e568bd7",
    "tests/test_audit_release_source.py": "6516f3f4b8582d3874ceda34e1fc3e3b799fec8d",
    "tests/test_audit_release_dependencies.py": "6983998bf40fc1cb424e6dafbb7ba35e5653336d",
    "tests/support-email-rendering.test.mjs": "e36cd295c753c5a28d5056a9ef33794d4c3216b4",
    "tests/scanner-session-client.test.mjs": "3d2665434fbb95d2329dc8370c57368e153ce16b",
    "tests/scanner-manifest.test.ts": "caa44fd148e41523f73219ffda5bf50c6efcfad7",
    "tests/public-catalogue.test.ts": "a4d09f4656c00b6cb1ff5635ec341179fd1fe4d7",
    "tests/organizer-scale-audit.test.ts": "a4be4dcfb4d5c4a104724b95bfc4687b7a75dd80",
    "tests/mobile-ui.test.mjs": "e5d555bfb255df96eb84aa1c73dc5c392b686d2f",
    "tests/gate-checkin.test.ts": "c0a046f6a8b5b68f380487890d614ef4c915c187",
    "tests/e2e/room-identity.spec.ts": "abab7debc8ff8acfcbe1fea21d2b109b845cd647",
    "scripts/verify-audit-release-source.py": "129d7bdbd2d631ad385a9edd7be4ea9895f173cf",
    "scripts/audit-release-manifest.json": "bcb787e744f9fc5fc201e8068d553c1543b35b86",
    "scripts/audit-release-dependencies.py": "47c7951e8db95ac666680bd2bf32fde3f1748c8e",
    "ops/vps/test_release_approval.py": "48a8e82d6bf64e21a8bd5f99719f6f0d1022de6f",
    "ops/vps/test_code_release.py": "55a69859771dfcb4a29be699efbedbc387cfc4c4",
    "lib/scanner-manifest.ts": "028a2afad115457be51346042067dcf82b07b453",
    "lib/rsvp-analytics.ts": "fde1d556cacef67729a338d85773f0336a85486d",
    "app/privacy/page.tsx": "199d44965922d56d9d1f53947ecaf0aa72a8dc0a",
    "app/hosts/[slug]/page.tsx": "04228bb8dd93a831d1a608b0b42c59340ed9a86d",
    "app/api/organizer/analytics/route.ts": "411aac48caa2686c4480ddca4eee8221586ac996",
    ".github/scripts/verify-audit-control.py": "87cd21e095c76efc9e607484b8c0836db9bc58b5",
    "ops/vps/test_release_source.py": "ec8a7a5bbbe585941583f50624823b85ec51e586",
    "scripts/checkbox-hotfix-audit-policy.json": "7447247befa4b9ef0a274b27352afdce690e9e1e",
    "ops/vps/test_runtime_workflow_contract.py": "eef0b25e667f6be123c0ed6c5bca774158d390d8",
    "tests/repository-boundaries.test.mjs": "cf49012d4db8fef0273603b3ffbadd5a422341cd",
    "tests/preview-data-inventory.test.mjs": "35f897420e6afe6b50c4bfa8aedd6eeeb370283d",
    "scripts/inspect-preview-data.mjs": "e6c8e9f07262a8088d6daca199e69a6f24c46af5",
    "scripts/inspect-vps-handoff.mjs": "88c049b7357ee319222580d0de63fd079c07ab98",
    ".github/workflows/tickets-handover.yml": "5bef3d7019966a548ef4ae515a0309d9ff6e2847",
    "ops/vps/test_public_runtime_guard.py": "eb1fd8a6909c7c0634326da1d35c7a4606fbebe7",
    "ops/vps/public_runtime_guard.py": "9a9739f1bd88cbd02dc420001efa3de5b85e3538",
    "tests/test_caption_source.py": "6871fcc1ab410acaa74d8bd953ac9e0e61f4f670",
    "scripts/caption-source-manifest.json": "1b178a1a371ae047f8bf26498d249e272c11497d",
    "scripts/verify-caption-source.py": "fa474c5d8cfaad8df53e77004c063e1511ed0b68",
    ".github/scripts/verify-caption-control.py": "19366f37243794bba916dd6cff0b7731aaec8f1c",
    ".github/backup/backup_release.py": "64330f28dd1561fa591efd6582704285348af1ea",
    ".github/backup/test_backup_release.py": "cd805866b06b0a70ab3bf384db19990d96a0dffd",
    ".github/workflows/backup-transport-checks.yml": "7e32458428475121554f43c8a3f646e70d11161e",
    ".github/workflows/deploy.yml": "e90f3ab46d499cfe6a03f859452046ca3a026993",
    ".github/workflows/tickets-backup.yml": "d26451d3b3c4bb7df29be854a71878b76416fb0e",
    "ops/vps/test_runtime_packaging.py": "6f215f441ff1d9b92b3c870a6f438a54e5ccc1a1",
    ".github/workflows/tickets-code-release.yml": "808e8014f7af281b3370e411be1f6a3808d2e88b",
    "scripts/audit-analytics.mjs": "e8da0ec9f7ef0e9c857c60b059ebaabbc1710baf",
    "playwright.config.ts": "458baa39707043948474dae29bd5341c7ea5a883",
    "ops/vps/test_candidate_evidence.py": "f63544c3ea061f75db1f544c85cddaae109a0f4e",
    "ops/vps/test_runtime_release.py": "210a2cd8f445c0fc2e0716fa8bcbbe00dbd48a14",
    "ops/vps/candidate_evidence.py": "d65fcd4941bf8b2b5eb7eadae1e92fcd13d0b3ba",
    "ops/vps/runtime_release.py": "043e310a41ff28d23adc20383c88566b181232a6",
    ".github/workflows/tickets-release-operator-checks.yml": "e1674c3407ac586aeaf67a2166a9ad32c7cd5bef",
    ".github/workflows/vps-runtime.yml": "3041cf9b68ba250429e8f58e5404d10b2f9330a0",
    ".github/workflows/browser-audit.yml": "3f99ab138e84a9dbd9c0b0cf36a4c5e5300b16a3",
    ".github/workflows/candidate-checks.yml": "dc127e63338b3ac2f8498a2114fe7a465c64344b",
    ".github/workflows/dependency-security.yml": "dc3be8220217d4c6db65549d4e179374cd2b5fda",
    ".github/workflows/full-audit-capacity.yml": "67ea27fb202cf216596bd27d73e51515f656b19c",
    ".github/workflows/tickets-readiness-audit.yml": "f47378c33914b0005ec15598fb0f9110d6882c6d",
    "README.md": "d104e3598aadc56d2d410dedf7c25b95570bc90c",
    "app/access-polish.css": "d565de3c7a828d9c415421a2ec954128cdf0fad6",
    "app/account/privacy/privacy-settings.tsx": "b524f8c52b370bff99c6eadd09b9e44a567f3151",
    "app/active-night-experience.tsx": "7627990fbd1f6fbb15a340ae1c01a7421164a5e8",
    "app/admin/layout.tsx": "d66e9b510543e73deb36c7d56b39dac83b60afa2",
    "app/admin/login/login-form.tsx": "ee7957582f7e959106766fb4b418f6524766d386",
    "app/admin/operations/event-operations-hub.tsx": "5f76745b78170bcaa8b4b59a8a41d4acd3ab4c83",
    "app/admin/orders/order-operations.tsx": "4595067c2c8c9eebd2c824d711ab9b80357d5e26",
    "app/admin/orders/page.tsx": "358e1bc0a8b75d8e2036ff0217e03e3d8a690f61",
    "app/admin/orders/provider-case-form.tsx": "d4070f19c7ff040b80b5b898720a2b6f4821ae94",
    "app/admin/orders/provider-tracking.css": "94b8fc95e2d3c314039913f4a32fe7f834adcd9b",
    "app/admin/recover/recovery-form.tsx": "ff13d13d262994352f6075fc939ffbecffa23cf9",
    "app/api/admin/accounts/route.ts": "39d1045033f62f4adf3d3bb9923ab7eb582209fb",
    "app/api/admin/audience/route.ts": "afd964f61a4562b9645bbbe6dc80c3ca73e0721e",
    "app/api/admin/bootstrap/route.ts": "eee09caf675f70c541fc44be3d439dae252279fb",
    "app/api/admin/campaigns/route.ts": "ab71777a32bee7da2587fef31c349fd255926ada",
    "app/api/admin/check-in/route.ts": "30cc38853eb7025a07ceb4f8b85b0fe1b2e640a4",
    "app/api/admin/door/route.ts": "daa101c2705f7840713d999ebd28dfc59c548f49",
    "app/api/admin/events/removal/route.ts": "b96e133d328b61ab595e44a01b835b6c110d6c15",
    "app/api/admin/events/route.ts": "9ce5f1ad64d193390c43102c3de112aaae1375d4",
    "app/api/admin/host-applications/route.ts": "42eec212b69a889c142c342b8fd1d5770b2687fd",
    "app/api/admin/operations/route.ts": "3bb93ada96792a026e88ce23758a74c679a974dc",
    "app/api/admin/orders/route.ts": "445a090d14b9899721901ec067a88393e2b2de89",
    "app/api/admin/organizer-activity/route.ts": "55e329829de87408906533f878872c9b9e3b3a4b",
    "app/api/admin/organizer-invitations/route.ts": "d09f93e647bfc0cbbb964652fc42dde1956b99bc",
    "app/api/admin/passkeys/route.ts": "45400f1c39e84a30385bba9447096c3af12783f9",
    "app/api/admin/promoters/route.ts": "691f389e6acfd5c123c34e1559047a22e5b5020c",
    "app/api/admin/recovery/route.ts": "9f5835d36613c643125f066cd55b66dba3a857f5",
    "app/api/admin/registrations/route.ts": "4620df0aaf3ac2167a45d2af5a204fa5ee3ca52f",
    "app/api/admin/rooms/route.ts": "c6205c1e216d3dc27c7cfdcf3144fc3ad4070d65",
    "app/api/admin/session/route.ts": "8e068ea9a269991b3a2d30b621ad35684cb33723",
    "app/api/admin/submissions/route.ts": "9449f177f04e05d1c3d4dff1564072b11e288010",
    "app/api/admin/support/route.ts": "4f43a1e69eb7cf7c1a3f3922b5cbf67afd7b3471",
    "app/api/analytics/route.ts": "b4ff36aba06b9fbd5f56bbbcbb0572388832dd8d",
    "app/api/announcements/unsubscribe/route.ts": "df474780f499a18c561f2a957253b7dc9a01aecb",
    "app/api/config/booking-fee/route.ts": "1ed72177a2a34fbfb20124965f95da977492e886",
    "app/api/customer/experience/[slug]/route.ts": "160798eefef97900258aedcbd06e2c0e075fc475",
    "app/api/customer/notifications/preferences/[slug]/route.ts": "609e4daac5e8d070c897ac90d75fca6e51e386d5",
    "app/api/customer/notifications/route.ts": "6712aa29c24593ee65650c2c0e1a2e52e1636462",
    "app/api/customer/notifications/subscription/route.ts": "0caa626c7e4280f9996f4b31b2a4e973fd541d09",
    "app/api/customer/notifications/test/route.ts": "9c19d117ecae64463ae5d2391b2429ae965e283d",
    "app/api/customer/preferences/route.ts": "a37a2b56facb1c370f6c43280ddceb8e771094cb",
    "app/api/customer/privacy/route.ts": "627451c277db3d9f1a6c4f07ea5b7ecc9165b712",
    "app/api/customer/recovery/claim/route.ts": "382a3980cb5008ac9c5b039ed85c5154d33f1e99",
    "app/api/customer/recovery/route.ts": "10bb37768f07aa33c092939ce7924a00ca572a01",
    "app/api/customer/registrations/route.ts": "975428e5c4b3d8da9931a8cceaaae01efbbe8b80",
    "app/api/customer/returns/route.ts": "2a7a3b5b5b44a7e3b21ec51d667ae5c9b2513911",
    "app/api/customer/session/route.ts": "b20f8da2dc415e02b0005c33dccbff1c1d969ba6",
    "app/api/customer/support/[slug]/route.ts": "dffd32322c1e870878fb5b8915f03b313d1d26c7",
    "app/api/customer/transfers/claim/route.ts": "a7180053b01388293d0d344788876a3bb875bab5",
    "app/api/customer/transfers/route.ts": "1059a16f04eb7be618431ae2b354c805950083c1",
    "app/api/email/webhook/route.ts": "41d92572f62ef1526e52bdd69f97577b78c21c66",
    "app/api/host-applications/confirm/route.ts": "7931324a2f6af90cd327a437512ffe61f02f8fdf",
    "app/api/host-applications/route.ts": "8674d37bd4187de02526eeb39e7d88d09cb01b83",
    "app/api/media/[id]/route.ts": "0a2abe456d7a0fc4d6b4d32d036fbff12a51e02f",
    "app/api/organizer/activate/route.ts": "241596207d77a14eb3878c449252fb419febda62",
    "app/api/organizer/assistant/route.ts": "a6f27a7d6e9bbcb535fb4394e83d41a6a0a225bd",
    "app/api/organizer/business/route.ts": "b38ea5b0afc3e21713fb658890370e2f88f64472",
    "app/api/organizer/reports/route.ts": "9ce231e9df04ca00c6cd80c2011185e250622481",
    "app/api/organizer/team/accept/route.ts": "6726cc0bf08a38878540f4dd54c83c8e0e6c7648",
    "app/api/organizer/workspace/route.ts": "27e4f7dc7ce6c33b7fc19695614462f31f7a0ec4",
    "app/api/payments/initialize/route.ts": "cfc6959b3470d9527db619c9839467cd39260d99",
    "app/api/payments/quote/route.ts": "9b483e873c82a3c2dccddfba55fa455a06c1386d",
    "app/api/payments/seevplus/webhook/route.ts": "bfe1b94c32768cf5689c823195f0fd1e45064d68",
    "app/api/payments/webhook/route.ts": "9197d6f67bcd7d172e2d344c744ba77012efda3f",
    "app/api/promoter/route.ts": "9037908c9b60c828b79136674289b9fe48e221e2",
    "app/api/public/events/route.ts": "7893a675d91939964c96808f30b87d1a71aeb26a",
    "app/api/registrations/claim/route.ts": "9a8c644ab2997d7ab4aa531d8fb9628b5bb5ab7c",
    "app/api/registrations/route.ts": "26d98c17de234463f16d08ec63a9c5d91f2dc1be",
    "app/api/rooms/[slug]/block/route.ts": "c539eaf68f271bebc5bb0c5a125fbf71bd67c2af",
    "app/api/rooms/[slug]/flashes/[id]/report/route.ts": "67afcc73600e25a221bc39960d84d19d3027257d",
    "app/api/rooms/[slug]/flashes/[id]/route.ts": "2f38f44cd8f938c38190ca8c4707402877ea6635",
    "app/api/rooms/[slug]/flashes/route.ts": "5810834ccc987c3ba329db3e9399bab445da0bfa",
    "app/api/rooms/[slug]/report/route.ts": "c7ac4e96365c1ad32320ffb8f47e451bc07aa837",
    "app/api/rooms/[slug]/vip/route.ts": "cfde6eff9677c70bd92e25c612119ad1203850c7",
    "app/api/submissions/route.ts": "b756b05cc321fcc6cfa6680a9981d4b037b940a2",
    "app/api/waitlist/route.ts": "0c11daf732b8ab7924816537c8f43ebb3d1226db",
    "app/api/wallet/apple/v1/devices/[deviceLibraryId]/registrations/[passTypeIdentifier]/[serialNumber]/route.ts": "53d429c88170cea0cb376c25d8dbdb84febc3abc",
    "app/api/wallet/apple/v1/log/route.ts": "3fbfc4213812e6066d3d44177762f4ee7a5ff567",
    "app/customer-dock.tsx": "18a4264821dd0af9700f88edc046a109ef458ab0",
    "app/discovery-back-link.tsx": "1b4ca8d4348b1a940c18b1aa9327a8a764b4c631",
    "app/discovery.css": "1a7f0dd172987dcc84c156dac0685237cbcb1e94",
    "app/event-explorer.tsx": "27c001bd0ba7742b251a7f03252c3dbaf5b2a3fe",
    "app/event/[slug]/event-screen.tsx": "dda8eb43f6d32ca4e567567a859e40f225593fcc",
    "app/event/[slug]/page.tsx": "cc0bb5b17c3f7bae00c02a2b82c065cc8b991387",
    "app/globals.css": "4ac15d8e4cc0a372123c4309443fd056c74fef92",
    "app/help/help-centre.tsx": "ab497ef8bce6a41b168d31d9b94fc1a8dc4b4e97",
    "app/home-screen.tsx": "b629019108100f15889edaccd6ac1ee21d4e436d",
    "app/hosts/page.tsx": "f5d2b1129968ba51dc95a6208a408e60f200b05b",
    "app/iphone-interface.css": "3dd3b6b529819123cbc6fa9e71f48a95b193cb1d",
    "app/layout.tsx": "e2b08c91b28ba40311d18723796d9c7e035db2ae",
    "app/mobile-app-frame.tsx": "33559c6475f4b025e821b33c13d55a5b062391e9",
    "app/mobile-navigation.tsx": "cc9e7844b263a473f590b749de26c9c4d91d0773",
    "app/my-nights/[slug]/night-hub.tsx": "ffda3dff3c3fa47e4b3805873298a36681dbb487",
    "app/my-nights/my-nights-client.tsx": "f337d0fe7a5837ecb0447689dc92f5322aefab8d",
    "app/organizer/activate/activation-form.tsx": "bb4014c48d2f84e7e7d865f85bf744cccc05bc65",
    "app/organizer/analytics/organizer-analytics.tsx": "c89f3ca78804491b5fec4048d7aa049b9146b011",
    "app/organizer/join/confirm/confirm-application.tsx": "6aa1f5de46680858a77c69673d032ec24630d512",
    "app/organizer/layout.tsx": "64f7c8b3f26dc0b06ad9fe7dbe6a729d5477fa99",
    "app/organizer/team/accept/accept-invitation.tsx": "f629b25c9bf1dd0440a036a54777f04a20ba5c34",
    "app/organizer/workspace/host-start.tsx": "5bbea7dfe02494f50630a4fec30d0ee26fe02185",
    "app/organizer/workspace/organizer-suite.tsx": "fbe4e78c876ce03a3bc36c26ce97087ab24931a5",
    "app/organizer/workspace/page.tsx": "b92e80fb99297cab5cfb100bf62e85f8948c2bfa",
    "app/organizer/workspace/suite-promote.tsx": "3cf32f511abc810e8758346a929f011ec55f99c5",
    "app/organizer/workspace/suite-records.tsx": "418120b13234eee93fd9f43d9225a3557035555c",
    "app/payment-footer.tsx": "bd75bc7b041ebe776877a668a6417a787f020e98",
    "app/promoter/promoter-portal.tsx": "a3a61075a0d532c1f027cb05f723c6f88e8dbf0c",
    "app/public-browsing-memory.ts": "00d86692aaae040fb6932429220166fc5f48a304",
    "app/registration-form.tsx": "118e80b64e67626ce479f60d3ab862003fa137a7",
    "app/registration-manager.tsx": "388a488887b5d0b52a5a77b536904659dc311d32",
    "app/room-demo.css": "c3d871ed75945a72df7fb32f7c13c962ee4876de",
    "app/room-overlay.tsx": "97d273e63be52e8154925512524d25062237d69b",
    "app/room-preview-carousel.tsx": "c77a4021be9ea6c29b6a8215e49326f2522e9491",
    "app/room/[slug]/room-client.tsx": "043000a1a4d51ea07acd170046f4898894a3945e",
    "app/rsvp/[slug]/page.tsx": "b745284eb452b1e0dc5234d474eb018ac9b8012b",
    "app/rsvp/access/page.tsx": "38bfb0e70087a3e07fc2cd0d1995e10eaa2fcb22",
    "app/scan/layout.tsx": "d66e9b510543e73deb36c7d56b39dac83b60afa2",
    "app/scan/page.tsx": "345bc4e0eea838c4ae89ad87f24e6d90e6881716",
    "app/scan/scanner.tsx": "1a1605c9297f782f61a2dfcc1c955796f7f04c74",
    "app/segmented-control.css": "b4b85d7656046b56447728a292b2f70e30127c14",
    "app/segmented-control.tsx": "d68e0038b37928467b25f62780a91ffd61b82eac",
    "app/support-email.tsx": "8a33cb8253de5cad772974c3684bc44409f757f1",
    "app/terms/page.tsx": "419f0978b0e03084cc99738a6404c3f132f93bef",
    "app/use-header-panel.ts": "24a3e6e3fb54ed67b28c348d77f1b92e60310448",
    "app/use-layer-history.ts": "8f6421c896a29e90ff1f2bd5742f677c6543a2d2",
    "app/use-room-demo.ts": "7ea2ec4191b5f5b9dff10cdfa2925a69514a434f",
    "app/workspace-chrome.tsx": "aee4d182363215c729e840aeebc3f3c47efcb908",
    "app/workspace.css": "8c3881d31c50a13246219e74262c27b542e36880",
    "db/schema.ts": "bcd304ce4bf518e2b71d707e36a1438c6a65ee04",
    "lib/admin-session.ts": "57fa1b554bf27a8aa3759871017b721e682488df",
    "lib/background-health.ts": "4793c1cd2a5204371e75495d9d1b218f24a0a092",
    "lib/customer-screen.ts": "9546a787d811e4a8351e16e30693639c26743b26",
    "lib/email-delivery.ts": "dcad73b8a824af75949a8b02cba9977d00b182f8",
    "lib/transactional-email.ts": "6d7ea0dda0b1b0538e07be352b0b7ae39de1d8ce",
    "lib/event-guest.ts": "376bf08ff8b52898a4bbc3ab913ea0350134d1db",
    "lib/operational-finance.ts": "7e910e7765074c174695ca32338dee0fd9ae0681",
    "lib/operations-exceptions.ts": "ad4ba837129ba67ffa08745bdb3ff6ea4c838800",
    "lib/organizer-team.ts": "0214111d285e2bb19ee95af1934df68307126919",
    "lib/payment-operations.ts": "d8701182ced11abcbae5b3590a4d6db203ee45b7",
    "lib/provider-operation-tracking.ts": "63288d84fa93f0a97ee01909a68a654272151cbb",
    "lib/registration-draft.ts": "633cdb6e22cb28a1c8002fab96da0bf9fe6eb91b",
    "lib/registration-guidance.ts": "7db692341537e327b2af9eaeb5329d60f6294d27",
    "lib/request-body.ts": "3a948295f1551a837bd71e6cb45b46548db38c27",
    "lib/scanner-sync.ts": "68d45f670f1cf1d3a26c9ff10c5fbdbf21bb8243",
    "mobile/src/adapters/navigation.tsx": "475edbb849c70e265e5fbdff6931511b40138f52",
    "mobile/src/screen-catalogue.ts": "3c7030e0374696f31af397e7970be77173418194",
    "mobile/tests/app.spec.ts": "81c1a99ab072e86b6b2d18769820fc6f317eeadf",
    "mobile/tests/screen-catalogue.test.ts": "2fa5352cac4af250d6ac5a85cf880b0630020d61",
    "mobile/tsconfig.json": "be7802b84428c49a3ddeb14b79373b8cdae64234",
    "mobile/vite.config.ts": "985e6a0bab112aeb54e470a7bd6a34bdeccf0b5e",
    "ops/vps/audit-readiness.py": "69c7dff10fc2b8d1046b84e0a43dbdb4dacb3ecf",
    "ops/vps/test_audit_readiness.py": "086ab0cb48aa88ce934daefb54d60486925d36f8",
    "public/devices/iphone-titanium-front.svg": "9b3995ea6e27f358d03816d603f96466fa8e9acd",
    "runtime/vps/queue.mjs": "22b48966ba3f3a25271425dcb846137fd611f96d",
    "runtime/vps/server.mjs": "bdbea3652bed999a03adfba96df5fcb56dd07c6c",
    "scripts/capture-iphone-layouts.mjs": "4abbb15794097eed900e009c2af956e06b96c340",
    "scripts/iphone-layout-evidence.mjs": "42daec5963ef6da3f1394fe499c79ba53c647a4d",
    "scripts/verify-vps-runtime.mjs": "b44c381a413967d246027d1e8b3573a5f301ccf1",
    "styles/customer.css": "c6d3cc402fcb37287444c9ac75777424ceeac891",
    "styles/workspace.css": "a3e99468e1ad940dfdea923fd535d7421570a2bc",
    "worker/background.ts": "d5683c2699242330cec52fe5962614e33e635bdb",
    "worker/security-response.ts": "3d9d92746405583edcd173694d763c868a1b09fd",
    "worker/the-room.ts": "baf738dba9c08cc1390fa6863f2ac5603c04e83e",
    "scripts/audit-checkbox-hotfix.py": "5313d8cdc4076b36d434fe8017cc0e7b4824e876",
    "tests/test_checkbox_hotfix_audit.py": "421ec5fd992b1ba258e357ff4a65f6c3a647d2ce",
    ".github/workflows/booking-consent-previews.yml": "457e562c72109975dfb2d8951230661728861003",
    ".github/workflows/customer-email-previews.yml": "30f85c7bb917a1cb16362d4cfb54fbf2daabca3f",
    ".gitignore": "49c444a761e44c4281baa50238bb18db76405fa7",
    ".npmrc": "c7d351733b3be766847fabaa08cad86a2e746c5c",
    "app/account/privacy/platform-announcements.tsx": "ed5267f34069712533db3ab0aefa78e3ae2f1ee6",
    "app/admin/platform-audience/page.tsx": "ee49f268e4e921da8ae4e99992f80f3d5b0a0f37",
    "app/admin/platform-audience/platform-audience.tsx": "4e1d18c1c5b1f214108055137e3ba739064e056f",
    "app/api/admin/platform-audience/route.ts": "1d7e2c70284e866ece245084f8e70638a6072207",
    "app/api/customer/platform-announcements/route.ts": "e5e739a55196c670deaf7b0bb63893410c936b24",
    "app/api/platform-announcements/unsubscribe/route.ts": "dda4cbf7155d8e38b7ac2d2a601c2ded4e0ca0e2",
    "app/api/platform-announcements/verification/route.ts": "3925d4a3fd992f367f8225f36bd744b6a40f37c2",
    "app/booking-consent.css": "1c0cdd4081d3a6b05dff7e5b909693ba675f5720",
    "app/checkout/[slug]/checkout-form.tsx": "24706bdce798c20926c17e83aeeba485b43f1bb6",
    "app/my-nights/access/page.tsx": "5efa8d87c33e90d72a2364dc94fefff1a27de7e7",
    "app/platform-announcements/unsubscribe/page.tsx": "82bcea344cc03168d3c644ea6ebc34b1a1678fc8",
    "docs/brand-assets.md": "afc5650c6d7a87fbd95388016806b7574f7cb3dc",
    "docs/operations/platform-announcements.md": "62aca09986bd153474a10aaba76e98f1a91c7ed0",
    "eslint.config.mjs": "8e06e124d56d8660b8447b53affeede9c5aec056",
    "lib/customer-email.ts": "31622bd55a37b546dc4cc72ccd1cc36ad9a48ee6",
    "lib/platform-announcements.ts": "ab09b51f3d547f1451ab7527d85b1d774d5c4c84",
    "lib/policies.ts": "3c9e0b06c569aa8cbb15e0f45a138ca6058a7a3a",
    "lib/preview-cleanup.ts": "dd10b3277598ee7e36f9d5ba4340ec07c231af30",
    "lib/registrations.ts": "8b35fb96f3655df25e66161442e658be15077fb8",
    "lib/staff-roles.ts": "337c567907f545f0ebf96f840858db02789486aa",
    "playwright.customer-email.config.ts": "88ed1994c64a7253637b9b230620a474e48315e0",
    "public/events/on-the-guest-list-email.jpg": "39c0317539861395953c6c43b4a23ce6851b03f1",
    "runtime/vps/package.json": "e37de887cb29595c07fa90025cb314e978222baa",
    "scripts/build-vps.mjs": "8e4ee60ccaec223f54fd00b6e7a968d706c32f6f",
    "scripts/customer-email-previews.mjs": "afbba02f4a1db052ad830bee1d11c7f6fb2c12a7",
    "scripts/prepare-vps-runtime.mjs": "aa0df8e663887c0db9883a5db744bafbfc7de339",
    "scripts/rehearse-d1-recovery.sh": "f77442363c6bcb271f8e23408755582210b70c81",
    "scripts/vps-runtime-dependencies.mjs": "9dd795c716f196dc61ee7c87db7699bba0fba2e3",
    "tests/customer-email-rendering.test.mjs": "75fbf0237c570d3c75cd4d5ac3db5c18a9f5f601",
    "tests/e2e/analytics-fixture.ts": "26397e2efb63c5871702f686b3fe9b8e4319196b",
    "tests/e2e/booking-consent.ts": "5ec8a675b127a634f27847033c81f5e41957f9d1",
    "tests/e2e/customer-feedback.spec.ts": "28c355219aa8a55e51b429072bff8b031fc3f62e",
    "tests/e2e/guest-clarity.spec.ts": "04d01ce755a13fe93bcb358377ac818eb7bc439f",
    "tests/e2e/platform-announcements.spec.ts": "3eae4c200424d882188085a3eed616c10ac7bb46",
    "tests/e2e/private-link-recovery.spec.ts": "e29c198e1d2f0849a638ac624da40552c317a35c",
    "tests/e2e/registration.spec.ts": "2b8f31cdacbab4c8bc29b5459df32b459a5d6f53",
    "tests/e2e/seevplus-checkout.spec.ts": "036e3cb69226bc2b2c8495e85aa18aba98a974a9",
    "tests/email-preview/customer-email.spec.ts": "2259c6dafc53fd38f67a71d950837008b5e39de6",
    "tests/platform-announcements.test.ts": "634c4fee9dc9e7a8facb1933fa8d3ccaaa9d3a19",
    "tests/preview-cleanup.test.ts": "a74cb6ed1b7b66296576a17634ed3ab89f1465e3",
    "tests/registrations.test.ts": "155cf4f8374eda7769357a0b60e2ecc275ba82f7",
    "tests/rendered-html.test.mjs": "969c4a6a232f9a62707c94cb67a418aea15bfecd",
    "tests/seevplus.test.ts": "07f1d32312cbd5f97c96ab2998a5aa5e9e84c025",
    "tests/tooling-glob.test.mjs": "dd453061a87de6b8e8469a7d9dd5a97a962d9caf",
    "tests/vps-runtime-packaging.test.mjs": "e280c7dd5b08639a64643fc3eeeeb9f51706a45e",
    "vendor/README.md": "25c88308f0eb356ff1e1a9d390879910ce384739",
    "vendor/eslint-plugin-next/BECORE-PROVENANCE.json": "ead4bc5a6b6d78ba3dc52f6c46183e85162cbf5c",
    "vendor/eslint-plugin-next/LICENSE": "5948ee9bd0de5064423688a2967ab3111c2658ed",
    "vendor/eslint-plugin-next/README.md": "8daceafdd86646b0e128291ae9d8715abb8455d4",
    "vendor/eslint-plugin-next/dist/index.d.ts": "1a5cf5c133e410c7c971773b09cf607c0c21181a",
    "vendor/eslint-plugin-next/dist/index.js": "43f23e94acb482573729da47d6483435f9148790",
    "vendor/eslint-plugin-next/dist/rules/google-font-display.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/google-font-display.js": "340a72229970050d2beafff07d4c40a21af5bf78",
    "vendor/eslint-plugin-next/dist/rules/google-font-preconnect.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/google-font-preconnect.js": "45bb27299f7f46b6a3020b18edc143732d71361d",
    "vendor/eslint-plugin-next/dist/rules/inline-script-id.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/inline-script-id.js": "f18388dd55694bc577b28ee38836daac6c25beff",
    "vendor/eslint-plugin-next/dist/rules/next-script-for-ga.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/next-script-for-ga.js": "42e6be9d98f98727aee94e65137f73eb56790e91",
    "vendor/eslint-plugin-next/dist/rules/no-assign-module-variable.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-assign-module-variable.js": "832af471fa7e8d2aa77870037f883de0f2d4739f",
    "vendor/eslint-plugin-next/dist/rules/no-async-client-component.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-async-client-component.js": "c3e7912ca2b1273854ebd6d2877e48c89328b1be",
    "vendor/eslint-plugin-next/dist/rules/no-before-interactive-script-outside-document.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-before-interactive-script-outside-document.js": "ec25e1ba0ab02308372c150f828a24c2f5e37bed",
    "vendor/eslint-plugin-next/dist/rules/no-css-tags.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-css-tags.js": "a8a65de3c3dca99c08dc3689dc2d9a0b4bcb5457",
    "vendor/eslint-plugin-next/dist/rules/no-document-import-in-page.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-document-import-in-page.js": "f0c30ea619b34fa2bba01fb9bb87a4e8e21958d3",
    "vendor/eslint-plugin-next/dist/rules/no-duplicate-head.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-duplicate-head.js": "059498a31b48e40738bc2c49793d9297adfb5829",
    "vendor/eslint-plugin-next/dist/rules/no-head-element.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-head-element.js": "da9dc8af59e27327a46e3453900ee3f652378106",
    "vendor/eslint-plugin-next/dist/rules/no-head-import-in-document.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-head-import-in-document.js": "3d7403b725791e3c30334494ecb164a0144cbfa8",
    "vendor/eslint-plugin-next/dist/rules/no-html-link-for-pages.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-html-link-for-pages.js": "521a0d9f72117dfa317f12a8b9bea3727bf85cc8",
    "vendor/eslint-plugin-next/dist/rules/no-img-element.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-img-element.js": "59390e79cf8662af0f33dff48b45e0b83166d5aa",
    "vendor/eslint-plugin-next/dist/rules/no-location-assign-relative-destination.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-location-assign-relative-destination.js": "6d66c02f76301a6c80025573d3d6e8911fe2f848",
    "vendor/eslint-plugin-next/dist/rules/no-page-custom-font.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-page-custom-font.js": "8fee398e99e9554cd7da208d7d59cdd0d7db7811",
    "vendor/eslint-plugin-next/dist/rules/no-script-component-in-head.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-script-component-in-head.js": "60129ccc9882ec38053b6b85124a012fe5e218bc",
    "vendor/eslint-plugin-next/dist/rules/no-styled-jsx-in-document.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-styled-jsx-in-document.js": "00b944bb8a8072c12031308a00c3c1ed6f29837b",
    "vendor/eslint-plugin-next/dist/rules/no-sync-scripts.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-sync-scripts.js": "4f0bad5ac84b7a1ff94cdfbfacca5b02cbf33f29",
    "vendor/eslint-plugin-next/dist/rules/no-title-in-document-head.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-title-in-document-head.js": "b766e9b2eeff85d31a4526f69fb0dc1a7e4d7a66",
    "vendor/eslint-plugin-next/dist/rules/no-typos.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-typos.js": "0eded8e676814d57529c895f248f799f9970455f",
    "vendor/eslint-plugin-next/dist/rules/no-unwanted-polyfillio.d.ts": "fe15a8f7f5f821cf3d98e14da3e801905d01e8bb",
    "vendor/eslint-plugin-next/dist/rules/no-unwanted-polyfillio.js": "a69b998ad3085759cea9d7856a4e19530c181a4e",
    "vendor/eslint-plugin-next/dist/utils/define-rule.d.ts": "5b86095100e40b5423ee7cac8f0699061d74a37e",
    "vendor/eslint-plugin-next/dist/utils/define-rule.js": "19b376203c38d05ff1488ef8e4a0144395bdacd6",
    "vendor/eslint-plugin-next/dist/utils/get-root-dirs.d.ts": "870f30593029d190d0f2f62eb55714fe30c2d347",
    "vendor/eslint-plugin-next/dist/utils/get-root-dirs.js": "b42bbc67aa65b22318aeab3038c4e7e91f04622e",
    "vendor/eslint-plugin-next/dist/utils/node-attributes.d.ts": "fe7bae2e8f03584b6813e693010b524f338fc6ae",
    "vendor/eslint-plugin-next/dist/utils/node-attributes.js": "b1f1e6778583c2953cda4185f9754a1cd61ad9aa",
    "vendor/eslint-plugin-next/dist/utils/url.d.ts": "66c9e29743294c340a4bf6b78b53e1a1770bc629",
    "vendor/eslint-plugin-next/dist/utils/url.js": "d1cf29604c4606085e68495ba6d8b1b289fe4506",
    "vendor/eslint-plugin-next/package.json": "35af124dbddd097052d62c1627b50847466e10e0",
    "vendor/tooling-glob/adapter-factory.cjs": "1b25c4dede88f65b2bbe90e97ccc40dc1c75330f",
    "vendor/tooling-glob/index.cjs": "b52c1fe44d40b6f182db46bce87121034b04cb7a",
    "vendor/tooling-glob/package.json": "74fc954227e19a0ba259b063805c798a4092b07c",
    "vendor/vite-plugin-dynamic-import/BECORE-PROVENANCE.json": "0c25dc58edae8342fd91e6195130f01be5e790ed",
    "vendor/vite-plugin-dynamic-import/LICENSE": "d86fcc01951d83a3755fa116a2948b20bfcd06c5",
    "vendor/vite-plugin-dynamic-import/README.md": "d7924deef8e094f19afd6f05c646a6db902f7707",
    "vendor/vite-plugin-dynamic-import/README.zh-CN.md": "6d54dd0646c0a8ea48731e6ba9b3b0f9a4115e71",
    "vendor/vite-plugin-dynamic-import/dist/dynamic-import-to-glob.d.ts": "2b8426f32237884754d5664b40766077758ad639",
    "vendor/vite-plugin-dynamic-import/dist/index.d.ts": "f4be1ccce3bce882aaabdc329c5050e8eefd844b",
    "vendor/vite-plugin-dynamic-import/dist/index.js": "3886f9b34b30facc74c1869fddcc2e715dca45a6",
    "vendor/vite-plugin-dynamic-import/dist/index.mjs": "d13ea6382c6e9761a21801c27a12c86784997624",
    "vendor/vite-plugin-dynamic-import/dist/resolve.d.ts": "341f016c3f4275ac7d8f9d2dcc4a1c77384d78ea",
    "vendor/vite-plugin-dynamic-import/dist/types.d.ts": "a67b7c67f5fcb8e8070ca5e13512fabb31932599",
    "vendor/vite-plugin-dynamic-import/dist/utils.d.ts": "2a077c9dd869dfc676281b226933a24e90d59c44",
    "vendor/vite-plugin-dynamic-import/package.json": "f58737d07a2ba5b613d350921a3d44b519669d35",
    "playwright.seev.config.ts": "1eeacbb76fc58a3d9aa6d1566e1c8870ad2484e5",
    "scripts/prepare-seev-browser-fixture.mjs": "46dfe0aa8f609bc810e128ec006d1c3f3a3c9442",
    "tests/e2e/checkout-quantity.spec.ts": "63118dc45063fdc9d214d1c677846fa47dde0c22",
}
# One exact workspace release; historical application pins remain unchanged.
# The published snapshot is application evidence, never its own control anchor.
WORKSPACE_RELEASE_BASELINE = "379be609c49e8994dbd6b5bf5883c9be733369b1"
WORKSPACE_BASE_TREE = "f02fe2f1b013af5c0ac873e4d9af2eddb47e636a"
WORKSPACE_APP_SNAPSHOT = "b0b1b4534584ab74b20c6923cf1e77bf189fa94d"
WORKSPACE_APP_TREE = "1f2533264b8e48d440ee6bbeeb3c503652e1f659"
WORKSPACE_PACKAGE_BLOBS = ("91d44944a682f992880c44785d7b14eda9204c18",
                           "ee7d351bd660b932e9870b6d542da4426386eca5")
WORKSPACE_LOCK_BLOB = "47a4eaca5743b768598462d8b66a2ef49a442b4e"
WORKSPACE_CONTROL_FILES = {"ops/vps/code-release.py", "ops/vps/test_code_release.py"}
WORKSPACE_MIGRATION_FILES = {
    "drizzle/0065_recoverable_event_archive.sql",
    "drizzle/0066_owner_event_notifications.sql",
}
WORKSPACE_APPLICATION_BLOBS = {
    "README.md": "ee8c4c39e0bda6627d6e223d735389c7c09cc3b8",
    "app/access-polish.css": "7bbd696c2ebe334da3a67b94c35fb9465a5d6224",
    "app/admin/account/page.tsx": "13b7dadef5035b32247428ea663bc1ddd7fad999",
    "app/admin/curation-desk.tsx": "5d126b05427503f25140aeae8c154155996dfc86",
    "app/admin/events/archived-event-deletion.tsx": "582f038594cbb4ede01c166d7ab814ac23198f84",
    "app/admin/events/event-archive.tsx": "6187b91f13045c291f522e05f7ebd309236fb8c3",
    "app/admin/events/event-cleanup.tsx": "63254af50fc3381bb1f52ec15556fac1edd4e744",
    "app/admin/events/event-operations.tsx": "9789d349e4d38692711d16bc1cb47d98155d92b8",
    "app/admin/operations/event-operations-hub.tsx": "d0683e7a9110ec1adca8d3d98b619852f3e2cfbe",
    "app/admin/operations/page.tsx": "07ed7b1c256376a696d2387f1417b5abe3a26feb",
    "app/admin/page.tsx": "8ea6bd9ea97a5e8aba1a5cecf1e147cb016162af",
    "app/announcement-composer.tsx": "0191df00ae288b769e2e764af8f11bba5fa389bc",
    "app/api/admin/accounts/route.ts": "82a912a9b82f2b305d91a038d027f31748ed06e8",
    "app/api/admin/campaigns/route.ts": "22346091e68f9592748e9dc4d893bec11ce117f7",
    "app/api/admin/events/archive/cleanup/route.ts": "08e4a4940ca0165af9ba312ef23dd57c748c814f",
    "app/api/admin/events/archive/deletion/route.ts": "a21f98ac70244c5a6e62a2166a58d4d2c9914610",
    "app/api/admin/events/archive/route.ts": "325c492f81f7df44e18d14451cd6e420a108506f",
    "app/api/admin/events/route.ts": "79a6ec6502966c51e3f0ae967336ec290939540c",
    "app/api/admin/operations/route.ts": "7a884be2befef67e94447aadab30865cdd3e4b7e",
    "app/api/admin/promoters/route.ts": "d2f795d704f06c720e1b9a2d223c2ee8768f4f12",
    "app/api/admin/rooms/route.ts": "aa6c19353815ef771319ca2313878067925fbded",
    "app/api/admin/submissions/route.ts": "d0c97047577d574cd75d9ca3f734495dd53d4fa9",
    "app/api/media/[id]/route.ts": "3deb1a3773b8dc1c8ebe9783923ee5df0954b9fa",
    "app/api/organizer/analytics/route.ts": "75203bf6aff0bc13488bf0d0155d33650f20ce2a",
    "app/api/organizer/assistant/events/route.ts": "857f205b2104e077ee50d79ccdb5d50ef5443001",
    "app/api/organizer/assistant/route.ts": "9f268a5ee56c891402988ee79592fc88d9c99bc6",
    "app/api/organizer/business/route.ts": "d6b9db136e59f27b0e6a8c95f1ee3c6e44b02c81",
    "app/api/organizer/notifications/subscription/route.ts": "00510d6ff34994a514871d8c7a3bc4892ff8b3d3",
    "app/api/organizer/workspace/route.ts": "91ce18864faed995274f8d41334fb19019e4a51e",
    "app/api/payments/initialize/route.ts": "c5f33c5322ee3213fe1231990dd896551447242f",
    "app/api/waitlist/route.ts": "8254e4244e4d3e9444db6b65b496eb09a93fc327",
    "app/events.ts": "88331e11bef5ae8f9417d65c6eb0a325850a517d",
    "app/help/help-centre.tsx": "f9b394985c7660b760e5f5628358ea1d128216c7",
    "app/operations-design.css": "389e146a6393036fe88d61130caea57cb9576951",
    "app/organizer/analytics/organizer-analytics.tsx": "f85e24f1fb9c1115de4c738c5ae1755a1198f14e",
    "app/organizer/workspace/host-rsvp-alerts.css": "f22597dd486810d0d8ae24ac5c1de6300d6f8362",
    "app/organizer/workspace/host-rsvp-alerts.tsx": "7747a4e3ac8e7dab8fb9cd7b8879c42b0fb8d7f2",
    "app/organizer/workspace/organizer-suite.tsx": "4dc74e21268f8d31b72efbac18cebe08c1962af1",
    "app/organizer/workspace/organizer-workspace.tsx": "b8d40a84d83d6d17507ac77b2d9f6756f4050dca",
    "app/organizer/workspace/suite-records.tsx": "6014ec26425de6f5e77413c5009eea13596c4daf",
    "app/organizer/workspace/suite.css": "0b44251a102b84f004114efc58e223529a13f289",
    "app/phone-announcement-composer.tsx": "12c95fee7dd4f459b681388bb260fcb292c1051b",
    "app/room-features.css": "11bda156d6b7884535417e3a6cac6427763f842b",
    "app/room/[slug]/room-client.tsx": "ba6d41b70521ecb638edd19518f19e40656b4a53",
    "db/schema.ts": "5acd9cb94f4a57e7c7665af311065544318e1b1b",
    "docs/operations/host-rsvp-push.md": "6a3cb719719ae5c24eb088f5a8e861da804fcc8c",
    "lib/admin-session.ts": "2cbf5e145a7a24d27dbc70419f8daaddb72ef611",
    "lib/event-archive.ts": "f497f6c4e03e0e0ce40dc0dffae2991dd829880f",
    "lib/event-removal.ts": "bf5d4a55f91c81e0392bf67eb36618ebe023a468",
    "lib/host-summary.ts": "4f60b4df73ce53d601fda743283425085c62927e",
    "lib/organizer-access.ts": "f7d980bb51c9a326c8f09bfec2e818803a7dc202",
    "lib/organizer-records.ts": "882f087425b5c0740eefd4cddcb651a9bdbe5c61",
    "lib/organizer-rsvp-push.ts": "7774bdd2061f47c18bd4c4f1f08ebd44622f7752",
    "lib/preview-events.ts": "aded66795d7e3e9712d29e5f3801b2d8bafb1d2b",
    "lib/registrations.ts": "8c0479748e3981ba238903f7fc5189a4263b71ad",
    "package.json": "ee7d351bd660b932e9870b6d542da4426386eca5",
    "styles/workspace.css": "f2e4451bd6226fa036e24acb5186bd4aa8b5f91f",
    "tests/app-navigation.test.mjs": "7a8789d4b74987df393cd8bdcd1795991a25b7a5",
    "tests/e2e/host-announcement-channels.spec.ts": "8b73b4d41049e9dfd482f46607fc8081467d09b3",
    "tests/e2e/host-rsvp-alerts.spec.ts": "92c2ffb99dd5607d54009ebc83b3f69e35eaf1cb",
    "tests/e2e/operations.spec.ts": "613880e1a8e42e7e045329dc7c20e8273859cdcd",
    "tests/e2e/room-features.spec.ts": "b49a9e1340a151bfaa94509a299513a181cd5060",
    "tests/e2e/room-host-messages.spec.ts": "6635518901d17a54e54f4b9c811c0779f14b02ab",
    "tests/e2e/room-identity.spec.ts": "da440a0e39dc06cef8d7c8b3695d16b6ca738a4e",
    "tests/event-archive.test.ts": "8786fdb9c6502760b748d5f89e08fc12afa301db",
    "tests/host-announcement-channel.test.ts": "424f1dab02f8aeecdfe2a7c0088e6cda0a457823",
    "tests/mobile-ui.test.mjs": "7be7869649ce4d5880c2cf51be54a5b3ce77a528",
    "tests/organizer-analytics.test.ts": "82719fc4b85051a92091823e8ed115fe085ae583",
    "tests/organizer-business.test.ts": "7d293efc50662bcb279a9c3e284d3923a8c0b0a5",
    "tests/organizer-finance-ui.test.mjs": "4f4699ac19b186e5eb5b75746224d78fd23b90dc",
    "tests/organizer-rsvp-push.test.ts": "cf56520260c6d5aa425251fcea629ca789f56c35",
    "tests/owner-notification-wiring.test.mjs": "99ff61ff4529fdcf794cc7c9848a361729f96869",
    "tests/payment-selection.test.ts": "1e63fdfed33240ad0d955e667717eccfe54327f5",
    "tests/registrations.test.ts": "6f4a156f28f301ad3dd7a1609d742c87104ab5ce",
    "tests/vps-bindings.mjs": "89a9d7d85e2839d7ccc35836b1e7378b56d331b3",
    "worker/the-room.ts": "f5849f1cd02093e6d752631b36267af336b31a14",
}

# One exact Yorke host-brand increment from the current reviewed live release.
# S includes screenshot-only preview tooling, not publication approval. Its
# application evidence can never select or supply its own trusted controls C.
YORKE_RELEASE_BASELINE = "c2058fb39bb6d9a93ef622aad08b1e9e2d22488f"
YORKE_BASE_TREE = "c85475e968e1cecbd6637fe77710b032dee0ecbd"
YORKE_APP_SNAPSHOT = "0babbc74b0a8d2b931289441c73aa93b36e1e52c"
YORKE_APP_TREE = "28f678b6a2a7812d2d4c11240b04baace9a1ea48"
YORKE_PACKAGE_BLOBS = ("ee7d351bd660b932e9870b6d542da4426386eca5",
                       "e4f736b3204696fceab081989f1cdddfd5b1bc5e")
YORKE_LOCK_BLOB = "47a4eaca5743b768598462d8b66a2ef49a442b4e"
YORKE_CONTROL_FILES = {"ops/vps/code-release.py", "ops/vps/test_code_release.py"}
YORKE_MIGRATION_FILES = {"drizzle/0067_host_brand_identity.sql"}
YORKE_APPLICATION_BLOBS = {
    ".github/workflows/booking-consent-previews.yml": "b87e8c610416c82998849ee5e0eb04ea0ca0045f",
    "app/api/public/events/route.ts": "291dc36b1731e74597d3fb623a2dae663f822a7d",
    "app/event/[slug]/event-details.css": "2f4dc2c5702db50cbdd8ea1d4fb9bc1fe50880e4",
    "app/event/[slug]/event-screen.tsx": "262aa6aec3b6e1ce4330b518a394db59d26a36c2",
    "app/event/[slug]/page.tsx": "0d1abc7e826da826673c6a064695389d6f8cfe5c",
    "app/host-brand.css": "fc69403abd5958a420407e863cf7683cb21c00c4",
    "app/host-portrait.css": "5af605709e139d67e56b145b8122f3e7deec91d5",
    "app/host-portrait.tsx": "72f4e6dd3314e058d571b1029e3a0313bd9927ab",
    "app/hosts/[slug]/page.tsx": "4390e2525c64968d22c8e738021293d6fb9e4655",
    "app/hosts/hosts.css": "1108b1c9f4a8e65813b547ed9b77f978eeac283f",
    "app/hosts/page.tsx": "fe7afa2f2b702f85673b92849da7938266dfaff4",
    "db/schema.ts": "530e44bb6c4145cd0daf7d1d90a900fbf1bddbc0",
    "docs/audits/yorke-host-brand-20261013.md": "abf170b3f090bbd88e178e9522f2e536798c3ff7",
    "lib/customer-screen.ts": "191a8e6f3b9a362f0319b647b61dbb53af137f76",
    "lib/event-experience.ts": "6453bd7faee040a030e925c40cb7dd0baed00409",
    "mobile/src/screen-catalogue.ts": "3b6c0195a091eb7912b4325c2f269e2dee107e02",
    "mobile/tests/host-brand-catalogue.test.ts": "80788c4ebe3bb4b6c9389256e225c49eb08f4f73",
    "package.json": "e4f736b3204696fceab081989f1cdddfd5b1bc5e",
    "public/hosts/the-yorke-way.svg": "d6eecbcae7eb241017e13f19b19e35290ce99c59",
    "scripts/package-host-brand-previews.mjs": "6160e04a05af0de48e925055c0f3dadd580ec8fc",
    "tests/e2e/host-brand-identity.spec.ts": "bc1871859fad35551c438df21d763e9f8dfb46d9",
    "tests/e2e/host-profile.spec.ts": "ba099658c2866802b436855819bcefd39f50074b",
    "tests/host-brand-identity.test.ts": "790c12145d885b6a869d68b7f000a7e408f4f90d",
    "tests/host-brand-migration.test.mjs": "20ced243776db46b865857ca9e9c97843d113afc",
    "tests/host-brand-preview-package.test.mjs": "515c1c87414fabaf287ab84c61f4cba8ed0ff7b6",
    "tests/host-brand-rendering.test.mjs": "67bc345faa8eeed83486243fe16df088ced9b045",
    "tests/staff-owner-integrity.test.ts": "c4848f22880124500be8627497fc5df223bcb5d2",
}

# One readiness release from live L, preserving the independently merged
# advisory base A. Only final S carries the four reviewed readiness outputs;
# neither A nor S can supply its own new release controls C.
RSVP_READINESS_LIVE_BASELINE = "d257f41b669a542de0eebbe09993e7efa8dd5074"
RSVP_READINESS_LIVE_TREE = "a4446b0a2d2fc6a03e5196fb9b3a2d90f72a5d66"
RSVP_READINESS_ADVISORY_BASE = "0f82e136c8005d910f0aeb44b6f355176fc254f6"
RSVP_READINESS_ADVISORY_TREE = "c805f0626b55e069e45b22e2420e4f0d463c945e"
RSVP_READINESS_APP_SNAPSHOT = "d43243e28d06000465b30175dd947a4a22ce4ba0"
RSVP_READINESS_APP_TREE = "b30272ddb69e5e1a9ee694bb7f8bab4c47eb541a"
RSVP_READINESS_PACKAGE_BLOBS = ("e4f736b3204696fceab081989f1cdddfd5b1bc5e",
                                "eccb3af63298d7642c1ea974d7e8f18da9563507")
RSVP_READINESS_LOCK_BLOB = "47a4eaca5743b768598462d8b66a2ef49a442b4e"
RSVP_READINESS_CONTROL_FILES = {"ops/vps/code-release.py", "ops/vps/test_code_release.py"}
RSVP_READINESS_ADVISORY_BLOBS = {
    ".github/workflows/candidate-parallel-checks.yml": "313182fc21841d8a059be596c7c31e0a0b179a33",
    "docs/reliability/parallel-candidate-benchmark.md": "c7706b3ffea9fbd2c73a435cc516e3d8c3bde289",
    "docs/reliability/release-timing.md": "4f2bfabd835257370f55b50fa03bb272127436fa",
    "ops/vps/candidate_build.py": "5820b026f9747961081fc3e8b8e5531bf546621a",
    "ops/vps/test_candidate_build.py": "332079c682451af3c3e1ac36feef0129d1975b29",
    "ops/vps/test_code_release.py": "3a00def2029213f4a54493ebc1b17559a218735e",
    "scripts/release-timing.py": "27f76adcc0ef2ad71b9e9696eb050ff643232d28",
    "tests/test_candidate_parallel_workflow.py": "26f56b2aca434e930718cb75db3a4a9863131411",
    "tests/test_release_timing.py": "874dc439367e2600fc764ba0d26e8fb3c93b37dd",
}
RSVP_READINESS_APPLICATION_BLOBS = {
    "app/registration-form.tsx": "392be6a7594bbc18b5be5f992b29801d21dc20d5",
    "package.json": "eccb3af63298d7642c1ea974d7e8f18da9563507",
    "tests/e2e/guest-clarity.spec.ts": "1e370c029f3134b90d8decb11a128e31823b791c",
    "tests/registration-readiness.test.mjs": "4d26acd0b4acec36e724edc0a0eb7dc793d16552",
}

# Finite, application-identical parallel-admission rollout: B -> C -> P.
# C changes the complete 14-path control family. P adds only the reserved test;
# its 13 non-control outputs are literal reviewed blobs, never candidate claims.
PARALLEL_RELEASE_BASELINE = "45ae58430aea3bad312a8244432078a4ffde59f8"
PARALLEL_RELEASE_BASE_TREE = "5c24c7eb3e0b7add6c04226bdbab33fea1b7846f"
PARALLEL_CONTROL_FILES = {"ops/vps/code-release.py", "ops/vps/test_code_release.py"}
PARALLEL_PROMOTION_FILE = "ops/vps/test_parallel_source_family.py"
PARALLEL_OUTPUT_BLOBS = {
    '.github/workflows/candidate-parallel-checks.yml': '81bad0f7a602c579fc14c961aa8e26e32f75767d',
    '.github/workflows/tickets-code-release.yml': '9c5ca1129fe7e97215b3d895060a4f01256473bf',
    '.github/workflows/tickets-release-operator-checks.yml': '019ec9b3ac73bec979d3ab62725a3d1208ca765f',
    'docs/reliability/parallel-candidate-benchmark.md': 'ae0f6fa386d882a649bfcaa7a6e57349c08f3d0e',
    'ops/vps/candidate_build.py': '502b3f8cddc2038113498824e430620eb1b55d0f',
    'ops/vps/test_candidate_build.py': 'a9920c4d21804074d4ab176c541247787b46639f',
    'ops/vps/parallel_candidate.py': '08e44556ad630ee5227463b74bce990f943d939f',
    'ops/vps/test_parallel_candidate.py': '3af28a1b01a08c19a97155229f6e0b5efc592fc0',
    'ops/vps/parallel_candidate_control.py': '1000acb20a4e8b3a0d9c5771ea5269db006805a4',
    'ops/vps/test_parallel_candidate_control.py': '6ddbd74138168c8538406920d9fda7432ce67f49',
    'ops/vps/test_parallel_admission.py': '35b8fb438193184f8e1654d44981f6c3564d0ca0',
    'ops/vps/test_parallel_source_family.py': '54ac92e721b51dda03bca69862816fa78d1c0737',
    'tests/test_candidate_parallel_workflow.py': '7fea55bc9d99e558d3c0cc0099cbc027e9423bb2',
}
PARALLEL_OUTPUT_MODES = {name: "100644" for name in PARALLEL_OUTPUT_BLOBS}
PARALLEL_MODULES = ("public_runtime_guard", "runtime_release", "candidate_build",
                    "parallel_candidate", "parallel_candidate_control")
RETRY_PARALLEL_MODULES = (*PARALLEL_MODULES, "parallel_candidate_retry", "parallel_candidate_retry_control")


# Bounded CINCO guest receipt release. Preserve the exact merged operational
# baseline; only six reviewed application/test files may change after controls.
CINCO_RELEASE_BASELINE = '45ae58430aea3bad312a8244432078a4ffde59f8'
CINCO_RELEASE_BASE_TREE = '5c24c7eb3e0b7add6c04226bdbab33fea1b7846f'
CINCO_ADVISORY_BASE = '8d156f081749bbd2a01d1ac6a7d3510c65ce8e22'
CINCO_ADVISORY_TREE = '8051670d6fc5cc1468b276e4a19104f4df5a9446'
CINCO_CONTROL_FILES = {"ops/vps/code-release.py", "ops/vps/test_code_release.py"}
CINCO_ADVISORY_BLOBS = {'.github/workflows/candidate-parallel-checks.yml': '81bad0f7a602c579fc14c961aa8e26e32f75767d', '.github/workflows/puro-exceso-listing.yml': '8bf87a0ee41e69c44b10b092fd2f7b238b301af0', '.github/workflows/puro-exceso-publish.yml': '285efaf42ccbb5caf50673b08e6751a8733b2117', '.github/workflows/tickets-code-release.yml': '9c5ca1129fe7e97215b3d895060a4f01256473bf', '.github/workflows/tickets-release-operator-checks.yml': '019ec9b3ac73bec979d3ab62725a3d1208ca765f', 'docs/reliability/parallel-candidate-benchmark.md': 'ae0f6fa386d882a649bfcaa7a6e57349c08f3d0e', 'ops/handover/puro_exceso/activate.sha256': 'e378ea429c22d4fe465246f53aa44cdb0f41a9c5', 'ops/handover/puro_exceso/apply.py': 'e4d4f2ddacf5b4ab41aaed934a830af19a74c574', 'ops/handover/puro_exceso/event_insert.py': '25d640e70488bb7ea7be014876c27caf50a7a951', 'ops/handover/puro_exceso/flyer.jpeg.b64': '63563463aa0fd7a62e9490449f44420d48328604', 'ops/handover/puro_exceso/inspect.py': 'da1d66b3a6d833d43d9ad1675dbd3cec16a57af0', 'ops/handover/puro_exceso/test_event_insert.py': 'e7219b9b15312c9e1dbb1cd685156ee691cee050', 'ops/handover/puro_exceso/test_inspect.py': '27ae56c68f2aea1b5020a99cdcda3ee95a8798d5', 'ops/handover/puro_exceso/verify_public.py': 'd3abfefb3bc9e24398c1bc31b7c74b3c89d9f6cb', 'ops/vps/candidate_build.py': '502b3f8cddc2038113498824e430620eb1b55d0f', 'ops/vps/parallel_candidate.py': '08e44556ad630ee5227463b74bce990f943d939f', 'ops/vps/parallel_candidate_control.py': '1000acb20a4e8b3a0d9c5771ea5269db006805a4', 'ops/vps/test_candidate_build.py': 'a9920c4d21804074d4ab176c541247787b46639f', 'ops/vps/test_parallel_admission.py': '35b8fb438193184f8e1654d44981f6c3564d0ca0', 'ops/vps/test_parallel_candidate.py': '3af28a1b01a08c19a97155229f6e0b5efc592fc0', 'ops/vps/test_parallel_candidate_control.py': '6ddbd74138168c8538406920d9fda7432ce67f49', 'ops/vps/test_parallel_source_family.py': '54ac92e721b51dda03bca69862816fa78d1c0737', 'tests/test_candidate_parallel_workflow.py': '7fea55bc9d99e558d3c0cc0099cbc027e9423bb2'}
CINCO_APPLICATION_BLOBS = {'lib/confirmation-delivery.ts': '02f9381c8bd379a9cce1238c2f985c004bcb482b', 'lib/registrations.ts': 'fda1d288ff3ff29db196c23995926731745d12c0', 'tests/confirmation-delivery.test.ts': 'd8f9770625793d2d09362fc8113ea4e8b990864c', 'tests/registrations.test.ts': '6b7308756973d59a002d956c64da91d7269687f6', 'lib/customer-email.ts': '5a6d69d69cfdb9925ed0b5b669b28d433020d655', 'tests/customer-email-rendering.test.mjs': '1459d87a8769b347e7a9338950b0f9534636b4a5'}

# Finite recovery increment from the active receipt release. The operational
# baseline adds only these two workflows; independently merged controls then
# admit the complete reviewed application patch, with no runtime/schema drift.
CINCO_RECOVERY_RELEASE_BASELINE = '04bbe9691a00ca48cfb974ab0b87b743d9c3aab8'
CINCO_RECOVERY_RELEASE_BASE_TREE = '2d621ad85ed87045fcfbee99b01dfe3e223cdf65'
CINCO_RECOVERY_ADVISORY_BASE = 'ac54f594c5dd5b965d4431cef54f11e2803d2f4e'
CINCO_RECOVERY_ADVISORY_TREE = '02a7d3241bf32b3d19dd14ddd640596956fccfc9'
CINCO_RECOVERY_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
CINCO_RECOVERY_ADVISORY_BLOBS = {
    '.github/workflows/cinco-confirmation-release-20261019.yml': 'a946f4dbae8b24b375bf0dc58d6d3e72bce127d9',
    '.github/workflows/puro-approval-readonly-20261019.yml': '7b912b15ab04dd603dee86c0cc8f6d1c1ef754f3',
}
CINCO_RECOVERY_APPLICATION_BLOBS = {'app/api/customer/recovery/claim/route.ts': '78688e0fa697e793b523f599d61228aa9070a62b',
 'app/api/customer/registrations/route.ts': 'e52ee01e6594afe0a2a29997bda9007402fdb469',
 'app/my-nights/[slug]/night-hub.tsx': 'b8382ce3ff8a590c5b95c4a598ef241220ab204a',
 'app/my-nights/my-nights-client.tsx': '3bf1ca4484332cd2c73a1ff525483b10ea368782',
 'app/my-registrations.tsx': 'd243098e507fed942f343ede82f5ff74dfc8e741',
 'app/registration-form.tsx': '3377c892e301dd8c8ab79a1b0b25bd29b148631d',
 'app/room/[slug]/room-client.tsx': '71f3cabf44acfc2739ebad29c046c4d565287935',
 'app/tickets/ticket-wallet.tsx': '690cdf42d8730fe6206e92f84a9ec8e6ffeac0c6',
 'package.json': '5b9f6d868730b315d471696625ed879fd9a9dd48',
 'tests/e2e/discovery-pass-access.spec.ts': '96c88875c6ec2e99e0b0a6b4aca280ca66851731',
 'tests/e2e/operations.spec.ts': 'ec95702c13e6e2e9c3b5c10a4683827ae6b4373e',
 'tests/e2e/registration.spec.ts': 'a5c89bf3d3431f707c6a4d6bd34d96130c98aa77',
 'tests/my-nights-refresh.test.mjs': 'ca13ed25d6fa3758acb359b207b6b70b1dda4093',
 'tests/registration-readiness.test.mjs': 'cb932ef4ebdec0504b77ba613f9a81d2de739cd3',
 'tests/registrations.test.ts': '0b5bb42566da2ab729bb43311cfd9a67eea5ddb8',
 'tests/ticket-recovery.test.ts': '19887989e8eaf6a1f3d4d9b24efecdfdbad263d8'}
CINCO_RECOVERY_PACKAGE_BASE_BLOB = 'eccb3af63298d7642c1ea974d7e8f18da9563507'
CINCO_RECOVERY_LOCK_BLOB = '47a4eaca5743b768598462d8b66a2ef49a442b4e'


# Exact Flashes/RSVP increment. C adds only the independently reviewed controls
# and the pinned root/mobile Vite security patches; P adds only six UI/test files.
# No workflow, audit exception, runtime, schema or permission change is admitted.
FLASHES_RELEASE_BASELINE = 'f242907bb73b4f9f157451a9199dd66d237dbaf6'
FLASHES_RELEASE_BASE_TREE = '8f8bd4c0bf4b93f51627f172162ff6216388ea60'
FLASHES_ADVISORY_BASE = '87463bd06d05ea6aa6495582afcdd0ac725c1d53'
FLASHES_ADVISORY_TREE = '93ab0cf9444c59102fe2d25f90beb56f835dfcec'
FLASHES_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
FLASHES_ADVISORY_BLOBS = {
    '.github/workflows/puro-access-readonly-20261020.yml': '34f5a3d5304f4066cbbc65c463c45e6636bb8c05',
    '.github/workflows/puro-access-release-20261019.yml': '764e866a7abc8f9fc05df3cdc2e4a87e7ffe8075',
    '.github/workflows/puro-delivery-readonly-20261020.yml': '86a3a28856f4b709fbe4a0d62272f3e13529f245',
}
FLASHES_APPLICATION_BLOBS = {'app/event/[slug]/event-details.css': '09936e76a884d9fd0d07a094c837a47ffbd1e36d',
 'app/room-features.css': '2b152ff8f704c23113ceab7c80d917e16f64e807',
 'app/room/[slug]/flash-capture-mark.tsx': '6b481b22accbdf3cb89d76023efc9523a6dc0e78',
 'app/room/[slug]/flashes-panel.tsx': 'ccd28f0222b0ef7161c708d84e513d1d0cd3812e',
 'tests/e2e/registration.spec.ts': '74a408047f4b6c16abe036f14e1758b87140bbe8',
 'tests/e2e/room-features.spec.ts': 'f9e895a6422d1f33ffc4b13094f5f0ed2406a4f0'}
FLASHES_SECURITY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'package-lock.json': '3fa4bfae990eac872f88c72d30a51c995c35574d',
 'package.json': 'a3db62441e7b0c8676dc1a166b913004af92eedd'}
FLASHES_PACKAGE_BASE_BLOBS = {'mobile/package-lock.json': 'ebae7283d0906a9cb42b374b78a90986e7fcdcac',
 'mobile/package.json': '7cf2bf6a970f54c88c631b0ba39872c8ad4f03e6',
 'package-lock.json': '47a4eaca5743b768598462d8b66a2ef49a442b4e',
 'package.json': '5b9f6d868730b315d471696625ed879fd9a9dd48'}


# Exact navigation/arrival increment: independent controls C, then the complete
# reviewed application snapshot P. C includes only the pinned root Vitest patch;
# P adds only the reviewed feature/test changes. Workflows and schema stay fixed.
NAVIGATION_RELEASE_BASELINE = '5ddf0bc9186626d8325f72f216f5bf1e730ad189'
NAVIGATION_RELEASE_BASE_TREE = '5b91ad4592fcf5dcb9882e86e338f0a58f26a4a2'
NAVIGATION_APP_SNAPSHOT = '616d536ceda4ab1cab88aa178c97f2bb06c432b5'
NAVIGATION_APP_TREE = '5abd9b8d3dbae73e2d6770552fc1a50c6f10e89f'
NAVIGATION_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
NAVIGATION_APPLICATION_INPUTS = {'app/api/customer/room-updates/route.ts': None,
 'app/api/rooms/[slug]/access/route.ts': '86de698f93b4068ebe45e7e2d66966f2e5a58ba2',
 'app/api/rooms/[slug]/updates/read/route.ts': None,
 'app/brand-arrival.css': None,
 'app/brand-arrival.tsx': None,
 'app/customer-dock.tsx': '18a4264821dd0af9700f88edc046a109ef458ab0',
 'app/iphone-interface.css': '3dd3b6b529819123cbc6fa9e71f48a95b193cb1d',
 'app/layout.tsx': 'e2b08c91b28ba40311d18723796d9c7e035db2ae',
 'app/mobile-navigation.tsx': 'cc9e7844b263a473f590b749de26c9c4d91d0773',
 'app/notification-bell.tsx': '103a2e0025719179c6ff292425b0ca9cffde3986',
 'app/notifications/notification-panel.tsx': 'a65b1b6d3dc00a1d0cb377c1a9c47e4951887009',
 'app/room-overlay.tsx': '97d273e63be52e8154925512524d25062237d69b',
 'app/room-shortcut.css': None,
 'app/room/[slug]/room-client.tsx': '71f3cabf44acfc2739ebad29c046c4d565287935',
 'app/tickets/ticket-wallet.tsx': '690cdf42d8730fe6206e92f84a9ec8e6ffeac0c6',
 'app/use-header-panel.ts': '24a3e6e3fb54ed67b28c348d77f1b92e60310448',
 'app/use-room-updates.ts': None,
 'app/use-top-panel-position.ts': None,
 'docs/design/brand-arrival.md': None,
 'docs/mobile/iphone-interface.md': 'e4fc69981cf054614ec72e7915c67df4a47b4528',
 'lib/attendee-auth.ts': '99a70a6d78fd3c0d8a7d4839de00bafd0bd3dd80',
 'lib/brand-arrival.ts': None,
 'lib/room-update-summary.ts': None,
 'lib/room-updates.ts': None,
 'lib/top-panel-position.ts': None,
 'package.json': 'a3db62441e7b0c8676dc1a166b913004af92eedd',
 'tests/brand-arrival.test.mjs': None,
 'tests/e2e/brand-arrival.spec.ts': None,
 'tests/e2e/customer-feedback.spec.ts': '28c355219aa8a55e51b429072bff8b031fc3f62e',
 'tests/e2e/menu-option-a.spec.ts': None,
 'tests/e2e/mobile-app-behavior.spec.ts': 'adbcc5000de0965671bb529af1835d595b4be1e2',
 'tests/e2e/room-shortcut.spec.ts': None,
 'tests/header-panel-focus.test.mjs': 'c8b2e33c326812fd6d68574e1f047512de00de51',
 'tests/menu-option-a.test.mjs': None,
 'tests/mobile-ui.test.mjs': '7be7869649ce4d5880c2cf51be54a5b3ce77a528',
 'tests/room-update-client.test.mjs': None,
 'tests/room-updates.test.ts': None,
 'tests/top-panel-position.test.ts': None}
NAVIGATION_APPLICATION_BLOBS = {'app/api/customer/room-updates/route.ts': 'f2431a97449c47728f29d7812b094aa9fca705f4',
 'app/api/rooms/[slug]/access/route.ts': '122acf520ef0bbd023163792ffdf9aaf2df0858b',
 'app/api/rooms/[slug]/updates/read/route.ts': '22bfa3dccd8141ef89e58d5a16ba52eb43c2308c',
 'app/brand-arrival.css': 'f92c1856c052d3357e8f230e806caae426705c92',
 'app/brand-arrival.tsx': '50281d16be1aefe130edc24118957381bafa3611',
 'app/customer-dock.tsx': '28ad0341bf1f15dfbcc7d630475ae18296c971be',
 'app/iphone-interface.css': '7cf1f56c8429ab4e66d983474b29a49e5b6e40a8',
 'app/layout.tsx': '349f0cbabcd8020bb178bc66ff96c3a271eda1ed',
 'app/mobile-navigation.tsx': '5450c96b389640d6cba47f20557fe991a3a8358b',
 'app/notification-bell.tsx': 'f64fd65812006bd450554709c5ad02158c060862',
 'app/notifications/notification-panel.tsx': '1263d504e9479e7d9e4ef808751dc538ff5aac7e',
 'app/room-overlay.tsx': 'a0885b8e14160eaa95534f43a408b563bd0bada9',
 'app/room-shortcut.css': '1973e6455afeae3a70640cff9cc52a6a1fadbff5',
 'app/room/[slug]/room-client.tsx': '9901bd498c867272f16701a43e32ff5287b4e14a',
 'app/tickets/ticket-wallet.tsx': 'f0cdd0b6e698c79b09704485fc92bd62d0f44be7',
 'app/use-header-panel.ts': '4f63d87e17dc785b18843b8191434331b2a1dbce',
 'app/use-room-updates.ts': '47f84a50890035f3eaf1dfede9d71a995a563249',
 'app/use-top-panel-position.ts': 'c198f8df3646a1a8191986459d26441ea55c10d9',
 'docs/design/brand-arrival.md': 'f6e4bb364421ad7288c7346f47d596be6b86530a',
 'docs/mobile/iphone-interface.md': '52d28270de3d8125da31dbe70762fd5a38c1fa35',
 'lib/attendee-auth.ts': '00c9e1e869a3b36cca533ba23524a005fe684c9d',
 'lib/brand-arrival.ts': '145955101e3f847d41b25bfb7d9193838e01db14',
 'lib/room-update-summary.ts': 'b10912adc58b9b155090c004c130a5ce9d84f4e0',
 'lib/room-updates.ts': 'cf4b3fccf25f1d280fef807c8c88fc3c51badbf3',
 'lib/top-panel-position.ts': '240d1ff8a1d212abba2fdbd48ffcafffbabba6df',
 'package.json': '53d1f8f8d2a69e12757a854b52cdc1d5cb4a1a46',
 'tests/brand-arrival.test.mjs': '451ef141ba4b14bcbc087541aa2a2aeee7c40071',
 'tests/e2e/brand-arrival.spec.ts': '69073eea8110e3783e7a5dd51a2986ff8433fecc',
 'tests/e2e/customer-feedback.spec.ts': '6738acad48bac13f9dbaa683c05fecfba44a2210',
 'tests/e2e/menu-option-a.spec.ts': 'bd6d6db6da4be435b73b960d6a664e08dda8144b',
 'tests/e2e/mobile-app-behavior.spec.ts': 'b0b336ee944c09b938815660cb70dc58578b7568',
 'tests/e2e/room-shortcut.spec.ts': 'dce5aece13dc9ef638777f7a05668f02aab9f59b',
 'tests/header-panel-focus.test.mjs': '9a922b8ab93d24fd85324cd773a6aa691d8e7e1e',
 'tests/menu-option-a.test.mjs': 'd9ea4553aa579a03d4bb401201f773de89db96ac',
 'tests/mobile-ui.test.mjs': '405c23b32bd288b47540194f18ead1fd23e60a3b',
 'tests/room-update-client.test.mjs': 'b999cae000af0d70eccb814b659b57b03872cf15',
 'tests/room-updates.test.ts': 'f189f11b585879ab5195f9dba8d704f26fa16761',
 'tests/top-panel-position.test.ts': '85b1447323e1cea78abf5c321f1314336d1e4553'}
NAVIGATION_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92'}
NAVIGATION_PREREQUISITE_INPUTS = {'package-lock.json': '3fa4bfae990eac872f88c72d30a51c995c35574d',
 'package.json': 'a3db62441e7b0c8676dc1a166b913004af92eedd'}
NAVIGATION_PREREQUISITE_BLOBS = {'package-lock.json': 'bad17d8e69775f8077bda31df27cb27ace0c7918',
 'package.json': 'd60595d1d10f8e3bb88c3d88fec658dce0a36be1'}
NAVIGATION_TEST_SCRIPT_APPENDS = {
    'test:repo': ' tests/room-update-client.test.mjs',
    'test:ui': ' tests/header-panel-focus.test.mjs tests/menu-option-a.test.mjs tests/brand-arrival.test.mjs',
}


# Exact post-navigation filters and bounded Room/test-budget maintenance.
# C changes only two controls; P retains the complete independently reviewed S.
# No dependency, workflow, schema, audit-policy or permission change is allowed.
FILTERS_ROOM_RELEASE_BASELINE = '31cf526ad86b678c5193b405d0ce2420238f9586'
FILTERS_ROOM_RELEASE_BASE_TREE = '5fda675b1d23d065ad93dad7a38cca0e5c0ecd5f'
FILTERS_ROOM_APP_SNAPSHOT = '1aeea7662ec5b979463cf21282b70c92190694b8'
FILTERS_ROOM_APP_TREE = 'dddd0cb54a8b2261f44b6928e3aa6ae8f4e7da43'
FILTERS_ROOM_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
FILTERS_ROOM_APPLICATION_INPUTS = {'app/customer-dock.tsx': '28ad0341bf1f15dfbcc7d630475ae18296c971be',
 'app/registration-form.tsx': '3377c892e301dd8c8ab79a1b0b25bd29b148631d',
 'app/room-features.css': '2b152ff8f704c23113ceab7c80d917e16f64e807',
 'app/room/[slug]/flash-camera.tsx': '4a2d15fd48c0ed3d254c439f3658ad158e3a065f',
 'app/room/[slug]/flash-look-picker.tsx': None,
 'app/room/[slug]/flash-viewer.tsx': 'f2961ec4eab16d6d182921a50d4a6174141b745a',
 'app/room/[slug]/room-client.tsx': '9901bd498c867272f16701a43e32ff5287b4e14a',
 'app/use-room-updates.ts': '47f84a50890035f3eaf1dfede9d71a995a563249',
 'docs/design/flashes-cinematic-filters.md': None,
 'lib/flash-photo-filters.ts': None,
 'package.json': '53d1f8f8d2a69e12757a854b52cdc1d5cb4a1a46',
 'scripts/preview-flash-filters.mjs': None,
 'tests/e2e/flash-camera.spec.ts': None,
 'tests/e2e/public-journey.spec.ts': '3a1b562918d91cfd0882684a47d1c8537996c81d',
 'tests/e2e/room-features.spec.ts': 'f9e895a6422d1f33ffc4b13094f5f0ed2406a4f0',
 'tests/e2e/room-shortcut.spec.ts': 'dce5aece13dc9ef638777f7a05668f02aab9f59b',
 'tests/flash-camera-state.test.mjs': None,
 'tests/flash-photo-filters.test.mjs': None,
 'tests/room-lifecycle.test.mjs': None}
FILTERS_ROOM_APPLICATION_BLOBS = {'app/customer-dock.tsx': '674b40073b4f21d5621a1719b2f48c668f64e264',
 'app/registration-form.tsx': '555271f87033e08e64575a35f0041855d3ad8e41',
 'app/room-features.css': '3dcef6b137313e40b0aedbd4237065f21ff92ec1',
 'app/room/[slug]/flash-camera.tsx': 'b5a156b3b75674f9cd71eec5ea3ec0c505428b92',
 'app/room/[slug]/flash-look-picker.tsx': 'f4ffc8b16b1378b71dc7f09b0265a925a1216139',
 'app/room/[slug]/flash-viewer.tsx': 'e140bfc51dfcf2d719c556e4dfcb19d148b8588e',
 'app/room/[slug]/room-client.tsx': '7553467949f07e199c85439dc129e785fdfa4184',
 'app/use-room-updates.ts': 'a10c53fc340aafe186132eaefe3968c570b8a08a',
 'docs/design/flashes-cinematic-filters.md': 'ded1d86ae0aee075341032e9aee3ea269637cb66',
 'lib/flash-photo-filters.ts': '8392734c6593ec495f92705f2f8572218093f9e8',
 'package.json': '9ecd5cbf859c38a7b4768cfaa0d1ca7c7f33ea36',
 'scripts/preview-flash-filters.mjs': '2352b1b4db62637a1323e700958fdb6e44d84a64',
 'tests/e2e/flash-camera.spec.ts': '8fccee112fb70d58fc1d5618314bfff05b4d98ca',
 'tests/e2e/public-journey.spec.ts': '36953eca91c0188a7db5d41c2d76f687fab383cf',
 'tests/e2e/room-features.spec.ts': '79c1dc9aefdbf88348beeb476ed258f7dc5b349c',
 'tests/e2e/room-shortcut.spec.ts': '7be29aba38e78c939e10364e010ac342e62e2694',
 'tests/flash-camera-state.test.mjs': '14fe34f80f08e810837facb9406da3b5c6bd66fc',
 'tests/flash-photo-filters.test.mjs': 'c4e4daa843aeaf63f02e5ab72939eeab6f3a541b',
 'tests/room-lifecycle.test.mjs': 'b197a89b4907d8e8282f5b984213842295e6bc60'}
FILTERS_ROOM_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'package-lock.json': 'bad17d8e69775f8077bda31df27cb27ace0c7918'}
FILTERS_ROOM_TEST_SCRIPT_APPENDS = {'test:repo': ' tests/room-lifecycle.test.mjs',
 'test:ui': ' tests/flash-photo-filters.test.mjs tests/flash-camera-state.test.mjs'}


# Exact M-based recovery readiness and candidate-only synthetic camera audit scope.
# Independent C changes only the two controls; P retains the published source S.
# No package, dependency, workflow, runtime, audit-policy or migration change.
RECOVERY_AUDIT_RELEASE_BASELINE = '712fa5d10b353f847533003e09cc64ec9ebba1bb'
RECOVERY_AUDIT_RELEASE_BASE_TREE = '192517ff2e9fa612e3c939e54bf5658f46d06584'
RECOVERY_AUDIT_APP_SNAPSHOT = '81e016eb1f3e54e7e2083574069cf0a43d8f569b'
RECOVERY_AUDIT_APP_TREE = '4e74fde95272012126f119d5ee9d67f51867335e'
RECOVERY_AUDIT_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
RECOVERY_AUDIT_APPLICATION_INPUTS = {'app/my-nights/my-nights-client.tsx': '3bf1ca4484332cd2c73a1ff525483b10ea368782',
 'tests/browser-audit-harness.test.mjs': 'a422c372910c600870a5f072dc146fe16e553a40',
 'tests/e2e/discovery-pass-access.spec.ts': '96c88875c6ec2e99e0b0a6b4aca280ca66851731',
 'tests/e2e/flash-camera.spec.ts': '8fccee112fb70d58fc1d5618314bfff05b4d98ca',
 'tests/my-nights-refresh.test.mjs': 'ca13ed25d6fa3758acb359b207b6b70b1dda4093'}
RECOVERY_AUDIT_APPLICATION_BLOBS = {'app/my-nights/my-nights-client.tsx': '34e5f4ab5dcda3ba059cd2fcbd7f6810e00380cd',
 'tests/browser-audit-harness.test.mjs': 'bc1e79e0916c2bfc2fd57a98e92aa12c55879304',
 'tests/e2e/discovery-pass-access.spec.ts': 'bf34b4773c5acb26d1ed903e1ea014824f305ad8',
 'tests/e2e/flash-camera.spec.ts': 'ff86b09b19e6e255ca39cc451e3d0e50dcf5b217',
 'tests/my-nights-refresh.test.mjs': 'e80ed4a4bd86c20e996980f7d7d57de55557f957'}
RECOVERY_AUDIT_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'package-lock.json': 'bad17d8e69775f8077bda31df27cb27ace0c7918',
 'package.json': '9ecd5cbf859c38a7b4768cfaa0d1ca7c7f33ea36',
 'runtime/vps/package.json': 'e37de887cb29595c07fa90025cb314e978222baa'}


# Exact website-listing exclusion, header menu, PWA resilience and Next.js patch.
# Independent C contains only the controls and exact Next.js security prerequisite.
# Root package/lock inputs and outputs are pinned; test registrations remain S/P-only.
# Other dependencies, workflows, audit policy, access, runtime and migrations stay fixed.
INTEGRATED_EXPERIENCE_RELEASE_BASELINE = '4c5f395b75837725beb990e27261e3ad367c1314'
INTEGRATED_EXPERIENCE_RELEASE_BASE_TREE = 'e3c30e6a0cadfac282f6f8e5c793ac18e8a83c08'
INTEGRATED_EXPERIENCE_APP_SNAPSHOT = 'c5e5db52a593cb436a71f9af268e436a968fe615'
INTEGRATED_EXPERIENCE_APP_TREE = '58dfb1750d7dd6e4488cf4cc39eea056b407a866'
INTEGRATED_EXPERIENCE_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
INTEGRATED_EXPERIENCE_APPLICATION_INPUTS = {'app/events/page.tsx': '72e2811199aa4c96f073d5b116e474f91d5e4e9a',
 'app/global-error.tsx': None,
 'app/header-origin-menu.css': None,
 'app/hosts/[slug]/page.tsx': '4390e2525c64968d22c8e738021293d6fb9e4655',
 'app/mobile-app-frame.tsx': '33559c6475f4b025e821b33c13d55a5b062391e9',
 'app/mobile-navigation.tsx': '5450c96b389640d6cba47f20557fe991a3a8358b',
 'app/page.tsx': 'db81c6b2d430006a0d1b323ee7a1be31a4576cf6',
 'app/pwa-registration.tsx': '13dc55885d8bf4ad4520fe2850c66918621fcbac',
 'app/room/[slug]/room-client.tsx': '7553467949f07e199c85439dc129e785fdfa4184',
 'app/sitemap.ts': 'b7c91ad4ec237f179dccfddfb4af8b1465dce362',
 'app/use-header-panel.ts': '4f63d87e17dc785b18843b8191434331b2a1dbce',
 'docs/audits/pwa-resume-2026-10-23.md': None,
 'lib/mobile-viewport.ts': None,
 'lib/room-viewport.ts': None,
 'lib/website-event-listings.ts': None,
 'package.json': '9ecd5cbf859c38a7b4768cfaa0d1ca7c7f33ea36',
 'scripts/capture-iphone-layouts.mjs': '4abbb15794097eed900e009c2af956e06b96c340',
 'scripts/iphone-layout-parity.mjs': None,
 'styles/customer.css': 'c6d3cc402fcb37287444c9ac75777424ceeac891',
 'tests/e2e/customer-feedback.spec.ts': '6738acad48bac13f9dbaa683c05fecfba44a2210',
 'tests/e2e/discovery-pass-access.spec.ts': 'bf34b4773c5acb26d1ed903e1ea014824f305ad8',
 'tests/e2e/event-details.spec.ts': '76775953efa8ef1a4358e6a25acdf26a53c14736',
 'tests/e2e/host-profile.spec.ts': 'ba099658c2866802b436855819bcefd39f50074b',
 'tests/e2e/menu-option-a.spec.ts': 'bd6d6db6da4be435b73b960d6a664e08dda8144b',
 'tests/e2e/mobile-app-behavior.spec.ts': 'b0b336ee944c09b938815660cb70dc58578b7568',
 'tests/e2e/operations.spec.ts': 'ec95702c13e6e2e9c3b5c10a4683827ae6b4373e',
 'tests/e2e/public-journey.spec.ts': '36953eca91c0188a7db5d41c2d76f687fab383cf',
 'tests/e2e/published-catalogue.spec.ts': '7578c37a441e06ce10b0b87fa2cb4c412dee4684',
 'tests/e2e/pwa-resume.spec.ts': None,
 'tests/e2e/website-event-unlisting.spec.ts': None,
 'tests/header-origin-menu.test.mjs': None,
 'tests/iphone-layout-parity.test.mjs': None,
 'tests/menu-option-a.test.mjs': 'd9ea4553aa579a03d4bb401201f773de89db96ac',
 'tests/mobile-ui.test.mjs': '405c23b32bd288b47540194f18ead1fd23e60a3b',
 'tests/pwa-resume.test.mjs': None,
 'tests/repository-boundaries.test.mjs': 'cf49012d4db8fef0273603b3ffbadd5a422341cd',
 'tests/scanner-browser-lifecycle.test.mjs': None,
 'tests/website-event-listings.test.ts': None}
INTEGRATED_EXPERIENCE_APPLICATION_BLOBS = {'app/events/page.tsx': 'fba48076da86f381c27339db7ba290bf1f12e835',
 'app/global-error.tsx': 'd1a4b2d25ff1d796ffdc967ba874ad1011cfa328',
 'app/header-origin-menu.css': '87b9c852ac8d693de75724cb4f1cca33cb8dbdaa',
 'app/hosts/[slug]/page.tsx': 'cd9a1372f923ff8b9542ea8cda12dae0662206a5',
 'app/mobile-app-frame.tsx': 'a17c531970c755c6dc646b6791e59328db822fc5',
 'app/mobile-navigation.tsx': '51fb72c23f0788fdaa7ee46bf11ed034fce31c79',
 'app/page.tsx': '483383be20e94ba007b3fd86e694962dab167dc4',
 'app/pwa-registration.tsx': 'd97ac772787aebfd0a59ac2fd752394cd14302d2',
 'app/room/[slug]/room-client.tsx': '8ac1b0535e85abdca999598cd30dac01c7d949d7',
 'app/sitemap.ts': '2f6dd2eb4ca539eec380631d26c4d8a94bb75287',
 'app/use-header-panel.ts': '6052f5c275f5142c40bb06e1c55f94ceae25a9ed',
 'docs/audits/pwa-resume-2026-10-23.md': 'd65eab1b2df293a2cb5f69cde7ae802e107cc28c',
 'lib/mobile-viewport.ts': '20a3a8aefd7ee3f8c5f2dd4cd0e7da7575282a43',
 'lib/room-viewport.ts': 'ee7f3a7b89cc01686e9398e29964bae6f92d0a0b',
 'lib/website-event-listings.ts': '77a182916880cb4eaeebdc7d87288f84834b8feb',
 'package.json': '543f7f006d606f32f5435c83b519078894ae7b76',
 'scripts/capture-iphone-layouts.mjs': '6bb4390faa95f367e2488607cdbbea4e05381898',
 'scripts/iphone-layout-parity.mjs': '89bc6d47d69a31bf40b15790c39c9e471cdd21ca',
 'styles/customer.css': '91c84bbd74df2347bbcb8615fb670e29a59b8462',
 'tests/e2e/customer-feedback.spec.ts': '5e9a39d1219a690bbb6cac622012caccb6062559',
 'tests/e2e/discovery-pass-access.spec.ts': 'bfd80a5f2af6d6027e0f1fd98eb8030247b5d56c',
 'tests/e2e/event-details.spec.ts': '53b643a49ae9a38c7f41f9c3f1b854e664fd4351',
 'tests/e2e/host-profile.spec.ts': 'b863f3c3b1a48b1068134cd6b6348ce454568201',
 'tests/e2e/menu-option-a.spec.ts': '4655f6594d23c6120eec9e1f1c43ece41fc1bd2c',
 'tests/e2e/mobile-app-behavior.spec.ts': 'bb0d0f3a8374fe3d5ff3dd107dc5d9f28205671c',
 'tests/e2e/operations.spec.ts': '50521b165992c13d101766bec8f3f4180b2c93a3',
 'tests/e2e/public-journey.spec.ts': '6cdf7e9c9fd330f9875ff44bce66b76664dbde71',
 'tests/e2e/published-catalogue.spec.ts': '0b8a0929b7579fb520f4013399321ad97637f421',
 'tests/e2e/pwa-resume.spec.ts': '74f4b68fe56a7536304076df257767e43f4581f3',
 'tests/e2e/website-event-unlisting.spec.ts': 'b7e184c5ef3d48a75917ce88a0fae0c20da4ba49',
 'tests/header-origin-menu.test.mjs': '4178145113c4f712e5d17604f676103475a0cb24',
 'tests/iphone-layout-parity.test.mjs': '0bb1922382e905816d1753b98db9c2f6c346d664',
 'tests/menu-option-a.test.mjs': '9f74f310f31efb87debb3d787067bed85b6931ac',
 'tests/mobile-ui.test.mjs': 'f09ae5135a867cc229f787c2fd61214a9006b165',
 'tests/pwa-resume.test.mjs': 'f569c8ee490617bdf16e560c0a58708210826238',
 'tests/repository-boundaries.test.mjs': 'fbc88aa7561fd6e748213101a9e11567e64cc85f',
 'tests/scanner-browser-lifecycle.test.mjs': '1e7cd580b87a716a178c5dd1dcbb9fbbc47be25e',
 'tests/website-event-listings.test.ts': 'c83a089e54a58a7461766158fc9ad7f9ac617500'}
INTEGRATED_EXPERIENCE_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'runtime/vps/package.json': 'e37de887cb29595c07fa90025cb314e978222baa'}

INTEGRATED_EXPERIENCE_PREREQUISITE_INPUTS = {'.github/workflows/tickets-release-operator-checks.yml': '019ec9b3ac73bec979d3ab62725a3d1208ca765f',
 'package-lock.json': 'bad17d8e69775f8077bda31df27cb27ace0c7918',
 'package.json': '9ecd5cbf859c38a7b4768cfaa0d1ca7c7f33ea36'}
INTEGRATED_EXPERIENCE_PREREQUISITE_BLOBS = {'.github/workflows/tickets-release-operator-checks.yml': '33a7e8cc3e38dc6f58f10113dd12f1c7c3042ce1',
 'package-lock.json': '57e8fa844c6cc48fbbd8bfd766789970a494635f',
 'package.json': '86cd5ca4e37d67db7bc652e0c2fe58cf57e73def'}

HOST_RSVP_PUSH_PATH = "drizzle/0063_host_rsvp_push.sql"
RECOVERABLE_ARCHIVE_PATH = "drizzle/0065_recoverable_event_archive.sql"
OWNER_NOTIFICATIONS_PATH = "drizzle/0066_owner_event_notifications.sql"
HOST_BRAND_IDENTITY_PATH = "drizzle/0067_host_brand_identity.sql"
WORKSPACE_SCHEMA_PATHS = (RECOVERABLE_ARCHIVE_PATH, OWNER_NOTIFICATIONS_PATH)
# The two outbox tables and three indexes from the exact admitted 0063 schema.
# Neither these objects nor their existing rows may change when replacing its
# two capture triggers. No historical deliveries are inserted by this release.
OWNER_NOTIFICATION_PREREQUISITES = {
    "organizer_push_subscriptions", "organizer_push_account",
    "organizer_rsvp_push_deliveries", "organizer_rsvp_push_device", "organizer_rsvp_push_pending",
}
OWNER_NOTIFICATION_PREREQUISITES_SHA256 = "3c72c8eae3da1a730338f35f9ea5980a13ab1b5576c4c1e378c8b49996de2527"
STAFF_OWNER_GUARD_PATH = "drizzle/0060_staff_owner_integrity.sql"
HOST_VERIFICATION_PATH = "drizzle/0059_kofi_bills_verified_host.sql"
PINK_EDITION_PATH = "drizzle/0062_guest_list_confirmed_october_25.sql"
PINK_EDITION_ASSETS = {
    "/events/on-the-guest-list-20261025.webp": "339f178efb30268411b30ccc418a28d8b210262e7fd76552ded804fe23c2c43d",
    "/events/on-the-guest-list-20261025-email.jpg": "ee0a8c9450ec9ebf58c03667f8fec1c848feb65f263a3865068ef17318a4e64b",
}
# Confirmed in the immutable pre-failure backup and generated from the original
# handover writerGuardStatements(['hosts']). Never remove or disable these guards.
HOST_WRITER_GUARDS = {
    "_bct_guard_hosts_delete": "444b3676092af1ff98b1385bf801469f846cd7453f8b8fb4cda2b45bdc3c9a11",
    "_bct_guard_hosts_insert": "d1735171feb3d6a70de76224d2ad2c8417ce5a64e03e271a406fefba695c4571",
    "_bct_guard_hosts_update": "993741626e1e5f828e1dd1c681fed62e180645e837e0bcf95fa709bdbd7285ce",
}
HOST_WRITER_CONTROL_SCHEMA = "612caa86b3f0bf636dab09beb9c9bdd8b3fa042cc7ed5917dce0fef9c849f591"
# Migration-plan entries only, not source-admission grants. Adding these to
# REVIEWED_MIGRATIONS would also allow their paths in existing release families.
# The prerequisite hashes describe the existing table DDL from 0072 and 0058.
TABLE_PAYMENT_CHARGES_SCHEMA = "4f4016e6f8bd5aaaf269057dcd84cb9085f86392f24b0fd3225d2bcdf4ce9ddd"
TABLE_PAYMENT_MIGRATIONS = {
    "drizzle/0074_seev_table_completion_proofs.sql": {
        "blob": "48c59137306d9b7fe46b6d5c72d001032e7fc6c3",
        "sha256": "63366df5554bef23eb974e6dae71f85d6762ebfda7a26d02452f7fe914ab495b",
        "schemaSha256": "41d69bc4055f969821664be517e8363869d8524cc57ff30549a3f51ec9068812",
        "tables": ["seev_table_completion_proofs"],
        "indexes": {},
        "triggers": {},
        "prerequisites": {"installment_charges": TABLE_PAYMENT_CHARGES_SCHEMA},
    },
    "drizzle/0075_installment_review_refunds.sql": {
        "blob": "2161cbdec7a40cbd4c7ba324a73661118a026f11",
        "sha256": "e54e7bc7e0e16a5669e2d291e905ef6c8382587de2a868e4888d994fc2e5d4f4",
        "schemaSha256": "26ea3d27980ca69cd734335c8104a83cf9189da9814771d448485e1956ca9da6",
        "tables": ["installment_review_refunds"],
        "indexes": {
            "installment_review_refund_charge": "installment_review_refunds",
            "installment_review_refund_reference": "installment_review_refunds",
        },
        "triggers": {
            "installment_review_refund_hold": "installment_charges",
            "installment_review_refund_order_duplicate": "provider_operation_records",
        },
        "prerequisites": {
            "installment_charges": TABLE_PAYMENT_CHARGES_SCHEMA,
            "provider_operation_records": "5176b009bebf07cf69e8bfe79685b4f773760bb77ac86529785ebffdd6e635f9",
        },
    },
}
REVIEWED_MIGRATIONS = {
    'drizzle/0072_installment_ledger.sql': {'blob': 'd71c4dd8be6d91118fd2d7cdb50d49d6bff603e8', 'sha256': '165497e7d4f697831fded76931844db59881b3d7af1ef7a89b93888eb0610fbb', 'schemaSha256': '10108367eb200fb039923c674ecea2c0dfed2749ddcfd8cce28fd4a30bcb7da1', 'tables': ['installment_charges', 'installment_checkout_sessions', 'installment_plans']},
    'drizzle/0073_event_installment_settings.sql': {'blob': '446bbe08564d413c848e86c746f60bfcc4fcebd6', 'sha256': '696090871f23aa6ce05cb4dc3878e9da06f0517c9cb0fad22b4699c8420238b9', 'schemaSha256': 'a18608ba532fcc99c04d49e186f3591adbaab1689d907bebabfe08e79c734039', 'tables': ['event_installment_settings']},

    'drizzle/0071_yorkeway_owner_push.sql': {'blob': 'bcf9b06657a8c546e59cc87de51c63204cdca920', 'sha256': '532c87fb7dfc9112f00be309aafa9238c3991e7ab002c7d648b309b6d6175803', 'schemaSha256': '82a5a374798a76a283d4b47a7579f937df57c969f753cc590d2f6cc2aaf71ab5', 'tables': ['yorkeway_owner_push_deliveries']},
    'drizzle/0070_yorkeway_early_access.sql': {'blob': '812f1a2ad2f8e58f725d32757c6a0aba524972f5', 'sha256': 'd2342cf62ce76df40c3750c9ecc10041b93f6c9b24d8f9861708fc306c954e04', 'schemaSha256': '1d8bb11bbb8e0eb2eb0b9807632b12db6ac82a92a90a4f4c30bf2015e4c786a0', 'tables': ['yorkeway_early_access']},
    'drizzle/0069_event_host_pass_invitations.sql': {'blob': '49994f90d3c9bf3bafaf7ba0f510e95323803885', 'sha256': '483bd1fe3d8966272469012c73cab6dbf06acfb335ac34cb0feee6dbeda71bda', 'schemaSha256': 'a2a2adbe30c602029fe2135c486046b706dacc57815f1f837f3bca860d26be3e', 'tables': ['event_host_pass_invitations']},
    'drizzle/0068_room_host_first_posts.sql': {'blob': '2754afa9baf9c823997986eddfb06a870579134e', 'sha256': '36df4f6d0080c64b92a37adecbff99e1968d1b03af4e370957dc8e49f602bcbf', 'schemaSha256': '54d86e75418768001f4e37dda81e36f58b85b1156d2675a4c53fd9f0d56c8cb3', 'tables': ['room_host_first_posts']},
    HOST_BRAND_IDENTITY_PATH: {
        "kind": "kofi-bills-brand-identity",
        "blob": "03341823c192635fdb84fa51cb56b7b742e84bd0",
        "sha256": "a6b7efb3ab1b76dc8d4ff3c91e7f017d47fa3feaeff2ce9145ecb1673744bdec",
        "beforeSchemaSha256": "c76fe019ff802163ec689af28f8c1bca103ea240eef41a4742be279fa3696c1c",
        "schemaSha256": "e1811ef41723fb899fc8ad95535725cee147db09d4195fd13dcd56852cbb430c",
    },
    RECOVERABLE_ARCHIVE_PATH: {
        "kind": "recoverable-event-archive",
        "blob": "28970c4f5b2dcd706357c60e1af9178201c57408",
        "sha256": "8c6781a96369ac46546df248416b9e670138cfaabf955e63b2e78d6692043cc9",
        "beforeSchemaSha256": "4bda7df653f889115f123decc2e1d85fed245fdf697e60aab0b2aa19931e7e07",
        "schemaSha256": "b9a877b17f682097be0b324321cf51c9afa737fd440c6ece2ddfa0a6576b2305",
        "objects": ["curated_event_archive_idx", "curated_event_records"],
    },
    OWNER_NOTIFICATIONS_PATH: {
        "kind": "owner-event-notifications",
        "blob": "e9842189f6b63dc72c90997773cb61edb34842b7",
        "sha256": "a23ddeeb8e4d4e8cad94246d6a807a9c4aba2037e427a0a2e7052f61e7396f25",
        "beforeSchemaSha256": "a4a54363400ac45a9ded3decc38f989194c1740239461e9dd336de9def056d63",
        "schemaSha256": "ecbaffb928eb8994cd254d749ef6f034d8d7c0dab82ef296459a89194832a5fb",
        "objects": ["organizer_rsvp_push_created", "organizer_rsvp_push_verified"],
    },
    "drizzle/0064_host_purchase_push.sql": {'blob': 'a0abdccd9551012b5759294db1cc32f83bf69240', 'sha256': '483a853e328a9217cd3195a9ea4bc86be3bd4eabce5bd5afe228b4b3737391cd', 'schemaSha256': 'b8b8ef20df80920fba1e0a45425aed53a907646bdc43a5bfc4ce19cf9b0e2d75', 'tables': ['organizer_purchase_push_deliveries']},
    HOST_RSVP_PUSH_PATH: {'blob': '77ab9cbf55b43609f3e478fb5ff8807d7927f02a', 'sha256': '916a7f508d43fbd97061df03db9f1745f5ffabf95de764772c9725e78be539ea', 'schemaSha256': 'a9f7a6cf47d5e95bedf5b971496c305177b75ed9cc783451e733962765bd69f8', 'tables': ['organizer_push_subscriptions', 'organizer_rsvp_push_deliveries'], 'triggers': {'organizer_rsvp_push_created': 'event_registrations', 'organizer_rsvp_push_verified': 'event_registrations'}},
    PINK_EDITION_PATH: {'kind': 'pink-edition-confirmed', 'blob': 'f6282183059583f9ac9254977e1cc36706c7f3ca', 'sha256': '338d89e27f255535a41f05b2a60c5eb6639f690218db61f38060b11c8c506df5'},
    "drizzle/0061_platform_announcement_consent.sql": {
            "blob": "3f0eea14b46ce9bdd7927a1049bfa23ac430f276",
            "sha256": "9bef21dd670e7a87c23e2388538e0ec83fb6fb083d3201df986c0ad13127fbd1",
            "schemaSha256": "0d270a49611676b6608d97aec0adea41a8245947afd861febe2306a10be9b0fd",
            "tables": [
                    "platform_announcement_choices",
                    "platform_announcement_subscriptions",
                    "platform_announcement_unsubscribe_tokens",
                    "platform_announcement_verifications"
            ]
    },
    STAFF_OWNER_GUARD_PATH: {
        "blob": "72a0d09ba331f2e8463782ef016ba16c50a5d471",
        "sha256": "0b790e43fdde094e465f88218fda35d222bbbba8b8f81aaa9e15eeb60737118a",
        "schemaSha256": "3b79658f26d1f08041f51ed864867798771dbb60cd8456699f3451da4f057f2b",
        "tables": [],
        "triggers": {
            "staff_last_active_owner_update_guard": "staff_accounts"
        }
    },
    "drizzle/0057_background_job_health.sql": {
        "blob": "d364b92ad1ab40981729f7fcd5cce862adc8138e",
        "sha256": "8cb7462bfbd7d6f4bdd4e1f8570486b392b8f22018986f6904d818d5e5687293",
        "schemaSha256": "4a8083c4b452cc9840acc9c7de7a7a21bd722044f1cec8429a45b19bcb9fed56",
        "tables": [
            "background_job_health"
        ]
    },
    "drizzle/0058_provider_operations_tracking.sql": {
        "blob": "0b14dbd4ced9acd9111a72dd6aceeb54aae492c4",
        "sha256": "6b26e900ab82b3bcdb2505e2271e83814b41903a31bf6f1cb86737bccfa6a151",
        "schemaSha256": "effd6b20bd1c75692334c6eef40132c784216ea8b7abaa67a140a6073de91c6a",
        "tables": [
            "provider_operation_records"
        ],
        "triggers": {
            "provider_refund_reservation_guard": "payment_refunds"
        }
    },
    HOST_VERIFICATION_PATH: {
        "kind": "kofi-bills-public-verification",
        "blob": "0f3409624ac689c4b0d3ef8cb1c21244283974a2",
        "sha256": "51791db6eb79061c8074c8ff96a0b225aecaca96e30ae21214c7711e7c40564d",
    },
}
BROWSERS = {"desktop-chromium", "mobile-chromium", "mobile-webkit"}
RUNTIME_VERIFY_STEPS = {
    "Verify installed audited dependencies",
    "Stage trusted audit verifier",
    "Verify exact source ancestry before executing checkout code",
    "Verify approved dependency audit",
    "Prepare verified runtime without development dependencies",
    "Publish verified public runtime release",
}
RUNTIME_HANDOFF_STEPS = {
    "Stage trusted audit verifier",
    "Verify exact source ancestry before executing checkout code",
    "Inspect current data and private connection readiness",
}
CANDIDATE_CORE_STEPS = {
    "Set up Python for existing verification scripts",
    "Verify installed audited dependencies",
    "Stage trusted audit verifier",
    "Check out exact candidate", "Set up Node.js", "Install locked dependencies",
    "Verify exact source ancestry before executing checkout code",
    "Verify prepared browsers for event-page verification",
    "Verify exact candidate source", "Audit dependencies", "Lint application",
    "Check application types", "Verify unit tests and rendered production build",
    "Check database schema", "Validate the deployable Worker without publishing",
    "Package verified browser build", "Verify candidate evidence transport",
}
CANDIDATE_BROWSER_STEPS = {
    "Verify and restore the exact candidate build",
    "Prepare isolated event fixtures", "Verify every browser journey before release",
    "Capture natural Room entry before the full browser suite",
    "Preserve natural Room entry evidence immediately",
    "Preserve required Operations visual evidence immediately",
    "Verify keyboard navigation focus without retries",
    "Verify optional SeevPlus checkout on desktop and mobile",
    "Verify opt-in USDC checkout without provider traffic",
    "Verify RSVP and interest registration on desktop and mobile",
    "Verify owner Operations workflows on desktop and mobile",
    "Verify host report fixture recovery without retries",
}


class ReleaseError(RuntimeError):
    """An intentionally non-secret operational failure."""


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "Duplicate JSON key rejected.")
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=pairs)
    except (ValueError, UnicodeError) as exc:
        raise ReleaseError("Invalid JSON document.") from exc


def digest_file(path):
    result = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def atomic_write(path, data, mode=0o600):
    """Replace rather than follow a link; fsync both file and containing directory."""
    path = Path(path)
    fd, temporary = tempfile.mkstemp(prefix=".code-release-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.lexists(temporary):
            os.unlink(temporary)


def write_json(path, value):
    atomic_write(path, (json.dumps(value, sort_keys=True) + "\n").encode())


def replace_link(path, target):
    fd, temporary = tempfile.mkstemp(prefix=".code-release-link-", dir=path.parent)
    os.close(fd)
    os.unlink(temporary)
    try:
        os.symlink(target, temporary)
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.lexists(temporary):
            os.unlink(temporary)


def configuration(raw):
    values = strict_json(raw)
    require(isinstance(values, dict) and all(isinstance(v, str) for v in values.values()),
            "Runtime configuration must be an object containing only strings.")
    return values


def enable_crypto_bytes(raw):
    return replace_configuration_value(raw, "SEEV_CRYPTO_ENABLED", "true")


def replace_configuration_value(raw, name, value):
    """Change only the selected JSON value's bytes; preserve all other bytes."""
    values = configuration(raw)
    text = raw.decode("utf-8")
    decoder = json.JSONDecoder()
    replacement = json.dumps(value)
    index = text.index("{") + 1
    while True:
        while text[index].isspace():
            index += 1
        if text[index] == "}":
            addition = ("," if values else "") + json.dumps(name) + ":" + replacement
            result = text[:index] + addition + text[index:]
            break
        key, index = decoder.raw_decode(text, index)
        while text[index].isspace():
            index += 1
        require(text[index] == ":", "Invalid configuration separator.")
        index += 1
        while text[index].isspace():
            index += 1
        start = index
        _, index = decoder.raw_decode(text, index)
        if key == name:
            result = text[:start] + replacement + text[index:]
            break
        while text[index].isspace():
            index += 1
        if text[index] == ",":
            index += 1
    expected = dict(values, **{name: value})
    require(configuration(result.encode()) == expected, "Configuration edit was not isolated.")
    return result.encode()


def first_host_account_from_stdin(stream):
    """Accept one bounded private UUID; never accept an account argument or echo it."""
    raw = stream.read(128)
    require(re.fullmatch(rb"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\n?", raw),
            "First host activation requires one private canonical account UUID on stdin.")
    return raw.rstrip(b"\n").decode("ascii")


def seev_webhook_secret_from_stdin(stream):
    raw = stream.read(128)
    require(re.fullmatch(rb"[A-Za-z0-9_-]{43}\n?", raw),
            "Seev webhook activation requires one private signing key on stdin.")
    return raw.rstrip(b"\n").decode("ascii")


def enable_first_host_bytes(raw, account_id):
    """Set only this reviewed scope, preserving every unrelated configuration byte."""
    require(isinstance(account_id, str)
            and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", account_id),
            "First host activation requires a private canonical account UUID.")
    values = configuration(raw)
    selected = {"ROOM_HOST_FIRST_POST_EVENT_SLUG": "puro-exceso-20261024",
                "ROOM_HOST_FIRST_POST_HOST_ACCOUNT_ID": account_id,
                "ROOM_HOST_FIRST_POST_ENABLED": "1"}
    require(values.get("ROOM_HOST_FIRST_POST_ENABLED") in (None, "0", "false", "1")
            and all(values.get(key) in (None, value) for key, value in selected.items()
                    if key != "ROOM_HOST_FIRST_POST_ENABLED")
            and (values.get("ROOM_HOST_FIRST_POST_ENABLED") != "1"
                 or all(values.get(key) == value for key, value in selected.items())),
            "Existing first-host configuration conflicts with the reviewed scope.")
    original = values
    text = raw.decode("utf-8")
    for selected_key, selected_value in selected.items():
        values = configuration(text.encode())
        decoder = json.JSONDecoder()
        index = text.index("{") + 1
        while True:
            while text[index].isspace(): index += 1
            if text[index] == "}":
                addition = ("," if values else "") + json.dumps(selected_key) + ":" + json.dumps(selected_value)
                text = text[:index] + addition + text[index:]
                break
            key, index = decoder.raw_decode(text, index)
            while text[index].isspace(): index += 1
            require(text[index] == ":", "Invalid configuration separator.")
            index += 1
            while text[index].isspace(): index += 1
            start = index
            _, index = decoder.raw_decode(text, index)
            if key == selected_key:
                text = text[:start] + json.dumps(selected_value) + text[index:]
                break
            while text[index].isspace(): index += 1
            if text[index] == ",": index += 1
    result = text.encode()
    require(configuration(result) == {**original, **selected}, "First host configuration edit was not isolated.")
    return result


def verify_first_host_target(database, account_id, uid, gid):
    """Validate the explicit protected target as the service user, without a data write."""
    require(isinstance(account_id, str)
            and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", account_id),
            "First host activation requires a private canonical account UUID.")
    database = Path(database)
    directory, info = database.parent.lstat(), database.lstat()
    require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == uid
            and stat.S_IMODE(directory.st_mode) == 0o700
            and stat.S_ISREG(info.st_mode) and info.st_uid == uid
            and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1,
            "First host activation requires the private canonical database.")
    for suffix in ("-wal", "-shm", "-journal"):
        sidecar = Path(str(database) + suffix)
        if os.path.lexists(sidecar):
            info = sidecar.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_nlink == 1
                    and not stat.S_IMODE(info.st_mode) & 0o077,
                    "First host activation found an unsafe database sidecar.")
    # Do not let root create SQLite WAL/SHM files owned by the wrong identity.
    child = os.fork()
    if child == 0:
        try:
            if os.geteuid() == 0: os.setgroups([])
            os.setgid(gid)
            os.setuid(uid)
            now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=10)) as connection:
                connection.execute("PRAGMA query_only=ON")
                deadline = time.monotonic() + 10
                connection.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
                rows = connection.execute("""SELECT 1 FROM staff_accounts s
                    JOIN staff_event_assignments assignment ON assignment.account_id=s.id
                    JOIN curated_event_records event ON event.slug=assignment.event_slug
                    JOIN event_hosts link ON link.event_slug=event.slug
                    JOIN hosts host ON host.id=link.host_id
                    WHERE s.id=? AND s.role='organizer' AND s.status='active' AND s.must_change_password=0
                      AND (s.locked_until IS NULL OR julianday(s.locked_until)<=julianday(?))
                      AND event.slug='puro-exceso-20261024' AND event.status='published'
                      AND event.schedule_status='confirmed' AND event.removed_at IS NULL AND event.archived_at IS NULL
                      AND event.event_state IN ('on_sale','sold_out','rescheduled')
                      AND julianday(event.ends_at)>julianday(?) AND julianday(event.ends_at)>julianday(event.starts_at)
                      AND host.id='host:kofi-bills' AND host.slug='kofi-bills' AND host.verification_status='verified'
                    LIMIT 2""", (account_id, now, now)).fetchall()
            os._exit(0 if rows == [(1,)] else 1)
        except BaseException:
            os._exit(1)
    try:
        _, status = os.waitpid(child, 0)
    except BaseException:
        try: os.kill(child, signal.SIGTERM)
        except ProcessLookupError: pass
        os.waitpid(child, 0)
        raise
    require(os.waitstatus_to_exitcode(status) == 0,
            "First host target is missing, ambiguous, revoked or outside the reviewed active event.")


def release_override(raw, previous, candidate):
    """Accept the known scanner unit shape and preserve its comments/formatting."""
    old, new = str(previous), str(candidate)
    expected = ["[Service]", "WorkingDirectory=" + old, "ExecStart=",
                "ExecStart=/usr/bin/flock --nonblock /var/lib/becore-tickets/instance.lock "
                + old + "/bin/node " + old + "/server.mjs"]
    try:
        text = raw.decode("utf-8")
    except UnicodeError as exc:
        raise ReleaseError("Unexpected scanner override encoding.") from exc
    directives = [line.strip() for line in text.splitlines()
                  if line.strip() and not line.lstrip().startswith(("#", ";"))]
    require(directives == expected and text.count(old) == 3,
            "Scanner override has unvetted directives or release paths.")
    return text.replace(old, new).encode()


def git_environment():
    # Candidate-controlled replacement refs, alternate repositories or config must
    # never influence immutable source, ancestry, mode or tree verification.
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
               GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    return env


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args], text=True,
                                   stderr=subprocess.DEVNULL, env=git_environment(), timeout=60).strip()


def verify_trusted_operator(source):
    """Keep activation bound to an independently selected, merged operator."""
    baseline = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(baseline) and SHA.fullmatch(source),
            "An immutable trusted baseline and source are required.")
    require(baseline != source, "Source cannot be its own trusted control baseline.")
    operator = Path(__file__).absolute()
    require(operator.is_file() and not operator.is_symlink(), "Trusted operator must be a regular file.")
    trusted_bytes = subprocess.check_output([
        "git", "--no-replace-objects", "show", baseline + ":ops/vps/code-release.py"
    ], stderr=subprocess.DEVNULL, env=git_environment(), timeout=60)
    require(operator.read_bytes() == trusted_bytes, "Operator bytes differ from the trusted baseline.")
    for descendant in ("origin/main", source):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", baseline, descendant],
                       check=True, env=git_environment(), timeout=60)


def verify_approved_source(source):
    baseline = os.environ.get("BECORE_TRUSTED_BASE", "")
    root = Path.cwd()
    path = "scripts/verify-audit-release-source.py"
    require(SHA.fullmatch(baseline), "Exact trusted audit baseline required.")
    entry = git("ls-tree", baseline, "--", path)
    require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(path), entry),
            "Approved source verifier must be a regular trusted blob.")
    raw = subprocess.check_output(["git", "--no-replace-objects", "show", baseline + ":" + path],
                                  env=git_environment(), timeout=60)
    with tempfile.TemporaryDirectory(prefix="tickets-approved-source-") as directory:
        script = Path(directory) / "verify-audit-release-source.py"
        script.write_bytes(raw)
        namespace = {"__name__": "trusted_audit_source", "__file__": str(script)}
        exec(compile(raw, str(script), "exec"), namespace)
        return namespace["verify_source"](root, baseline, source)


def verify_dependency_audit(directory, source):
    """Revalidate private raw evidence immediately before its host transfer."""
    directory = Path(directory)
    info = directory.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700, "Unsafe private audit directory.")
    records = {}
    for name in ("npm-audit.json", "npm-audit.stderr", "receipt.json", "preinstall-receipt.json"):
        path = directory / name
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid()
                and stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= 8 * 1024 ** 2,
                "Unsafe private audit evidence.")
        records[name] = path.read_bytes()
    receipt = strict_json(records["receipt.json"])
    anchor = os.environ.get("BECORE_PREINSTALL_RECEIPT_SHA256", "")
    require(DIGEST.fullmatch(anchor) and hashlib.sha256(records["preinstall-receipt.json"]).hexdigest() == anchor,
            "Pre-install audit receipt differs from its independently captured digest.")
    preinstall = strict_json(records["preinstall-receipt.json"])
    require(type(preinstall) is dict and preinstall.get("phase") == "preinstall-complete"
            and receipt == {**preinstall, "phase": "complete", "preinstallReceiptSha256": anchor},
            "Final audit receipt differs from the independently captured pre-install evidence.")
    baseline = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(set(receipt) == {"schema", "candidate", "trustedBaseline", "status", "phase", "npmExitCode",
                             "reportSha256", "stderrSha256", "capturedAt", "packageSha256", "lockSha256", "preinstallReceiptSha256"}
            and type(receipt["schema"]) is int and receipt["schema"] == 1 and receipt["candidate"] == source
            and receipt["preinstallReceiptSha256"] == anchor
            and receipt["packageSha256"] == digest_file(Path("package.json"))
            and receipt["lockSha256"] == digest_file(Path("package-lock.json"))
            and receipt["trustedBaseline"] == baseline and receipt["phase"] == "complete"
            and receipt["status"] in ("clean", "known-advisory-exception")
            and receipt["reportSha256"] == hashlib.sha256(records["npm-audit.json"]).hexdigest()
            and receipt["stderrSha256"] == hashlib.sha256(records["npm-audit.stderr"]).hexdigest(),
            "Audit receipt differs from its exact private raw evidence.")
    wrapper = Path(__file__).resolve().parents[2] / "scripts/audit-release-dependencies.py"
    raw = wrapper.read_bytes()
    expected = subprocess.check_output(["git", "--no-replace-objects", "show",
                                        baseline + ":scripts/audit-release-dependencies.py"],
                                       env=git_environment(), timeout=60)
    require(raw == expected and not wrapper.is_symlink(), "Audit validator is not the reviewed operator copy.")
    namespace = {"__name__": "trusted_audit_dependencies", "__file__": str(wrapper)}
    exec(compile(raw, str(wrapper), "exec"), namespace)
    result = namespace["evaluate_report"](Path.cwd(), baseline, source, records["npm-audit.json"],
                                          receipt["npmExitCode"], records["npm-audit.stderr"])
    require(result == receipt["status"], "Audit result changed during final verification.")
    return {"reportSha256": receipt["reportSha256"], "status": result,
            "npmExitCode": receipt["npmExitCode"], "size": len(records["npm-audit.json"])}


def verify_changed_modes(expected, source):
    """No implicit deletion, symlink, submodule or executable-mode permission."""
    raw = git("diff", "--raw", "--no-abbrev", "--no-renames", "-z", expected, source)
    if not raw:
        return
    parts = raw.split("\0")
    require(parts[-1] == "" and len(parts) % 2 == 1, "Malformed source change records.")
    for header, name in zip(parts[:-1:2], parts[1::2]):
        record = re.fullmatch(r":([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AM])", header)
        require(record is not None and bool(name), "Unreviewed source deletion or type change.")
        before_mode, after_mode, before_blob, _, status = record.groups()
        require(after_mode in {"100644", "100755"}, "Source must remain regular files.")
        if status == "A":
            require(before_mode == "000000" and before_blob == "0" * 40 and after_mode == "100644",
                    "New executable or nonregular source needs explicit review.")
        else:
            require(before_mode == after_mode, "Source file mode changed without review.")


def reviewed_yorke_application_blobs(expected, source):
    """Admit only reviewed S application bytes, with independently merged C."""
    require(git("rev-parse", expected + "^{tree}") == YORKE_BASE_TREE
            and git("rev-parse", YORKE_APP_SNAPSHOT + "^{tree}") == YORKE_APP_TREE
            and git("rev-list", "--parents", "-n", "1", YORKE_APP_SNAPSHOT)
            == YORKE_APP_SNAPSHOT + " " + expected,
            "Yorke snapshot or its exact baseline changed.")
    require(set(git("diff", "--name-only", expected, YORKE_APP_SNAPSHOT).splitlines())
            == set(YORKE_APPLICATION_BLOBS) | YORKE_MIGRATION_FILES,
            "Yorke snapshot differs from its complete reviewed inventory.")
    verify_trusted_operator(source)
    trusted = os.environ["BECORE_TRUSTED_BASE"]
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == YORKE_CONTROL_FILES,
            "Yorke trusted controls must change only the two reviewed control files.")
    verify_changed_modes(expected, trusted)
    require(set(git("diff", "--name-only", YORKE_APP_SNAPSHOT, source).splitlines())
            <= YORKE_CONTROL_FILES,
            "Yorke candidate differs from the exact application snapshot.")
    pins = {**REVIEWED_APPLICATION_BLOBS, **YORKE_APPLICATION_BLOBS}
    for name in sorted(YORKE_CONTROL_FILES):
        require(git("ls-tree", source, "--", name) == git("ls-tree", trusted, "--", name),
                "Yorke candidate controls differ from the trusted baseline.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The SQL path still needs its separate reviewed migration entry/validator.
    return pins


def reviewed_readiness_application_blobs(expected, source):
    """Bind live L, exact merged advisory A, snapshot S and independent C/P."""
    advisory = RSVP_READINESS_ADVISORY_BASE
    snapshot = RSVP_READINESS_APP_SNAPSHOT
    require(git("rev-parse", expected + "^{tree}") == RSVP_READINESS_LIVE_TREE
            and git("rev-parse", advisory + "^{tree}") == RSVP_READINESS_ADVISORY_TREE,
            "Readiness live or advisory baseline changed.")
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, advisory],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, advisory).splitlines())
            == set(RSVP_READINESS_ADVISORY_BLOBS),
            "Readiness advisory baseline differs from its complete reviewed inventory.")
    verify_changed_modes(expected, advisory)
    for name, blob in RSVP_READINESS_ADVISORY_BLOBS.items():
        require(git("rev-parse", advisory + ":" + name) == blob,
                "Readiness advisory baseline differs from reviewed source: " + name)
    require(git("rev-parse", snapshot + "^{tree}") == RSVP_READINESS_APP_TREE
            and git("rev-list", "--parents", "-n", "1", snapshot) == snapshot + " " + advisory,
            "Readiness snapshot must be the exact direct child of the advisory baseline.")
    require(set(git("diff", "--name-only", advisory, snapshot).splitlines())
            == set(RSVP_READINESS_APPLICATION_BLOBS),
            "Readiness snapshot differs from its complete reviewed inventory.")
    verify_trusted_operator(source)
    trusted = os.environ["BECORE_TRUSTED_BASE"]
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", advisory, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", advisory, trusted).splitlines())
            == RSVP_READINESS_CONTROL_FILES,
            "Readiness trusted controls must change only the two reviewed control files from advisory baseline.")
    verify_changed_modes(advisory, trusted)
    require(set(git("diff", "--name-only", snapshot, source).splitlines())
            <= RSVP_READINESS_CONTROL_FILES,
            "Readiness candidate differs from the exact application snapshot.")
    pins = {**REVIEWED_APPLICATION_BLOBS, **RSVP_READINESS_ADVISORY_BLOBS,
            **RSVP_READINESS_APPLICATION_BLOBS}
    for name in sorted(RSVP_READINESS_CONTROL_FILES):
        require(git("ls-tree", source, "--", name) == git("ls-tree", trusted, "--", name),
                "Readiness candidate controls differ from the trusted baseline.")
        # A's test blob is evidence of the independently merged advisory change.
        # P must instead carry the exact newly reviewed C test/control entries.
        pins[name] = git("rev-parse", trusted + ":" + name)
    return pins


def reviewed_parallel_application_blobs(expected, source):
    """Admit one complete B/C/P inventory; no application authority is added."""
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(expected == PARALLEL_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == PARALLEL_RELEASE_BASE_TREE,
            "Parallel release baseline differs from its exact reviewed tree.")
    require(SHA.fullmatch(trusted) and trusted not in (expected, source),
            "Parallel controls require an independent merged baseline.")
    verify_trusted_operator(source)
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, trusted],
                   check=True, env=git_environment(), timeout=60)
    all_files = set(PARALLEL_OUTPUT_BLOBS) | PARALLEL_CONTROL_FILES
    control_files = all_files - {PARALLEL_PROMOTION_FILE}
    require(len(PARALLEL_OUTPUT_BLOBS) == 13 and len(all_files) == 15
            and set(git("diff", "--name-only", expected, trusted).splitlines()) == control_files,
            "Parallel trusted controls differ from the complete 14-path inventory.")
    require(not git("ls-tree", trusted, "--", PARALLEL_PROMOTION_FILE)
            and set(git("diff", "--name-only", trusted, source).splitlines()) == {PARALLEL_PROMOTION_FILE}
            and set(git("diff", "--name-only", expected, source).splitlines()) == all_files,
            "Parallel promotion must add only the reserved test in the complete 15-path inventory.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    pins = dict(PARALLEL_OUTPUT_BLOBS)
    for name, blob in PARALLEL_OUTPUT_BLOBS.items():
        entry = PARALLEL_OUTPUT_MODES[name] + " blob " + blob + "\t" + name
        require(git("ls-tree", source, "--", name) == entry,
                "Parallel output differs from its reviewed blob or mode: " + name)
        if name != PARALLEL_PROMOTION_FILE:
            require(git("ls-tree", trusted, "--", name) == entry,
                    "Parallel trusted output differs from its reviewed blob or mode: " + name)
    for name in sorted(PARALLEL_CONTROL_FILES):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Parallel control differs from its independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    require(not migration_plan(all_files), "Parallel rollout cannot introduce migrations.")
    return pins


def reviewed_cinco_application_blobs(expected, source):
    """Admit only the exact receipt patch on independently merged controls."""
    require(expected == CINCO_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == CINCO_RELEASE_BASE_TREE
            and git("rev-parse", CINCO_ADVISORY_BASE + "^{tree}") == CINCO_ADVISORY_TREE,
            "CINCO live or advisory baseline changed.")
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, CINCO_ADVISORY_BASE],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, CINCO_ADVISORY_BASE).splitlines())
            == set(CINCO_ADVISORY_BLOBS) | CINCO_CONTROL_FILES,
            "CINCO advisory inventory changed.")
    for name, blob in CINCO_ADVISORY_BLOBS.items():
        require(git("rev-parse", CINCO_ADVISORY_BASE + ":" + name) == blob,
                "CINCO advisory blob changed: " + name)
    verify_trusted_operator(source)
    trusted = os.environ["BECORE_TRUSTED_BASE"]
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", CINCO_ADVISORY_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", CINCO_ADVISORY_BASE, trusted).splitlines()) == CINCO_CONTROL_FILES,
            "CINCO trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(CINCO_APPLICATION_BLOBS),
            "CINCO candidate differs from the exact six-file application patch.")
    verify_changed_modes(expected, source)
    pins = {**CINCO_ADVISORY_BLOBS, **CINCO_APPLICATION_BLOBS}
    for name, blob in pins.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "CINCO output differs from its reviewed blob or mode: " + name)
    for name in sorted(CINCO_CONTROL_FILES):
        require(git("ls-tree", source, "--", name) == git("ls-tree", trusted, "--", name),
                "CINCO candidate controls differ from the trusted baseline.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    require(not migration_plan(pins), "CINCO receipt release cannot introduce migrations.")
    return pins


def reviewed_cinco_recovery_application_blobs(expected, source):
    """Admit exactly L -> two workflows -> merged controls -> reviewed patch."""
    advisory = CINCO_RECOVERY_ADVISORY_BASE
    controls = CINCO_RECOVERY_CONTROL_FILES
    require(expected == CINCO_RECOVERY_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == CINCO_RECOVERY_RELEASE_BASE_TREE
            and git("rev-parse", advisory + "^{tree}") == CINCO_RECOVERY_ADVISORY_TREE,
            "CINCO recovery live or advisory baseline changed.")
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, advisory],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, advisory).splitlines())
            == set(CINCO_RECOVERY_ADVISORY_BLOBS),
            "CINCO recovery advisory inventory changed.")
    verify_changed_modes(expected, advisory)
    for name, blob in CINCO_RECOVERY_ADVISORY_BLOBS.items():
        require(not git("ls-tree", expected, "--", name)
                and git("ls-tree", advisory, "--", name) == "100644 blob " + blob + "\t" + name,
                "CINCO recovery advisory addition changed: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, advisory, source),
            "CINCO recovery requires independent merged controls.")
    verify_trusted_operator(source)
    # A same-named local tag must never impersonate the remote main branch.
    for ancestor, descendant in ((advisory, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", advisory, trusted).splitlines()) == controls,
            "CINCO recovery trusted controls contain unreviewed changes.")
    require(CINCO_RECOVERY_APPLICATION_BLOBS
            and set(git("diff", "--name-only", trusted, source).splitlines())
            == set(CINCO_RECOVERY_APPLICATION_BLOBS),
            "CINCO recovery candidate differs from the complete reviewed application patch.")
    verify_changed_modes(advisory, trusted)
    verify_changed_modes(trusted, source)
    pins = {**CINCO_RECOVERY_ADVISORY_BLOBS, **CINCO_RECOVERY_APPLICATION_BLOBS}
    for name, blob in pins.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "CINCO recovery output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "CINCO recovery controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    require(not migration_plan(pins), "CINCO recovery release cannot introduce migrations.")
    return pins


def reviewed_flashes_application_blobs(expected, source):
    """Admit exact L/A, independently reviewed security controls C, then UI P."""
    advisory = FLASHES_ADVISORY_BASE
    controls = FLASHES_CONTROL_FILES
    require(expected == FLASHES_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == FLASHES_RELEASE_BASE_TREE
            and git("rev-parse", advisory + "^{tree}") == FLASHES_ADVISORY_TREE,
            "Flashes live or advisory baseline changed.")
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, advisory],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, advisory).splitlines())
            == set(FLASHES_ADVISORY_BLOBS),
            "Flashes advisory inventory changed.")
    verify_changed_modes(expected, advisory)
    for name, blob in FLASHES_ADVISORY_BLOBS.items():
        require(not git("ls-tree", expected, "--", name)
                and git("ls-tree", advisory, "--", name) == "100644 blob " + blob + "\t" + name,
                "Flashes advisory addition changed: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, advisory, source),
            "Flashes requires independent merged controls.")
    verify_trusted_operator(source)
    # A same-named local tag must never impersonate the remote main branch.
    for ancestor, descendant in ((advisory, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", advisory, trusted).splitlines()) == controls | set(FLASHES_SECURITY_BLOBS),
            "Flashes trusted controls contain unreviewed changes.")
    require(FLASHES_APPLICATION_BLOBS
            and set(git("diff", "--name-only", trusted, source).splitlines())
            == set(FLASHES_APPLICATION_BLOBS),
            "Flashes candidate differs from the complete reviewed application patch.")
    verify_changed_modes(advisory, trusted)
    verify_changed_modes(trusted, source)
    pins = {**FLASHES_ADVISORY_BLOBS, **FLASHES_SECURITY_BLOBS, **FLASHES_APPLICATION_BLOBS}
    for name, blob in FLASHES_SECURITY_BLOBS.items():
        require(git("ls-tree", trusted, "--", name) == "100644 blob " + blob + "\t" + name,
                "Flashes trusted security patch differs from reviewed source: " + name)
    for name, blob in pins.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Flashes output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Flashes controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    require(not migration_plan(pins), "Flashes release cannot introduce migrations.")
    return pins


def reviewed_integrated_experience_application_blobs(expected, source):
    """Bind exact M/S inputs and outputs to independent control C and promotion P."""
    snapshot = INTEGRATED_EXPERIENCE_APP_SNAPSHOT
    controls = INTEGRATED_EXPERIENCE_CONTROL_FILES
    application = INTEGRATED_EXPERIENCE_APPLICATION_BLOBS
    dependencies = INTEGRATED_EXPERIENCE_DEPENDENCY_BLOBS
    prerequisites = INTEGRATED_EXPERIENCE_PREREQUISITE_BLOBS
    workflow = ".github/workflows/tickets-release-operator-checks.yml"
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'mobile/package.json', 'mobile/package-lock.json',
                                      'runtime/vps/package.json'}
            and set(application) == set(INTEGRATED_EXPERIENCE_APPLICATION_INPUTS)
            == {'app/events/page.tsx',
             'app/global-error.tsx',
             'app/header-origin-menu.css',
             'app/hosts/[slug]/page.tsx',
             'app/mobile-app-frame.tsx',
             'app/mobile-navigation.tsx',
             'app/page.tsx',
             'app/pwa-registration.tsx',
             'app/room/[slug]/room-client.tsx',
             'app/sitemap.ts',
             'app/use-header-panel.ts',
             'docs/audits/pwa-resume-2026-10-23.md',
             'lib/mobile-viewport.ts',
             'lib/room-viewport.ts',
             'lib/website-event-listings.ts',
             'package.json',
             'scripts/capture-iphone-layouts.mjs',
             'scripts/iphone-layout-parity.mjs',
             'styles/customer.css',
             'tests/e2e/customer-feedback.spec.ts',
             'tests/e2e/discovery-pass-access.spec.ts',
             'tests/e2e/event-details.spec.ts',
             'tests/e2e/host-profile.spec.ts',
             'tests/e2e/menu-option-a.spec.ts',
             'tests/e2e/mobile-app-behavior.spec.ts',
             'tests/e2e/operations.spec.ts',
             'tests/e2e/public-journey.spec.ts',
             'tests/e2e/published-catalogue.spec.ts',
             'tests/e2e/pwa-resume.spec.ts',
             'tests/e2e/website-event-unlisting.spec.ts',
             'tests/header-origin-menu.test.mjs',
             'tests/iphone-layout-parity.test.mjs',
             'tests/menu-option-a.test.mjs',
             'tests/mobile-ui.test.mjs',
             'tests/pwa-resume.test.mjs',
             'tests/repository-boundaries.test.mjs',
             'tests/scanner-browser-lifecycle.test.mjs',
             'tests/website-event-listings.test.ts'}
            and set(prerequisites) == set(INTEGRATED_EXPERIENCE_PREREQUISITE_INPUTS)
            == {'package.json', 'package-lock.json', workflow}
            and set(application) & set(prerequisites) == {'package.json'}
            and not (controls | set(dependencies)) & (set(application) | set(prerequisites)),
            "Integrated experience inventory or scope changed.")
    require(expected == INTEGRATED_EXPERIENCE_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == INTEGRATED_EXPERIENCE_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == INTEGRATED_EXPERIENCE_APP_TREE,
            "Integrated experience live or snapshot tree changed.")
    for ancestor, descendant in ((expected, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application) | (set(prerequisites) - {workflow}),
            "Integrated experience snapshot differs from its complete reviewed inventory.")
    verify_changed_modes(expected, snapshot)
    for name, blob in INTEGRATED_EXPERIENCE_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Integrated experience application input differs from reviewed source: " + name)
    for name, blob in INTEGRATED_EXPERIENCE_PREREQUISITE_INPUTS.items():
        require(git("ls-tree", expected, "--", name) == "100644 blob " + blob + "\t" + name,
                "Integrated experience prerequisite input differs from reviewed source: " + name)
    # S keeps the original gate; independent C/P add only its exact timeout headroom.
    require(git("ls-tree", snapshot, "--", workflow) == git("ls-tree", expected, "--", workflow),
            "Integrated experience snapshot workflow must remain unchanged.")
    # The lock is identical in C, S and P; only S/P add the reviewed test registrations.
    outputs = {**prerequisites, **application}
    for name, blob in outputs.items():
        if name == workflow:
            continue
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Integrated experience snapshot output differs from reviewed source: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, snapshot, source),
            "Integrated experience requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls | set(prerequisites),
            "Integrated experience trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls | {workflow},
            "Integrated experience candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(git("ls-tree", trusted, "--", name) == "100644 blob " + blob + "\t" + name,
                "Integrated experience trusted prerequisite differs from reviewed source: " + name)
    pins = dict(outputs)
    for name, blob in outputs.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Integrated experience output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Integrated experience controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete M/S/C/P diffs freeze every other path and every other workflow.
    original_workflow = git("show", expected + ":" + workflow)
    require(original_workflow.count("    timeout-minutes: 5\n") == 1
            and git("show", trusted + ":" + workflow) == original_workflow.replace(
                "    timeout-minutes: 5\n", "    timeout-minutes: 10\n"),
            "Integrated experience workflow change is not the exact timeout headroom patch.")
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "Integrated experience dependencies must remain unchanged: " + name)
    before = strict_json(git("show", expected + ":package.json"))
    control = strict_json(git("show", trusted + ":package.json"))
    after = strict_json(git("show", source + ":package.json"))
    require(before["dependencies"]["next"] == "16.3.8"
            and control["dependencies"]["next"] == "16.4.1",
            "Integrated experience requires exactly Next.js 16.3.8 to 16.4.1.")
    before["dependencies"]["next"] = "16.4.1"
    require("zod" not in before["overrides"] and control["overrides"].get("zod") == "4.6.6",
            "Integrated experience requires exactly the patched Zod 4.6.6 override.")
    before["overrides"]["zod"] = "4.6.6"
    require(before == control, "Integrated experience prerequisite is not the exact Next.js and Zod security patch.")
    control["scripts"]["test:ui"] = control["scripts"]["test:ui"].replace(
        "tests/header-panel-focus.test.mjs", "tests/header-panel-focus.test.mjs tests/header-origin-menu.test.mjs"
    ) + " tests/pwa-resume.test.mjs"
    control["scripts"]["test:repo"] += " tests/scanner-browser-lifecycle.test.mjs"
    require(control == after, "Integrated experience package change is not the exact test registration patch.")
    require(not migration_plan(pins), "Integrated experience release cannot introduce migrations.")
    return pins



# Exact camera framing and live-look release; prior admissions remain unchanged.
CAMERA_LOOKS_RELEASE_BASELINE = 'ecdad9c8fedf90b234ee5e9a315b54ed12bad07f'
CAMERA_LOOKS_RELEASE_BASE_TREE = '0c68f22bde7de5f350c1e1d3400a6be205adb1a2'
CAMERA_LOOKS_APP_SNAPSHOT = 'bb09336e15778dc86cc18722a3e7f8406069f15c'
CAMERA_LOOKS_APP_TREE = '06bd7601ff467a54f763d5ba1bc265f176b4fef9'
CAMERA_LOOKS_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
CAMERA_LOOKS_APPLICATION_INPUTS = {'tests/browser-audit-harness.test.mjs': 'bc1e79e0916c2bfc2fd57a98e92aa12c55879304',
 'app/room-features.css': '3dcef6b137313e40b0aedbd4237065f21ff92ec1',
 'app/room/[slug]/flash-camera.tsx': 'b5a156b3b75674f9cd71eec5ea3ec0c505428b92',
 'app/room/[slug]/flash-live-preview.tsx': None,
 'app/room/[slug]/flash-look-picker.tsx': 'f4ffc8b16b1378b71dc7f09b0265a925a1216139',
 'docs/design/flashes-cinematic-filters.md': 'ded1d86ae0aee075341032e9aee3ea269637cb66',
 'lib/flash-photo-filters.ts': '8392734c6593ec495f92705f2f8572218093f9e8',
 'tests/e2e/flash-camera.spec.ts': 'ff86b09b19e6e255ca39cc451e3d0e50dcf5b217',
 'tests/flash-camera-state.test.mjs': '14fe34f80f08e810837facb9406da3b5c6bd66fc',
 'tests/flash-photo-filters.test.mjs': 'c4e4daa843aeaf63f02e5ab72939eeab6f3a541b',
 'app/mobile-navigation.tsx': '51fb72c23f0788fdaa7ee46bf11ed034fce31c79',
 'tests/e2e/menu-option-a.spec.ts': '4655f6594d23c6120eec9e1f1c43ece41fc1bd2c',
 'tests/e2e/mobile-app-behavior.spec.ts': 'bb0d0f3a8374fe3d5ff3dd107dc5d9f28205671c',
 'tests/header-origin-menu.test.mjs': '4178145113c4f712e5d17604f676103475a0cb24'}
CAMERA_LOOKS_APPLICATION_BLOBS = {'tests/browser-audit-harness.test.mjs': 'c4c742c359cab6b227aab5f9ab2cb25bb0227b43',
 'app/room-features.css': '948b795d803710bd75a6ec6b381de6a249ba2c40',
 'app/room/[slug]/flash-camera.tsx': 'a57db414995fb492e440ab22e62b2ba6c20b7867',
 'app/room/[slug]/flash-live-preview.tsx': '6a4eac08b2d2a4cd0984de6968e5d809fbdcb540',
 'app/room/[slug]/flash-look-picker.tsx': 'cb25e9a7ae8b10d304dc57eb74c29b4e3b854fc2',
 'docs/design/flashes-cinematic-filters.md': 'd23c2c17ddefe58347f5ef016acddb346ec86817',
 'lib/flash-photo-filters.ts': '716ceb711cc5d37cc79302ff1c53289285b3a548',
 'tests/e2e/flash-camera.spec.ts': 'c4b10b050e2461b1e28c9a1c07d09dd88056676c',
 'tests/flash-camera-state.test.mjs': 'ed3cf345956556ec141e43977dcd6fff0621b272',
 'tests/flash-photo-filters.test.mjs': 'ae0c09955f51142a0135d806be9a898f160fd1c8',
 'app/mobile-navigation.tsx': '2a3aed82ae75740af87f3fd71a266c7a8dfc1b17',
 'tests/e2e/menu-option-a.spec.ts': '4840df3b1776af5e96e31521e1845c765e6d5ffd',
 'tests/e2e/mobile-app-behavior.spec.ts': '5f0e9582ca6468847f2fff9a88e23c33dc2a2953',
 'tests/header-origin-menu.test.mjs': '60544cff98c7bda6f636b357916ed2059a145b90'}
CAMERA_LOOKS_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'runtime/vps/package.json': 'e37de887cb29595c07fa90025cb314e978222baa'}

CAMERA_LOOKS_PREREQUISITE_INPUTS = {'package.json': '543f7f006d606f32f5435c83b519078894ae7b76',
 'package-lock.json': '57e8fa844c6cc48fbbd8bfd766789970a494635f'}
CAMERA_LOOKS_PREREQUISITE_BLOBS = {'package.json': '13eb8bb5069320ed6f9b4f82dd1a7b0fad84cf87',
 'package-lock.json': 'b2d43a53b9ad10388b35c0464642959fd94fadc1'}


# Exact first-host receipt release; activation remains a separate operation.
FIRST_HOST_RELEASE_BASELINE = 'b522542484bf576f2e5dfcd835be7768eea4c8f0'
FIRST_HOST_RELEASE_BASE_TREE = '284ba498be1c3249b69f097f40672616cd6a19b0'
FIRST_HOST_APP_SNAPSHOT = '6ac0a38242fa7fe78bf8b505a474529c3e0d1871'
FIRST_HOST_APP_TREE = '21a0d1b3f66076bc8c85fd25e644699360792477'
FIRST_HOST_CONTROL_FILES = {'ops/vps/test_code_release.py', 'ops/vps/code-release.py'}
FIRST_HOST_APPLICATION_INPUTS = {'app/admin/accounts/event-host-pass.tsx': None,
 'app/admin/accounts/staff-accounts.tsx': '18aec6ea528807a157a5bb55278c1c9b8b35c407',
 'app/api/admin/host-pass/route.ts': None,
 'app/api/customer/host-pass/claim/route.ts': None,
 'app/api/customer/notifications/route.ts': '6712aa29c24593ee65650c2c0e1a2e52e1636462',
 'app/confirmation-notifications.css': '876fa2dbcea724e82800734cdcccf12801e6ffe3',
 'app/confirmation-notifications.tsx': 'e50d57f72fa11cb8154747266e532ff4196854b1',
 'app/my-nights/access/page.tsx': '5efa8d87c33e90d72a2364dc94fefff1a27de7e7',
 'app/notifications/notification-feed.tsx': '80bd660965bf1aaed79ec931046a6b5e89a9835d',
 'app/room/[slug]/room-client.tsx': '8ac1b0535e85abdca999598cd30dac01c7d949d7',
 'app/room/[slug]/room-notifications.tsx': '6e407e59381616a7bbafb2fc059a5df438e399da',
 'cloudflare-env.d.ts': 'e60d968c61a6c622191f9c3c53a2514c25770979',
 'db/schema.ts': '530e44bb6c4145cd0daf7d1d90a900fbf1bddbc0',
 'drizzle/0068_room_host_first_posts.sql': None,
 'drizzle/0069_event_host_pass_invitations.sql': None,
 'lib/email-delivery.ts': 'dcad73b8a824af75949a8b02cba9977d00b182f8',
 'lib/event-host-pass-email.ts': None,
 'lib/event-host-pass.ts': None,
 'lib/notifications.ts': '633fa174ccb6e365684a0293ec4118d87456f46c',
 'lib/room-host-email.ts': None,
 'lib/room-host-first-post.ts': None,
 'lib/room-updates.ts': 'cf4b3fccf25f1d280fef807c8c88fc3c51badbf3',
 'lib/ticket-access-redirect.ts': None,
 'lib/transactional-email.ts': '6d7ea0dda0b1b0538e07be352b0b7ae39de1d8ce',
 'ops/handover/sqlite-snapshot.mjs': 'dcf680e1b723cd0873e5d006f8c549db61bcfb83',
 'package.json': '13eb8bb5069320ed6f9b4f82dd1a7b0fad84cf87',
 'scripts/customer-email-previews.mjs': 'afbba02f4a1db052ad830bee1d11c7f6fb2c12a7',
 'scripts/event-host-pass-preview.mjs': None,
 'tests/e2e/event-host-pass-claim.spec.ts': None,
 'tests/email-preview/customer-email.spec.ts': '2259c6dafc53fd38f67a71d950837008b5e39de6',
 'tests/event-host-pass-handover.test.mjs': None,
 'tests/event-host-pass.test.ts': None,
 'tests/handover-rpc.test.mjs': '9e6a85d4038cd2f346a9feac220e4c8d32f2fe68',
 'tests/mobile-ui.test.mjs': 'f09ae5135a867cc229f787c2fd61214a9006b165',
 'tests/room-host-email.test.mjs': None,
 'tests/room-host-first-post.test.ts': None,
 'tests/room-host-handover.test.mjs': None,
 'tests/room-host-push-fence.test.ts': None,
 'tests/room-host-review.test.ts': None,
 'worker/background.ts': 'd5683c2699242330cec52fe5962614e33e635bdb',
 'worker/handover-reconciliation.ts': '3f2ef3f75d1a670bc884944495cb467d05aadb76',
 'worker/handover.ts': 'ce005f25d16a19ad9b271131ade36c61489bd65c',
 'worker/room-handover.ts': 'ff4b48549b895f4d771b8ccd36d1834b7b266c79',
 'worker/room-return.ts': 'c13ee5e4f85ea69e20cb7da619bd92195c10fadf',
 'worker/security-response.ts': '3d9d92746405583edcd173694d763c868a1b09fd',
 'worker/the-room.ts': 'f5849f1cd02093e6d752631b36267af336b31a14'}
FIRST_HOST_APPLICATION_BLOBS = {'app/admin/accounts/event-host-pass.tsx': 'e7ce9486260f5ca4aeb0f2721ebd0e6a1afc4b30',
 'app/admin/accounts/staff-accounts.tsx': '1a9d8928c1d059a314aec22728d9182bcb81f653',
 'app/api/admin/host-pass/route.ts': '2b8b37e324d5f4ce7501da710334072634b99c87',
 'app/api/customer/host-pass/claim/route.ts': '453f5b9e11859481e9d39639134e6c254a3d99c7',
 'app/api/customer/notifications/route.ts': '7efdb739bb3438f06101a648f7b12ef1a57a5022',
 'app/confirmation-notifications.css': '41cb034b7c6909c5d5419f1903ceea79dd6fd155',
 'app/confirmation-notifications.tsx': '085cfb56d620bca4730bf739bfbac6790c176540',
 'app/my-nights/access/page.tsx': 'cfefc35a106ce2cbc94e6f6423b9a2dfd8b6c634',
 'app/notifications/notification-feed.tsx': '60e10c9b40660e693cc8336fb71ef641190d39fb',
 'app/room/[slug]/room-client.tsx': 'a4c03030b52a005313074e6e00e46133e4bd5f6c',
 'app/room/[slug]/room-notifications.tsx': 'e7f696863f45a570adb85b30c4d6854423378587',
 'cloudflare-env.d.ts': '3615be75474a7eb5ee00a6ed9bd8a8f832da27c2',
 'db/schema.ts': '76245da8cce074420d5bffa7966b3f689e9f89d3',
 'drizzle/0068_room_host_first_posts.sql': '2754afa9baf9c823997986eddfb06a870579134e',
 'drizzle/0069_event_host_pass_invitations.sql': '49994f90d3c9bf3bafaf7ba0f510e95323803885',
 'lib/email-delivery.ts': 'a488df528226f01e4620b2740da6ed8e657c53c6',
 'lib/event-host-pass-email.ts': 'b9d7ce59ff2a9028b4767574c8569ef4da97ee18',
 'lib/event-host-pass.ts': 'a60f2c627f34639abf1d905175b665d88d3f5c13',
 'lib/notifications.ts': 'b0722ff95663126507863c546ab6aaa8e88dd080',
 'lib/room-host-email.ts': '24cea15f10e30dca14426b1811302e5e7568b138',
 'lib/room-host-first-post.ts': '524763d3666280b817d5e91ad5e845208af9919d',
 'lib/room-updates.ts': '8a76dd2110a8fca5b42d93e96b262ceeed2969d4',
 'lib/ticket-access-redirect.ts': '4225a8b644c4805c6640f80b399431a2c72d60fa',
 'lib/transactional-email.ts': '5e8a293e880418fd6d9f7a94e2d96b9b5744836b',
 'ops/handover/sqlite-snapshot.mjs': '8174110bacb363f1d7fb5b5055dbdbbc91cca916',
 'package.json': '60b73e4d803eb7d36c66378e110c261c7a6a3fb7',
 'scripts/customer-email-previews.mjs': '0e3c0f62d6793163eee3d47490c39092ec717c5e',
 'scripts/event-host-pass-preview.mjs': '8b2cd024cbec4322aee5c3546e6b7fca05766e00',
 'tests/e2e/event-host-pass-claim.spec.ts': '71a310712de6c741b6c06fc5c8290fe754b3dd7a',
 'tests/email-preview/customer-email.spec.ts': 'dd962b38c5fbc837bab9d9f3bbce534c6bd293f8',
 'tests/event-host-pass-handover.test.mjs': 'c00d50b74fcb81bfa5b0bccb43b4b1bd45850f51',
 'tests/event-host-pass.test.ts': 'e0561bbec44ce09fc212a4d054622970fb05882e',
 'tests/handover-rpc.test.mjs': 'cce5029c6816135602957a211970f7291f64ba66',
 'tests/mobile-ui.test.mjs': 'e63e0223e2ad45e8e8d58d7abc0f002412fbf450',
 'tests/room-host-email.test.mjs': '0b2b27eb2b3f224ca1d9e823269fea9c90e284e8',
 'tests/room-host-first-post.test.ts': '840142312b41e01fbbcaa391865e28b516a9316e',
 'tests/room-host-handover.test.mjs': '6e4007cbae8482ad8c62c44c017c31adca1eac70',
 'tests/room-host-push-fence.test.ts': '8c10c917ee4c1a0cc3f49b006953177b7d975f44',
 'tests/room-host-review.test.ts': '9d8df7882158f2869820c56b451f5e8dcabd7820',
 'worker/background.ts': 'b3d9370e528866149c4587e8e178792630875744',
 'worker/handover-reconciliation.ts': '48f5c592dcce3b3f078c5186c4e1f2f293255461',
 'worker/handover.ts': '653dc0fd78c48cd6dca71ec0fb6d94a186639c66',
 'worker/room-handover.ts': '14e205946e411072f2c90720139b3cfa673c6dc3',
 'worker/room-return.ts': '2a0c015ca1edb595db2b938325c980c37e1587fc',
 'worker/security-response.ts': 'c13ac91d606accd05d2f40686610cc001a63e5b8',
 'worker/the-room.ts': '68cdc89d2470aff2702c662a91ab1878b726a7a3'}
FIRST_HOST_DEPENDENCY_BLOBS = {'package-lock.json': 'b2d43a53b9ad10388b35c0464642959fd94fadc1',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'runtime/vps/package.json': 'e37de887cb29595c07fa90025cb314e978222baa'}

FIRST_HOST_PREREQUISITE_INPUTS = {'.github/workflows/tickets-code-release.yml': '9c5ca1129fe7e97215b3d895060a4f01256473bf'}
FIRST_HOST_PREREQUISITE_BLOBS = {'.github/workflows/tickets-code-release.yml': '9326b937cfb42f3056c5187e498563c63720c392'}



# Exact code-only Room/mail and input-modality release with independently merged operational prerequisites.
ROOM_MAIL_FOCUS_RELEASE_BASELINE = '8f43707d9f656b5638659acb9e25595e8903797a'
ROOM_MAIL_FOCUS_RELEASE_BASE_TREE = '25b7f8ea15c6666857bd650722f035625cb27a3c'
ROOM_MAIL_FOCUS_PREREQUISITE_SNAPSHOT = 'e21ca625111f5490e4e11a80af40785e2d76e5ca'
ROOM_MAIL_FOCUS_PREREQUISITE_TREE = '08ef61a51af5e756db4c5b6d9bacb1423f27684d'
ROOM_MAIL_FOCUS_APP_SNAPSHOT = 'c0ad1ea9fe39f112ea4893867aeadef82b10cc3d'
ROOM_MAIL_FOCUS_APP_TREE = 'a937e2272a76a46c0460b8e84ecb6ecca68dbdb3'
ROOM_MAIL_FOCUS_CONTROL_FILES = {'ops/vps/test_code_release.py', 'ops/vps/code-release.py'}
ROOM_MAIL_FOCUS_APPLICATION_INPUTS = {'.github/workflows/input-modality-checks.yml': None,
 'app/api/admin/host-pass/route.ts': '2b8b37e324d5f4ce7501da710334072634b99c87',
 'app/globals.css': '4ac15d8e4cc0a372123c4309443fd056c74fef92',
 'app/input-modality.tsx': None,
 'app/layout.tsx': '349f0cbabcd8020bb178bc66ff96c3a271eda1ed',
 'app/organizer/organizer.css': '0e93d45ceedbe6b0a9488ac868b937e520e206db',
 'app/room-features.css': '948b795d803710bd75a6ec6b381de6a249ba2c40',
 'lib/input-modality.ts': None,
 'lib/room-host-first-post.ts': '524763d3666280b817d5e91ad5e845208af9919d',
 'package.json': '60b73e4d803eb7d36c66378e110c261c7a6a3fb7',
 'playwright.input-modality.config.ts': None,
 'styles/input-modality.css': None,
 'tests/e2e/input-modality.spec.ts': None,
 'tests/event-host-pass.test.ts': 'e0561bbec44ce09fc212a4d054622970fb05882e',
 'tests/input-modality.test.mjs': None,
 'tests/room-host-first-post.test.ts': '840142312b41e01fbbcaa391865e28b516a9316e'}
ROOM_MAIL_FOCUS_APPLICATION_BLOBS = {'.github/workflows/input-modality-checks.yml': '436482a7dc21b9979685f1f691c96d23454c6bb6',
 'app/api/admin/host-pass/route.ts': 'ca712226a7bcfe2a6f904c0b6400fb5f37fc62d2',
 'app/globals.css': '0eba995ad99bdd72bbd2571e567649031fb465d8',
 'app/input-modality.tsx': '49815a22fe8ab5198587686e1d22bbaa1e03b5e4',
 'app/layout.tsx': '701aaa80dd8ddb203af756cd303e79c2f066a5d7',
 'app/organizer/organizer.css': 'ddab5de21e25f10a76383afa0d5314ede590cb20',
 'app/room-features.css': '5b8ad4dbc0b72e17c589d7cc8b1099bd8ddf3c08',
 'lib/input-modality.ts': '7ad5e5a956c3476fd5da13333ca41d48d7282939',
 'lib/room-host-first-post.ts': '10916eba03651ad5eabfef5b02169d8a3a9b5759',
 'package.json': '8de5a0a9faaa0c93e382844d85b1fc2f7ca7d24a',
 'playwright.input-modality.config.ts': 'c70c4c7e6e100050ab21ed9f5d5745537d5d4184',
 'styles/input-modality.css': '3aab934a50e219906456f2d376d8439dcc276d6a',
 'tests/e2e/input-modality.spec.ts': '5181752e3ca2fd9c21d63c2e506af1fb6b017614',
 'tests/event-host-pass.test.ts': 'bdf2143dd473da1f121b81dae978342bb19ce4e7',
 'tests/input-modality.test.mjs': 'ca7b5918993b654ad654dbe083aecca471ca3ad4',
 'tests/room-host-first-post.test.ts': 'a0be38ae8a2b2a6fbb38e37bb0cd6b3b68e1362d'}
ROOM_MAIL_FOCUS_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'package-lock.json': 'b2d43a53b9ad10388b35c0464642959fd94fadc1',
 'runtime/vps/package.json': 'e37de887cb29595c07fa90025cb314e978222baa'}
ROOM_MAIL_FOCUS_PREREQUISITE_INPUTS = {'.github/workflows/puro-first-host-delivery-readonly-20261024.yml': None,
 '.github/workflows/puro-first-host-recovery-20261024.yml': None,
 'ops/vps/recover-puro-first-host-20261024.py': None,
 'ops/vps/test_first_host_recovery.py': None}
ROOM_MAIL_FOCUS_PREREQUISITE_BLOBS = {'.github/workflows/puro-first-host-delivery-readonly-20261024.yml': '5b8f449eeeb823245a54bf741351e9f4124feeee',
 '.github/workflows/puro-first-host-recovery-20261024.yml': 'd230cc1ffc873202ee5a359df2deebe6c883a447',
 'ops/vps/recover-puro-first-host-20261024.py': 'e4d2fecee02ad2b24304beec755f1b161ad6b4b0',
 'ops/vps/test_first_host_recovery.py': '66c7234648a239e66df42dfa9093d0b5eab97c13'}



# Exact Room-only VPS mail application update; operational service changes remain separate prerequisites.
ROOM_MAIL_VPS_RELEASE_BASELINE = '885bd1b2d97ff687fe884c86314ae9b368d4abff'
ROOM_MAIL_VPS_RELEASE_BASE_TREE = '187c9e53e052cc70062065ed7388f7786a17b9ca'
ROOM_MAIL_VPS_PREREQUISITE_SNAPSHOT = 'ddf24949e2a42c2f00ca0502a75cdc52a4352324'
ROOM_MAIL_VPS_PREREQUISITE_TREE = 'bbe9db0217d2266d169db9fff8864fc52fb2c886'
ROOM_MAIL_VPS_APP_ORIGIN = 'c88e7ca47aa3e27bf5b22babaf6b76623780cb4a'
ROOM_MAIL_VPS_APP_ORIGIN_TREE = '3ad03c1afb6b3f2f102b3c70c0879d5915213d8f'
ROOM_MAIL_VPS_APP_ORIGIN_PREREQUISITES = {'.github/workflows/tickets-bounce-codes-readonly-20261024.yml',
 '.github/workflows/tickets-mail-service-readonly-20261024.yml',
 'docs/operations/historical-bounce-code-inspection.md',
 'docs/operations/mail-service-readonly-inspection.md',
 'ops/vps/inspect-bounce-codes-readonly.py',
 'ops/vps/inspect-mail-service-readonly.py',
 'ops/vps/test_bounce_codes_readonly.py',
 'ops/vps/test_mail_service_readonly.py'}
ROOM_MAIL_VPS_APP_SNAPSHOT = '8a027e8b48ccf8a1b7bd71e63af1c7e06d041eee'
ROOM_MAIL_VPS_APP_TREE = 'dc123cc7f57a242f6ebdd5abe29130ada0ac5073'
ROOM_MAIL_VPS_CONTROL_FILES = {'ops/vps/test_code_release.py', 'ops/vps/code-release.py'}
ROOM_MAIL_VPS_APPLICATION_INPUTS = {'lib/room-host-first-post.ts': '10916eba03651ad5eabfef5b02169d8a3a9b5759',
 'lib/transactional-email.ts': '5e8a293e880418fd6d9f7a94e2d96b9b5744836b',
 'tests/e2e/registration.spec.ts': '74a408047f4b6c16abe036f14e1758b87140bbe8',
 'tests/room-host-first-post.test.ts': 'a0be38ae8a2b2a6fbb38e37bb0cd6b3b68e1362d',
 'tests/transactional-email.test.ts': '79369a882ef13d0964c058a01839781e5a81c4e8'}
ROOM_MAIL_VPS_APPLICATION_BLOBS = {'lib/room-host-first-post.ts': '624cbddd142f398e944ef3124c985a3aab39254c',
 'lib/transactional-email.ts': 'b91fda83ce45b4fe69fccb0e85e55efa9e453e9c',
 'tests/e2e/registration.spec.ts': 'b86043ad9f0d6f6199ff0ea434376f1853c8525f',
 'tests/room-host-first-post.test.ts': '62ceea7d6eb94f9a115d50d557d844a2a6110ffa',
 'tests/transactional-email.test.ts': '9cbf4eff2f0c903bcc46ba4e132bbae1a3f7ba7a'}
ROOM_MAIL_VPS_DEPENDENCY_BLOBS = {'mobile/package-lock.json': 'ef19daa868045d26c686ed003a29f183bc144e84',
 'mobile/package.json': '552fbe9817bdcfd4d9ecc898fbbabcc8cf17dc92',
 'package-lock.json': 'b2d43a53b9ad10388b35c0464642959fd94fadc1',
 'package.json': '8de5a0a9faaa0c93e382844d85b1fc2f7ca7d24a',
 'runtime/vps/package.json': 'e37de887cb29595c07fa90025cb314e978222baa'}
ROOM_MAIL_VPS_PREREQUISITE_INPUTS = {'.github/workflows/tickets-bounce-codes-readonly-20261024.yml': None,
 '.github/workflows/tickets-mail-room-upgrade.yml': None,
 '.github/workflows/tickets-mail-service-readonly-20261024.yml': None,
 'docs/operations/historical-bounce-code-inspection.md': None,
 'docs/operations/mail-room-upgrade.md': None,
 'docs/operations/mail-service-readonly-inspection.md': None,
 'ops/email/mailer.py': None,
 'ops/email/test_mailer.py': None,
 'ops/email/test_numeric_codes.py': None,
 'ops/vps/inspect-bounce-codes-readonly.py': None,
 'ops/vps/inspect-mail-service-readonly.py': None,
 'ops/vps/test_bounce_codes_readonly.py': None,
 'ops/vps/test_mail_service_readonly.py': None,
 'ops/vps/test_mail_upgrade.py': None,
 'ops/vps/upgrade-room-mail.py': None}
ROOM_MAIL_VPS_PREREQUISITE_BLOBS = {'.github/workflows/tickets-bounce-codes-readonly-20261024.yml': 'f62e3b42883ae1198a64f79c553aa4cce85b2804',
 '.github/workflows/tickets-mail-room-upgrade.yml': 'f95c0c613f628ea6d76eab2c18bb2aa5ac2ab2ec',
 '.github/workflows/tickets-mail-service-readonly-20261024.yml': 'b8112da0ae8b1908fc72ed60c49ef637184edcad',
 'docs/operations/historical-bounce-code-inspection.md': '7edb04d82fe0ae6e9e6f2b6ee1615699f4cbbe58',
 'docs/operations/mail-room-upgrade.md': 'f22d5f61e627e7b089716363bc3474a650f83b68',
 'docs/operations/mail-service-readonly-inspection.md': 'ec1b22e7db7589507b1a77de54d80eab6743af07',
 'ops/email/mailer.py': 'fc99c522457e487837e276d5acdd31b2cce2fcd0',
 'ops/email/test_mailer.py': 'c42c260643788fcb701b22f5242e133146205e76',
 'ops/email/test_numeric_codes.py': 'c75dc6014faa93d20ff53c17c7998f19e7552eb1',
 'ops/vps/inspect-bounce-codes-readonly.py': '6e344e7047c9897047c9dffda27e0f699d25e893',
 'ops/vps/inspect-mail-service-readonly.py': '819baa97ef82c687c52ed288daf49db6486f0a21',
 'ops/vps/test_bounce_codes_readonly.py': '6d105f85df2362711ab5b128592d3d3a18342d02',
 'ops/vps/test_mail_service_readonly.py': 'f02a6d1e30d0dfe464af9d3d4ade87726e67eb94',
 'ops/vps/test_mail_upgrade.py': '56067f377765b39d5ec7b6029e42fc9ec3bd146e',
 'ops/vps/upgrade-room-mail.py': '0f8b77d5bf2ed3df86a17475923cd1ea5a0d1358'}
ROOM_MAIL_VPS_MAIL_REVISION = 'ddf24949e2a42c2f00ca0502a75cdc52a4352324'
ROOM_MAIL_VPS_MAIL_SOURCE_SHA256 = '37ed2a28acda640f73af4e2db90b5cb9f41b434a016a5b85c978ae579d413fc3'

ROOM_MAIL_VPS_CONTROL_PREREQUISITE_INPUTS = {'.github/workflows/tickets-release-operator-checks.yml': '33a7e8cc3e38dc6f58f10113dd12f1c7c3042ce1', '.github/workflows/tickets-code-release.yml': '9326b937cfb42f3056c5187e498563c63720c392'}
ROOM_MAIL_VPS_CONTROL_PREREQUISITE_BLOBS = {'.github/workflows/tickets-release-operator-checks.yml': 'a0099e4403e2f7f84e1ee5651899cdbe1823866b', '.github/workflows/tickets-code-release.yml': '8e516ab2b92cf9c9fdb59cf3ef802f23fc2b5879'}

def load_room_mail_vps_inspector():
    """Load only the exact reviewed read-only helper, never an import cache."""
    name = "ops/vps/inspect-mail-service-readonly.py"
    path = Path(__file__).with_name("inspect-mail-service-readonly.py")
    try:
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o644 and info.st_size <= 262144
                and not any(parent.is_symlink() for parent in (path, *path.parents)),
                "Room VPS mail inspection helper is not the exact trusted regular file.")
        raw = path.read_bytes()
        blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
        require(blob == ROOM_MAIL_VPS_PREREQUISITE_BLOBS[name],
                "Room VPS mail inspection helper differs from its reviewed source.")
        module = types.ModuleType("room_mail_vps_metadata")
        module.__file__ = str(path)
        exec(compile(raw, str(path), "exec", dont_inherit=True), module.__dict__)
        return module
    except Exception:
        raise ReleaseError("Room VPS mail inspection helper could not be verified.") from None


def verify_room_mail_vps_service():
    """Read-only prerequisite under the shared deployment lock; never sends or upgrades."""
    try:
        metadata = load_room_mail_vps_inspector()
        before = metadata.identity()
        revision = metadata.marker()
        expected = {"service": "becore-tickets-mail", "revision": ROOM_MAIL_VPS_MAIL_REVISION,
                    "sendingEnabled": True}
        require(revision == ROOM_MAIL_VPS_MAIL_REVISION and metadata.health() == expected,
                "Room VPS mail prerequisite is not the exact healthy sending-enabled release.")
        evidence = metadata.source_evidence(metadata.command(
            ["docker", "exec", metadata.CONTAINER, "python3", "-B", "-c", metadata.SOURCE_READ]))
        require(evidence["source_sha256"] == ROOM_MAIL_VPS_MAIL_SOURCE_SHA256
                and evidence["room_host_post_supported"] is True
                and evidence["event_host_pass_supported"] is False
                and evidence["unknown_kind_count"] == 0,
                "Room VPS mail source or Room-only scope changed.")
        require(metadata.health() == expected and metadata.marker() == revision
                and metadata.identity() == before,
                "Room VPS mail prerequisite changed during inspection.")
    except Exception:
        raise ReleaseError("Exact Room VPS mail prerequisite is unavailable; no application activation is permitted.") from None

def verify_owner_push_mail_service():
    """Read-only prerequisite under the shared deployment lock; never sends or upgrades."""
    try:
        metadata = load_room_mail_vps_inspector()
        before = metadata.identity()
        revision = metadata.marker()
        expected = {"service": "becore-tickets-mail", "revision": OWNER_PUSH_MAIL_REVISION,
                    "sendingEnabled": True}
        require(revision == OWNER_PUSH_MAIL_REVISION and metadata.health() == expected,
                "Room VPS mail prerequisite is not the exact healthy sending-enabled release.")
        evidence = metadata.source_evidence(metadata.command(
            ["docker", "exec", metadata.CONTAINER, "python3", "-B", "-c", metadata.SOURCE_READ]))
        require(evidence["source_sha256"] == OWNER_PUSH_MAIL_SOURCE_SHA256
                and evidence["room_host_post_supported"] is True
                and evidence["event_host_pass_supported"] is False
                and evidence["unknown_kind_count"] == 1,
                "Room VPS mail source or Room plus Yorke Way welcome scope changed.")
        require(metadata.health() == expected and metadata.marker() == revision
                and metadata.identity() == before,
                "Room VPS mail prerequisite changed during inspection.")
    except Exception:
        raise ReleaseError("Exact Yorke Way VPS mail prerequisite is unavailable; no application activation is permitted.") from None


def reviewed_room_mail_vps_application_blobs(expected, source):
    """Bind exact M/S inputs and outputs to independent control C and promotion P."""
    snapshot = ROOM_MAIL_VPS_APP_SNAPSHOT
    controls = ROOM_MAIL_VPS_CONTROL_FILES
    application = ROOM_MAIL_VPS_APPLICATION_BLOBS
    dependencies = ROOM_MAIL_VPS_DEPENDENCY_BLOBS
    prerequisites = ROOM_MAIL_VPS_PREREQUISITE_BLOBS
    prerequisite = ROOM_MAIL_VPS_PREREQUISITE_SNAPSHOT
    origin = ROOM_MAIL_VPS_APP_ORIGIN
    control_prerequisites = ROOM_MAIL_VPS_CONTROL_PREREQUISITE_BLOBS
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'package.json', 'package-lock.json', 'mobile/package.json',
                                      'mobile/package-lock.json', 'runtime/vps/package.json'}
            and set(prerequisites) == set(ROOM_MAIL_VPS_PREREQUISITE_INPUTS)
            == {'.github/workflows/tickets-bounce-codes-readonly-20261024.yml',
 '.github/workflows/tickets-mail-room-upgrade.yml',
 '.github/workflows/tickets-mail-service-readonly-20261024.yml',
 'docs/operations/historical-bounce-code-inspection.md',
 'docs/operations/mail-room-upgrade.md',
 'docs/operations/mail-service-readonly-inspection.md',
 'ops/email/mailer.py',
 'ops/email/test_mailer.py',
 'ops/email/test_numeric_codes.py',
 'ops/vps/inspect-bounce-codes-readonly.py',
 'ops/vps/inspect-mail-service-readonly.py',
 'ops/vps/test_bounce_codes_readonly.py',
 'ops/vps/test_mail_service_readonly.py',
 'ops/vps/test_mail_upgrade.py',
 'ops/vps/upgrade-room-mail.py'}
            and set(application) == set(ROOM_MAIL_VPS_APPLICATION_INPUTS)
            == {'lib/room-host-first-post.ts',
 'lib/transactional-email.ts',
 'tests/e2e/registration.spec.ts',
 'tests/room-host-first-post.test.ts',
 'tests/transactional-email.test.ts'}
            and ROOM_MAIL_VPS_APP_ORIGIN_PREREQUISITES == {'.github/workflows/tickets-bounce-codes-readonly-20261024.yml',
 '.github/workflows/tickets-mail-service-readonly-20261024.yml',
 'docs/operations/historical-bounce-code-inspection.md',
 'docs/operations/mail-service-readonly-inspection.md',
 'ops/vps/inspect-bounce-codes-readonly.py',
 'ops/vps/inspect-mail-service-readonly.py',
 'ops/vps/test_bounce_codes_readonly.py',
 'ops/vps/test_mail_service_readonly.py'}
            and set(control_prerequisites) == set(ROOM_MAIL_VPS_CONTROL_PREREQUISITE_INPUTS)
            == {".github/workflows/tickets-release-operator-checks.yml", ".github/workflows/tickets-code-release.yml"}
            and not set(control_prerequisites) & (controls | set(dependencies) | set(application) | set(prerequisites))
            and not (controls | set(dependencies)) & (set(application) | set(prerequisites))
            and not set(application) & set(prerequisites),
            "Room VPS mail inventory or scope changed.")
    require(expected == ROOM_MAIL_VPS_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == ROOM_MAIL_VPS_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == ROOM_MAIL_VPS_APP_TREE
            and git("rev-parse", prerequisite + "^{tree}") == ROOM_MAIL_VPS_PREREQUISITE_TREE
            and git("rev-parse", origin + "^{tree}") == ROOM_MAIL_VPS_APP_ORIGIN_TREE,
            "Room VPS mail live or snapshot tree changed.")
    for ancestor, descendant in ((expected, prerequisite), (expected, origin), (origin, snapshot),
                                 (prerequisite, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application) | set(prerequisites),
            "Room VPS mail snapshot differs from its complete reviewed inventory.")
    require(set(git("diff", "--name-only", expected, prerequisite).splitlines()) == set(prerequisites),
            "Room VPS mail prerequisite differs from its complete reviewed inventory.")
    require(set(git("diff", "--name-only", expected, origin).splitlines())
            == set(application) | ROOM_MAIL_VPS_APP_ORIGIN_PREREQUISITES,
            "Room VPS mail original application source inventory changed.")
    verify_changed_modes(expected, origin)
    for name, blob in application.items():
        require(git("ls-tree", origin, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room VPS mail application differs from its original reviewed source: " + name)
    verify_changed_modes(expected, prerequisite)
    verify_changed_modes(expected, snapshot)
    for name, blob in ROOM_MAIL_VPS_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Room VPS mail application input differs from reviewed source: " + name)
    for name, blob in ROOM_MAIL_VPS_PREREQUISITE_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Room VPS mail prerequisite input differs from reviewed source: " + name)
        require(git("ls-tree", prerequisite, "--", name) == "100644 blob " + prerequisites[name] + "\t" + name,
                "Room VPS mail prerequisite snapshot output changed: " + name)
    outputs = {**prerequisites, **application}
    for name, blob in outputs.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room VPS mail snapshot output differs from reviewed source: " + name)
    for name, blob in ROOM_MAIL_VPS_CONTROL_PREREQUISITE_INPUTS.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, prerequisite, origin, snapshot)),
                "Room VPS mail archive workflow input changed: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, prerequisite, origin, snapshot, source),
            "Room VPS mail requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((prerequisite, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls | set(prerequisites) | set(control_prerequisites),
            "Room VPS mail trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls | set(control_prerequisites),
            "Room VPS mail candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(git("ls-tree", trusted, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room VPS mail trusted prerequisite differs from reviewed source: " + name)
    for name, blob in control_prerequisites.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (trusted, source)),
                "Room VPS mail archive workflow output changed: " + name)
    pins = {**outputs, **control_prerequisites}
    for name, blob in outputs.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room VPS mail output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Room VPS mail controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete M/S/C/P diffs freeze every other path, including every workflow.
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "Room VPS mail dependencies must remain unchanged: " + name)
    require(not migration_plan(pins), "Room VPS mail release cannot introduce migrations.")
    return pins


def reviewed_room_mail_focus_application_blobs(expected, source):
    """Bind exact M/S inputs and outputs to independent control C and promotion P."""
    snapshot = ROOM_MAIL_FOCUS_APP_SNAPSHOT
    controls = ROOM_MAIL_FOCUS_CONTROL_FILES
    application = ROOM_MAIL_FOCUS_APPLICATION_BLOBS
    dependencies = ROOM_MAIL_FOCUS_DEPENDENCY_BLOBS
    prerequisites = ROOM_MAIL_FOCUS_PREREQUISITE_BLOBS
    prerequisite = ROOM_MAIL_FOCUS_PREREQUISITE_SNAPSHOT
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'package-lock.json', 'mobile/package.json',
                                      'mobile/package-lock.json', 'runtime/vps/package.json'}
            and set(prerequisites) == set(ROOM_MAIL_FOCUS_PREREQUISITE_INPUTS)
            == {'.github/workflows/puro-first-host-delivery-readonly-20261024.yml',
 '.github/workflows/puro-first-host-recovery-20261024.yml',
 'ops/vps/recover-puro-first-host-20261024.py',
 'ops/vps/test_first_host_recovery.py'}
            and set(application) == set(ROOM_MAIL_FOCUS_APPLICATION_INPUTS)
            == {'.github/workflows/input-modality-checks.yml',
 'app/api/admin/host-pass/route.ts',
 'app/globals.css',
 'app/input-modality.tsx',
 'app/layout.tsx',
 'app/organizer/organizer.css',
 'app/room-features.css',
 'lib/input-modality.ts',
 'lib/room-host-first-post.ts',
 'package.json',
 'playwright.input-modality.config.ts',
 'styles/input-modality.css',
 'tests/e2e/input-modality.spec.ts',
 'tests/event-host-pass.test.ts',
 'tests/input-modality.test.mjs',
 'tests/room-host-first-post.test.ts'}
            and not (controls | set(dependencies)) & (set(application) | set(prerequisites))
            and not set(application) & set(prerequisites),
            "Room/mail focus inventory or scope changed.")
    require(expected == ROOM_MAIL_FOCUS_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == ROOM_MAIL_FOCUS_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == ROOM_MAIL_FOCUS_APP_TREE
            and git("rev-parse", prerequisite + "^{tree}") == ROOM_MAIL_FOCUS_PREREQUISITE_TREE,
            "Room/mail focus live or snapshot tree changed.")
    for ancestor, descendant in ((expected, prerequisite), (prerequisite, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application) | set(prerequisites),
            "Room/mail focus snapshot differs from its complete reviewed inventory.")
    require(set(git("diff", "--name-only", expected, prerequisite).splitlines()) == set(prerequisites),
            "Room/mail focus prerequisite differs from its complete reviewed inventory.")
    verify_changed_modes(expected, prerequisite)
    verify_changed_modes(expected, snapshot)
    for name, blob in ROOM_MAIL_FOCUS_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Room/mail focus application input differs from reviewed source: " + name)
    for name, blob in ROOM_MAIL_FOCUS_PREREQUISITE_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Room/mail focus prerequisite input differs from reviewed source: " + name)
        require(git("ls-tree", prerequisite, "--", name) == "100644 blob " + prerequisites[name] + "\t" + name,
                "Room/mail focus prerequisite snapshot output changed: " + name)
    outputs = {**prerequisites, **application}
    for name, blob in outputs.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room/mail focus snapshot output differs from reviewed source: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, prerequisite, snapshot, source),
            "Room/mail focus requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((prerequisite, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls | set(prerequisites),
            "Room/mail focus trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls,
            "Room/mail focus candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(git("ls-tree", trusted, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room/mail focus trusted prerequisite differs from reviewed source: " + name)
    pins = dict(outputs)
    for name, blob in outputs.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Room/mail focus output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Room/mail focus controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete M/S/C/P diffs freeze every other path, including every workflow.
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "Room/mail focus dependencies must remain unchanged: " + name)
    before = strict_json(git("show", expected + ":package.json"))
    after = strict_json(git("show", source + ":package.json"))
    require(before == strict_json(git("show", trusted + ":package.json")),
            "Room/mail focus controls must preserve the entire root package.")
    registration = "node --test "
    require(before["scripts"]["test:ui"].startswith(registration),
            "Room/mail focus baseline test registration changed.")
    before["scripts"]["test:ui"] = before["scripts"]["test:ui"].replace(
        registration, registration + "tests/input-modality.test.mjs ", 1)
    require(before == after, "Room/mail focus package change is not the exact input-modality test registration.")
    require(not migration_plan(pins), "Room/mail focus release cannot introduce migrations.")
    return pins


def reviewed_first_host_application_blobs(expected, source):
    """Bind exact M/S inputs and outputs to independent control C and promotion P."""
    snapshot = FIRST_HOST_APP_SNAPSHOT
    controls = FIRST_HOST_CONTROL_FILES
    application = FIRST_HOST_APPLICATION_BLOBS
    dependencies = FIRST_HOST_DEPENDENCY_BLOBS
    prerequisites = FIRST_HOST_PREREQUISITE_BLOBS
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'package-lock.json', 'mobile/package.json',
                                      'mobile/package-lock.json', 'runtime/vps/package.json'}
            and set(prerequisites) == set(FIRST_HOST_PREREQUISITE_INPUTS)
            == {".github/workflows/tickets-code-release.yml"}
            and set(application) == set(FIRST_HOST_APPLICATION_INPUTS)
            == {'app/admin/accounts/event-host-pass.tsx',
 'app/admin/accounts/staff-accounts.tsx',
 'app/api/admin/host-pass/route.ts',
 'app/api/customer/host-pass/claim/route.ts',
 'app/api/customer/notifications/route.ts',
 'app/confirmation-notifications.css',
 'app/confirmation-notifications.tsx',
 'app/my-nights/access/page.tsx',
 'app/notifications/notification-feed.tsx',
 'app/room/[slug]/room-client.tsx',
 'app/room/[slug]/room-notifications.tsx',
 'cloudflare-env.d.ts',
 'db/schema.ts',
 'drizzle/0068_room_host_first_posts.sql',
 'drizzle/0069_event_host_pass_invitations.sql',
 'lib/email-delivery.ts',
 'lib/event-host-pass-email.ts',
 'lib/event-host-pass.ts',
 'lib/notifications.ts',
 'lib/room-host-email.ts',
 'lib/room-host-first-post.ts',
 'lib/room-updates.ts',
 'lib/ticket-access-redirect.ts',
 'lib/transactional-email.ts',
 'ops/handover/sqlite-snapshot.mjs',
 'package.json',
 'scripts/customer-email-previews.mjs',
 'scripts/event-host-pass-preview.mjs',
 'tests/e2e/event-host-pass-claim.spec.ts',
 'tests/email-preview/customer-email.spec.ts',
 'tests/event-host-pass-handover.test.mjs',
 'tests/event-host-pass.test.ts',
 'tests/handover-rpc.test.mjs',
 'tests/mobile-ui.test.mjs',
 'tests/room-host-email.test.mjs',
 'tests/room-host-first-post.test.ts',
 'tests/room-host-handover.test.mjs',
 'tests/room-host-push-fence.test.ts',
 'tests/room-host-review.test.ts',
 'worker/background.ts',
 'worker/handover-reconciliation.ts',
 'worker/handover.ts',
 'worker/room-handover.ts',
 'worker/room-return.ts',
 'worker/security-response.ts',
 'worker/the-room.ts'}
            and not (controls | set(dependencies) | set(prerequisites)) & set(application)
            and not (controls | set(dependencies)) & set(prerequisites),
            "First host inventory or scope changed.")
    require(expected == FIRST_HOST_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == FIRST_HOST_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == FIRST_HOST_APP_TREE,
            "First host live or snapshot tree changed.")
    for ancestor, descendant in ((expected, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application),
            "First host snapshot differs from its complete reviewed inventory.")
    verify_changed_modes(expected, snapshot)
    for name, blob in FIRST_HOST_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "First host application input differs from reviewed source: " + name)
    for name, blob in application.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "First host snapshot output differs from reviewed source: " + name)
    for name, blob in FIRST_HOST_PREREQUISITE_INPUTS.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot)),
                "First host workflow prerequisite input changed: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, snapshot, source),
            "First host requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls | set(prerequisites),
            "First host trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls | set(prerequisites),
            "First host candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (trusted, source)),
                "First host workflow prerequisite output changed: " + name)
    pins = {**prerequisites, **application}
    for name, blob in application.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "First host output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "First host controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete M/S/C/P diffs freeze every other path, including every workflow.
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "First host dependencies must remain unchanged: " + name)
    before = strict_json(git("show", expected + ":package.json"))
    after = strict_json(git("show", source + ":package.json"))
    registration = " tests/customer-email-rendering.test.mjs"
    require(before["scripts"]["test:repo"].count(registration) == 1,
            "First host baseline test registration changed.")
    before["scripts"]["test:repo"] = before["scripts"]["test:repo"].replace(
        registration, registration + " tests/room-host-email.test.mjs tests/room-host-handover.test.mjs tests/event-host-pass-handover.test.mjs")
    require(before == after, "First host package change is not the exact three test registrations.")
    before_handover = git("show", expected + ":worker/handover.ts")
    after_handover = git("show", source + ":worker/handover.ts")
    scope_anchor = "  'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT',\n"
    scope_addition = ("  'ROOM_HOST_FIRST_POST_ENABLED', 'ROOM_HOST_FIRST_POST_EVENT_SLUG', "
                      "'ROOM_HOST_FIRST_POST_HOST_ACCOUNT_ID',\n")
    require(before_handover.count(scope_anchor) == 1
            and after_handover == before_handover.replace(scope_anchor, scope_anchor + scope_addition),
            "First host handover change is not the exact three configuration names.")
    require(migration_plan(pins) == [dict(path="drizzle/0068_room_host_first_posts.sql",
            blob="2754afa9baf9c823997986eddfb06a870579134e",
            sha256="36df4f6d0080c64b92a37adecbff99e1968d1b03af4e370957dc8e49f602bcbf",
            schemaSha256="54d86e75418768001f4e37dda81e36f58b85b1156d2675a4c53fd9f0d56c8cb3",
            tables=["room_host_first_posts"]), dict(path="drizzle/0069_event_host_pass_invitations.sql",
            blob="49994f90d3c9bf3bafaf7ba0f510e95323803885",
            sha256="483bd1fe3d8966272469012c73cab6dbf06acfb335ac34cb0feee6dbeda71bda",
            schemaSha256="a2a2adbe30c602029fe2135c486046b706dacc57815f1f837f3bca860d26be3e",
            tables=["event_host_pass_invitations"])],
            "First host requires only its exact additive receipt and invitation migrations.")
    return pins


def reviewed_camera_looks_application_blobs(expected, source):
    """Bind exact M/S inputs and outputs to independent control C and promotion P."""
    snapshot = CAMERA_LOOKS_APP_SNAPSHOT
    controls = CAMERA_LOOKS_CONTROL_FILES
    application = CAMERA_LOOKS_APPLICATION_BLOBS
    dependencies = CAMERA_LOOKS_DEPENDENCY_BLOBS
    prerequisites = CAMERA_LOOKS_PREREQUISITE_BLOBS
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'mobile/package.json', 'mobile/package-lock.json',
                                      'runtime/vps/package.json'}
            and set(prerequisites) == set(CAMERA_LOOKS_PREREQUISITE_INPUTS)
            == {'package.json', 'package-lock.json'}
            and set(application) == set(CAMERA_LOOKS_APPLICATION_INPUTS)
            == {'tests/browser-audit-harness.test.mjs', 'app/room-features.css',
 'app/room/[slug]/flash-camera.tsx',
 'app/room/[slug]/flash-live-preview.tsx',
 'app/room/[slug]/flash-look-picker.tsx',
 'docs/design/flashes-cinematic-filters.md',
 'lib/flash-photo-filters.ts',
 'tests/e2e/flash-camera.spec.ts',
 'tests/flash-camera-state.test.mjs',
 'tests/flash-photo-filters.test.mjs',
 'app/mobile-navigation.tsx',
 'tests/e2e/menu-option-a.spec.ts',
 'tests/e2e/mobile-app-behavior.spec.ts',
 'tests/header-origin-menu.test.mjs'}
            and not (controls | set(dependencies)) & (set(application) | set(prerequisites))
            and not set(application) & set(prerequisites),
            "Camera looks inventory or scope changed.")
    require(expected == CAMERA_LOOKS_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == CAMERA_LOOKS_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == CAMERA_LOOKS_APP_TREE,
            "Camera looks live or snapshot tree changed.")
    for ancestor, descendant in ((expected, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application) | set(prerequisites),
            "Camera looks snapshot differs from its complete reviewed inventory.")
    verify_changed_modes(expected, snapshot)
    for name, blob in CAMERA_LOOKS_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Camera looks application input differs from reviewed source: " + name)
    for name, blob in CAMERA_LOOKS_PREREQUISITE_INPUTS.items():
        require(git("ls-tree", expected, "--", name) == "100644 blob " + blob + "\t" + name,
                "Camera looks prerequisite input differs from reviewed source: " + name)
    outputs = {**prerequisites, **application}
    for name, blob in outputs.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Camera looks snapshot output differs from reviewed source: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, snapshot, source),
            "Camera looks requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls | set(prerequisites),
            "Camera looks trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls,
            "Camera looks candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(git("ls-tree", trusted, "--", name) == "100644 blob " + blob + "\t" + name,
                "Camera looks trusted prerequisite differs from reviewed source: " + name)
    pins = dict(outputs)
    for name, blob in outputs.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Camera looks output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Camera looks controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete M/S/C/P diffs freeze every other path, including every workflow.
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "Camera looks dependencies must remain unchanged: " + name)
    before = strict_json(git("show", expected + ":package.json"))
    control = strict_json(git("show", trusted + ":package.json"))
    require(before["overrides"]["fast-uri"] == "3.1.8"
            and before["overrides"]["undici"] == "7.29.1",
            "Camera looks security prerequisite input versions changed.")
    before["overrides"]["fast-uri"] = "3.1.9"
    before["overrides"]["undici"] = "7.30.1"
    require(before == control, "Camera looks prerequisite is not the exact fast-uri and undici security patch.")
    require(not migration_plan(pins), "Camera looks release cannot introduce migrations.")
    return pins


def reviewed_recovery_audit_application_blobs(expected, source):
    """Bind exact M/S inputs and outputs to independent control C and promotion P."""
    snapshot = RECOVERY_AUDIT_APP_SNAPSHOT
    controls = RECOVERY_AUDIT_CONTROL_FILES
    application = RECOVERY_AUDIT_APPLICATION_BLOBS
    dependencies = RECOVERY_AUDIT_DEPENDENCY_BLOBS
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'package.json', 'package-lock.json', 'mobile/package.json',
                                      'mobile/package-lock.json', 'runtime/vps/package.json'}
            and set(application) == set(RECOVERY_AUDIT_APPLICATION_INPUTS)
            == {'app/my-nights/my-nights-client.tsx', 'tests/browser-audit-harness.test.mjs',
                'tests/e2e/discovery-pass-access.spec.ts', 'tests/e2e/flash-camera.spec.ts',
                'tests/my-nights-refresh.test.mjs'}
            and not (controls | set(dependencies)) & set(application),
            "Recovery/audit inventory or scope changed.")
    require(expected == RECOVERY_AUDIT_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == RECOVERY_AUDIT_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == RECOVERY_AUDIT_APP_TREE,
            "Recovery/audit live or snapshot tree changed.")
    for ancestor, descendant in ((expected, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application),
            "Recovery/audit snapshot differs from its complete reviewed inventory.")
    verify_changed_modes(expected, snapshot)
    for name, blob in RECOVERY_AUDIT_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Recovery/audit application input differs from reviewed source: " + name)
    for name, blob in application.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Recovery/audit snapshot output differs from reviewed source: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, snapshot, source),
            "Recovery/audit requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls,
            "Recovery/audit trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls,
            "Recovery/audit candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    pins = dict(application)
    for name, blob in application.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Recovery/audit output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Recovery/audit controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete M/S/C/P diffs freeze every other path, including every workflow.
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "Recovery/audit dependencies must remain unchanged: " + name)
    require(not migration_plan(pins), "Recovery/audit release cannot introduce migrations.")
    return pins


def reviewed_filters_room_application_blobs(expected, source):
    """Bind exact B/S inputs and outputs to independent control C and promotion P."""
    snapshot = FILTERS_ROOM_APP_SNAPSHOT
    controls = FILTERS_ROOM_CONTROL_FILES
    application = FILTERS_ROOM_APPLICATION_BLOBS
    dependencies = FILTERS_ROOM_DEPENDENCY_BLOBS
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(dependencies) == {'package-lock.json', 'mobile/package-lock.json', 'mobile/package.json'}
            and len(application) == 19 and set(application) == set(FILTERS_ROOM_APPLICATION_INPUTS)
            and not (controls | set(dependencies)) & set(application)
            and 'package.json' in application
            and not any(name.startswith(('.github/', 'mobile/', 'runtime/', 'drizzle/'))
                        for name in application),
            "Filters/Room inventory or scope changed.")
    require(expected == FILTERS_ROOM_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == FILTERS_ROOM_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == FILTERS_ROOM_APP_TREE,
            "Filters/Room live or snapshot tree changed.")
    for ancestor, descendant in ((expected, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, snapshot).splitlines()) == set(application),
            "Filters/Room snapshot differs from its complete reviewed inventory.")
    verify_changed_modes(expected, snapshot)
    for name, blob in FILTERS_ROOM_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Filters/Room application input differs from reviewed source: " + name)
    for name, blob in application.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Filters/Room snapshot output differs from reviewed source: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, snapshot, source),
            "Filters/Room requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls,
            "Filters/Room trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls,
            "Filters/Room candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    pins = dict(application)
    for name, blob in application.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Filters/Room output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Filters/Room controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    # The complete B/S/C/P diffs freeze every other path, including every workflow.
    for name, blob in dependencies.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (expected, snapshot, trusted, source)),
                "Filters/Room dependencies must remain unchanged: " + name)
    before = strict_json(git("show", expected + ":package.json"))
    after = strict_json(git("show", source + ":package.json"))
    for name, append in FILTERS_ROOM_TEST_SCRIPT_APPENDS.items():
        require(isinstance(append, str) and append.startswith(' tests/')
                and name.startswith('test:') and isinstance(before.get('scripts', {}).get(name), str),
                "Filters/Room test registration schema changed.")
        before['scripts'][name] += append
    require(before == after, "Filters/Room package change is not the exact test registration append.")
    require(not migration_plan(pins), "Filters/Room release cannot introduce migrations.")
    return pins


def reviewed_navigation_application_blobs(expected, source):
    """Bind B/S to the exact complete patch, with separately merged controls C."""
    snapshot = NAVIGATION_APP_SNAPSHOT
    controls = NAVIGATION_CONTROL_FILES
    application = NAVIGATION_APPLICATION_BLOBS
    prerequisites = NAVIGATION_PREREQUISITE_BLOBS
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and set(prerequisites) == set(NAVIGATION_PREREQUISITE_INPUTS)
            == {'package.json', 'package-lock.json'}
            and not controls & (set(application) | set(prerequisites))
            and set(application) & set(prerequisites) == {'package.json'},
            "Navigation prerequisite inventory or scope changed.")
    require(expected == NAVIGATION_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == NAVIGATION_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == NAVIGATION_APP_TREE,
            "Navigation live or snapshot tree changed.")
    # P retains S in its graph; a release checkout never depends on a side ref.
    for ancestor, descendant in ((expected, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(application and set(application) == set(NAVIGATION_APPLICATION_INPUTS)
            and set(git("diff", "--name-only", expected, snapshot).splitlines())
            == set(application) | set(prerequisites),
            "Navigation snapshot differs from its complete reviewed inventory.")
    verify_changed_modes(expected, snapshot)
    for name, blob in NAVIGATION_APPLICATION_INPUTS.items():
        entry = git("ls-tree", expected, "--", name)
        require(entry == ("100644 blob " + blob + "\t" + name if blob is not None else ""),
                "Navigation application input differs from reviewed source: " + name)
    for name, blob in NAVIGATION_PREREQUISITE_INPUTS.items():
        require(git("ls-tree", expected, "--", name) == "100644 blob " + blob + "\t" + name,
                "Navigation prerequisite input differs from reviewed source: " + name)
    # The application package has the same patch plus the exact test appends.
    # The lock is shared byte-for-byte by C, S and P.
    outputs = {**prerequisites, **application}
    for name, blob in outputs.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + blob + "\t" + name,
                "Navigation snapshot output differs from reviewed source: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, snapshot, source),
            "Navigation requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, trusted), (trusted, "refs/remotes/origin/main")):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) == controls | set(prerequisites),
            "Navigation trusted controls contain unreviewed changes.")
    require(set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls,
            "Navigation candidate differs from the complete reviewed application patch.")
    verify_changed_modes(expected, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(git("ls-tree", trusted, "--", name) == "100644 blob " + blob + "\t" + name,
                "Navigation trusted prerequisite differs from reviewed source: " + name)
    pins = dict(outputs)
    for name, blob in outputs.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Navigation output differs from its reviewed blob or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Navigation controls differ from their independent trusted entry.")
        pins[name] = git("rev-parse", trusted + ":" + name)
    require(not migration_plan(pins), "Navigation release cannot introduce migrations.")
    return pins


# Exact single-opt-in Yorke Way application and approved patched Node controls.
# C is independently merged on the pinned main snapshot; P adds only S's app
# bytes. This grants no generic path, dependency, configuration or migration waiver.
YORKEWAY_RELEASE_BASELINE = '36c30bd61415460b7383e857b9407bef753185ea'
YORKEWAY_RELEASE_BASE_TREE = '1127bcd09b312cfd22c01d79657ed8de59111fbb'
YORKEWAY_MAIN_SNAPSHOT = 'e6979526d709ac859e54c2af0e63deff698add4f'
YORKEWAY_MAIN_TREE = 'b4b2a76006a4bba3cdd0ea4798874bda0d07aeac'
YORKEWAY_APP_SNAPSHOT = '26422bc7b92cd58a36b899ec48fcc6d70df58a26'
YORKEWAY_APP_TREE = 'fae7582f9c473eb5400b7ad5743b615105b77053'
YORKEWAY_CONTROL_FILES = {'ops/vps/test_code_release.py', 'ops/vps/code-release.py'}
YORKEWAY_MAIN_BLOBS = {'.github/workflows/tickets-room-helper-transport.yml': 'eb6275216ab5c32e47862977d451bbd4da4d18a2',
 'ops/vps/test_code_release.py': 'bbddb86fdd88a72bea8198604e79db82286ef638',
 'tests/test_room_helper_transport.py': 'a7c2934eaf8313812664f94b15a2323d4059ad6c'}
YORKEWAY_APPLICATION_BLOBS = {'.github/workflows/yorkeway-previews.yml': '70c912bc8686da5e1d4d1d94233a6d6b1a8d7b4f',
 'app/admin/yorkeway-audience/page.tsx': '9feba0e450a23e60fa44705293a2ef1f37d0acc9',
 'app/admin/yorkeway-audience/yorkeway-audience.tsx': 'b02d3ed480edd4b6cd05e391ec1bd6948fe59ddf',
 'app/api/admin/yorkeway-audience/route.ts': '24ffa7eec2a1170a8b0d19119ff4a333c7af9416',
 'app/api/yorkeway/route.ts': '92c1450d97650097625d658576235f7a1ae79581',
 'app/api/yorkeway/withdraw/route.ts': '2d0bf774471a20251291d4c6ffaa1cf5b0f2bb8d',
 'app/customer-dock.tsx': 'd9f2934ef94ce8c663dba8ccbcfeaac255316a6e',
 'app/privacy/page.tsx': '56dd2eaa164411094d10286fc9717c0c9723abcd',
 'app/scan/scanner.tsx': 'd149ad781428b6c01f5bb249bc8a77b2123ba730',
 'app/the-yorke-way/layout.tsx': '96c887fbd4f9e0189b17f4fcc070ac4ecceeaf44',
 'app/the-yorke-way/page.tsx': '6555ff94c27cb4c0d6ad634feb187487d8b3ced4',
 'app/the-yorke-way/signup.tsx': '54b29b904cd013ff8bb3ff4f659ad30f748c1c54',
 'app/the-yorke-way/token-action.tsx': 'f4926f53544ce25832af78781c86a9971c6c3304',
 'app/the-yorke-way/unsubscribe/page.tsx': 'e8a909b97555b3cfb83f43dc7b0eeb9f531cb38f',
 'app/the-yorke-way/yorke-brand.tsx': '1556cf946cd0c3eb0b6e6ccee2b0cac3c602fd35',
 'app/the-yorke-way/yorke-way.css': '489cc4844cd11d0516ce4100c702a1cbaaf01274',
 'app/workspace-chrome.tsx': '37809241b7bb6f79a63b1beb12642959a73df7f0',
 'db/schema.ts': '3110f1440361a2e52d54e34b6546252342aa8615',
 'docs/operations/yorkeway-early-access.md': 'd189aad0b0854633e6ad18a342c44c5bf7304b9e',
 'drizzle/0070_yorkeway_early_access.sql': '812f1a2ad2f8e58f725d32757c6a0aba524972f5',
 'lib/customer-email.ts': 'f178111b286d84443dc2ebbb70f41cd8b5d44b93',
 'lib/email-delivery.ts': '1762e109dd294111287f5b07acc10e2c5931fd03',
 'lib/preview-cleanup.ts': '895e944cf54fd01ddd5f8a2c3043459ff10adaba',
 'lib/staff-roles.ts': '74b2dda9b333bec05bbc3061f25eea824551d599',
 'lib/yorkeway-early-access.ts': 'c0fb85c564cb84623173bbf410a5e100529ae07e',
 'public/hosts/the-yorke-way-email.png': '5d59edbfe3ee959b61760c4e9465b3c96097c3d9',
 'scripts/prepare-registration-browser-fixture.mjs': '5d49aebfee687434c862995af02e644e21bf419f',
 'scripts/yorkeway-previews.mjs': 'dd7ed15ea7bda2bf579d74d9cf3b886ef9137902',
 'tests/e2e/host-profile.spec.ts': 'c2639565bdafaa37beb2633e6432a95a81cabe1f',
 'tests/mobile-ui.test.mjs': '5db100e05ea4e13f4886b4dee7fe3ac2057718f3',
 'tests/registrations.test.ts': '99f771278704a5936e6d9791944dee7991ab3366',
 'tests/scanner-session-client.test.mjs': '370eec7c010f1d4c06be9f35fd02581469c807ad',
 'tests/yorkeway-early-access.test.ts': '61ec2274ea43dfb365c341b9fab94e2bed4b2907'}
YORKEWAY_CONTROL_BLOBS = {'.github/workflows/android-release.yml': 'ff22317244e60ff2a14b1f5144d26763cd718e97',
 '.github/workflows/booking-consent-previews.yml': '5ebf94ff4d93e263bb8c43f2c1074dc785bd3bc5',
 '.github/workflows/browser-audit.yml': '5da482ecf6c528672b4eb8cd1db13b09eee5ac34',
 '.github/workflows/browser-followup.yml': '3ccfe2fbf5eef9d453d69db33971d6df35f846f3',
 '.github/workflows/candidate-checks.yml': 'c45d7dae42734fbbc8919435c16473115bf8f06c',
 '.github/workflows/candidate-parallel-checks.yml': '19c44c8a0f569c1ae4ebf4e694987946fded2fd0',
 '.github/workflows/cinco-confirmation-release-20261019.yml': '74de2fb8f81cd6b307726f2a3999ad1189a2656f',
 '.github/workflows/customer-email-previews.yml': '80f0f8c13b1849701aa6dcab4275904fbeef2732',
 '.github/workflows/d1-recovery-rehearsal.yml': '9dad97c137e0c3796513f57d2c2681e1d4af7d5e',
 '.github/workflows/dependency-security.yml': '6007258c74d03c80bb4610640e15f1479740d856',
 '.github/workflows/deploy.yml': 'b18eb81d65fd5a93fabebe7ae98c6cf99067076e',
 '.github/workflows/event-capacity.yml': '50f9ec58b466ba4b679da8acf891016e68c43579',
 '.github/workflows/fallback-infrastructure.yml': 'd958b6fa9e7764917791ef3093db657ce15985ca',
 '.github/workflows/full-audit-capacity.yml': '507041f4c51a58f32820adf4d0fccc3a67627cc4',
 '.github/workflows/handover-preflight.yml': 'a26ce0eaad2984caf9a137b2ea33c64a7595cbf1',
 '.github/workflows/handover-return-diagnose.yml': 'a2114b798f788379deed067a8ca531420119df20',
 '.github/workflows/handover-return-prepare.yml': '4cfcb4543d405f61f37d917b6c8baeb373d2eb24',
 '.github/workflows/handover-return-verify.yml': '2077acba8c886bfc1ed92ad9afd0ca02cba1a964',
 '.github/workflows/handover-tools.yml': 'e68a712931374eb7bdd318bb631469d3011f6b22',
 '.github/workflows/hosted-capacity.yml': '1ba1ce79dfcffe1bd78d367197d385f9ae57a3a6',
 '.github/workflows/input-modality-checks.yml': '0b3f912c08daf5fc9fe6eb626c16b8b4f0467c58',
 '.github/workflows/ios-release.yml': '45b6e424d350e0a7a991d95ad61fffc8667c0774',
 '.github/workflows/iphone-layouts.yml': 'b596a2b98a2c174523de26c2757f0af6585d0094',
 '.github/workflows/marketing-connection.yml': '06dd5680dc6790d6464636d3e6436caff67f9f77',
 '.github/workflows/native-apps.yml': 'd95f31938c1dbb0ce8e6818a3ceb7eecd0852fac',
 '.github/workflows/preview-data-inventory.yml': '300d1707f12bb4c8c71be0dab813d140b0b6334d',
 '.github/workflows/puro-access-release-20261019.yml': 'bbb319a7598fbce4cd99d3344b37893f75a3e5bf',
 '.github/workflows/tickets-code-release.yml': '227200c0e27f4c0d207ebacc66083bb44b8afc44',
 '.github/workflows/tickets-room-helper-transport.yml': '216b30db72dff72c66fdfaea7fa123cf1ccd4a23',
 '.github/workflows/vps-runtime.yml': '06bdc48477eb0977ed471e549630bd6070758a95',
 'ops/vps/audit-readiness.py': '2cc3374dade0210e76b386ce7387cd51fdc02f05',
 'ops/vps/test_audit_readiness.py': '7a431017c03e99ad0b358b17399b1313cd935606',
 'ops/vps/test_first_host_recovery.py': '9f9579d7ffa30b54249a5126b85f60032c9f7d05',
 'ops/vps/test_runtime_workflow_contract.py': 'c9620eeb200133ee94c76accc5328ecce28b4b75',
 'ops/vps/test_yorkeway_release.py': '79548763aa68c226943f3f20908f754154e0e196',
 'scripts/prepare-registration-browser-fixture.mjs': '5d49aebfee687434c862995af02e644e21bf419f',
 'tests/e2e/event-details.spec.ts': '87403b730d77d31ad9eec872a5ff237ccd290541',
 'tests/e2e/host-profile.spec.ts': 'c2639565bdafaa37beb2633e6432a95a81cabe1f',
 'tests/test_room_helper_transport.py': 'b9c168fbf7392e1f0de926e204d7077c31a43659'}
YORKEWAY_SHARED_FILES = {'scripts/prepare-registration-browser-fixture.mjs', 'tests/e2e/host-profile.spec.ts'}
YORKEWAY_SCHEMA_PATH = "drizzle/0070_yorkeway_early_access.sql"

def reviewed_yorkeway_application_blobs(expected, source):
    """Require complete exact M/A/S/C/P inventories and independent trusted C."""
    main = YORKEWAY_MAIN_SNAPSHOT
    snapshot = YORKEWAY_APP_SNAPSHOT
    controls = YORKEWAY_CONTROL_FILES
    application = YORKEWAY_APPLICATION_BLOBS
    prerequisites = YORKEWAY_CONTROL_BLOBS
    require(controls == {'ops/vps/test_code_release.py', 'ops/vps/code-release.py'}
            and set(application) == {'.github/workflows/yorkeway-previews.yml',
 'app/admin/yorkeway-audience/page.tsx',
 'app/admin/yorkeway-audience/yorkeway-audience.tsx',
 'app/api/admin/yorkeway-audience/route.ts',
 'app/api/yorkeway/route.ts',
 'app/api/yorkeway/withdraw/route.ts',
 'app/customer-dock.tsx',
 'app/privacy/page.tsx',
 'app/scan/scanner.tsx',
 'app/the-yorke-way/layout.tsx',
 'app/the-yorke-way/page.tsx',
 'app/the-yorke-way/signup.tsx',
 'app/the-yorke-way/token-action.tsx',
 'app/the-yorke-way/unsubscribe/page.tsx',
 'app/the-yorke-way/yorke-brand.tsx',
 'app/the-yorke-way/yorke-way.css',
 'app/workspace-chrome.tsx',
 'db/schema.ts',
 'docs/operations/yorkeway-early-access.md',
 'drizzle/0070_yorkeway_early_access.sql',
 'lib/customer-email.ts',
 'lib/email-delivery.ts',
 'lib/preview-cleanup.ts',
 'lib/staff-roles.ts',
 'lib/yorkeway-early-access.ts',
 'public/hosts/the-yorke-way-email.png',
 'scripts/prepare-registration-browser-fixture.mjs',
 'scripts/yorkeway-previews.mjs',
 'tests/e2e/host-profile.spec.ts',
 'tests/mobile-ui.test.mjs',
 'tests/registrations.test.ts',
 'tests/scanner-session-client.test.mjs',
 'tests/yorkeway-early-access.test.ts'}
            and set(prerequisites) == {'.github/workflows/android-release.yml',
 '.github/workflows/booking-consent-previews.yml',
 '.github/workflows/browser-audit.yml',
 '.github/workflows/browser-followup.yml',
 '.github/workflows/candidate-checks.yml',
 '.github/workflows/candidate-parallel-checks.yml',
 '.github/workflows/cinco-confirmation-release-20261019.yml',
 '.github/workflows/customer-email-previews.yml',
 '.github/workflows/d1-recovery-rehearsal.yml',
 '.github/workflows/dependency-security.yml',
 '.github/workflows/deploy.yml',
 '.github/workflows/event-capacity.yml',
 '.github/workflows/fallback-infrastructure.yml',
 '.github/workflows/full-audit-capacity.yml',
 '.github/workflows/handover-preflight.yml',
 '.github/workflows/handover-return-diagnose.yml',
 '.github/workflows/handover-return-prepare.yml',
 '.github/workflows/handover-return-verify.yml',
 '.github/workflows/handover-tools.yml',
 '.github/workflows/hosted-capacity.yml',
 '.github/workflows/input-modality-checks.yml',
 '.github/workflows/ios-release.yml',
 '.github/workflows/iphone-layouts.yml',
 '.github/workflows/marketing-connection.yml',
 '.github/workflows/native-apps.yml',
 '.github/workflows/preview-data-inventory.yml',
 '.github/workflows/puro-access-release-20261019.yml',
 '.github/workflows/tickets-code-release.yml',
 '.github/workflows/tickets-room-helper-transport.yml',
 '.github/workflows/vps-runtime.yml',
 'ops/vps/audit-readiness.py',
 'ops/vps/test_audit_readiness.py',
 'ops/vps/test_first_host_recovery.py',
 'ops/vps/test_runtime_workflow_contract.py',
 'ops/vps/test_yorkeway_release.py',
 'scripts/prepare-registration-browser-fixture.mjs',
 'tests/e2e/event-details.spec.ts',
 'tests/e2e/host-profile.spec.ts',
 'tests/test_room_helper_transport.py'}
            and not controls & (set(application) | set(prerequisites))
            and set(application) & set(prerequisites) == YORKEWAY_SHARED_FILES
            == {'scripts/prepare-registration-browser-fixture.mjs', 'tests/e2e/host-profile.spec.ts'}
            and all(application[name] == prerequisites[name] for name in YORKEWAY_SHARED_FILES),
            "Yorkeway release inventory or scope changed.")
    require(expected == YORKEWAY_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == YORKEWAY_RELEASE_BASE_TREE
            and git("rev-parse", main + "^{tree}") == YORKEWAY_MAIN_TREE
            and git("rev-parse", snapshot + "^{tree}") == YORKEWAY_APP_TREE,
            "Yorkeway release live, main or application snapshot tree changed.")
    for ancestor, descendant in ((expected, main), (main, snapshot), (snapshot, source)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, main).splitlines()) == set(YORKEWAY_MAIN_BLOBS)
            and set(git("diff", "--name-only", main, snapshot).splitlines()) == set(application),
            "Yorkeway historical main or application snapshot inventory changed.")
    verify_changed_modes(expected, main)
    verify_changed_modes(main, snapshot)
    for revision, outputs in ((main, YORKEWAY_MAIN_BLOBS), (snapshot, application)):
        for name, blob in outputs.items():
            require(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name,
                    "Yorkeway reviewed snapshot bytes or mode changed: " + name)
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, main, snapshot, source),
            "Yorkeway requires independent merged controls.")
    verify_trusted_operator(source)
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", main, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", main, trusted).splitlines()) == controls | set(prerequisites)
            and set(git("diff", "--name-only", trusted, source).splitlines()) == set(application) - YORKEWAY_SHARED_FILES
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls | (set(prerequisites) - YORKEWAY_SHARED_FILES),
            "Yorkeway controls or promotion differ from their complete reviewed inventories.")
    verify_changed_modes(main, trusted)
    verify_changed_modes(trusted, source)
    for name, blob in prerequisites.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + blob + "\t" + name
                    for revision in (trusted, source)),
                "Yorkeway control prerequisite differs from reviewed bytes or mode: " + name)
    pins = {**YORKEWAY_MAIN_BLOBS, **application, **prerequisites}
    for name, blob in application.items():
        require(git("ls-tree", source, "--", name) == "100644 blob " + blob + "\t" + name,
                "Yorkeway application differs from reviewed bytes or mode: " + name)
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Yorkeway candidate controls differ from independent trusted controls: " + name)
        pins[name] = entry.split()[2]
    require(migration_plan(pins) == yorkeway_migration_plan(),
            "Yorkeway permits only its exact additive signup migration.")
    return pins


def yorkeway_migration_plan():
    """Independent literal pins prevent a changed registry extending this family."""
    return [dict(path=YORKEWAY_SCHEMA_PATH, blob='812f1a2ad2f8e58f725d32757c6a0aba524972f5', sha256='d2342cf62ce76df40c3750c9ecc10041b93f6c9b24d8f9861708fc306c954e04', schemaSha256='1d8bb11bbb8e0eb2eb0b9807632b12db6ac82a92a90a4f4c30bf2015e4c786a0', tables=['yorkeway_early_access'])]


OWNER_PUSH_RELEASE_BASELINE = '3ba45d0831d130949d7d0cd50e3abbcc4432f8cd'
OWNER_PUSH_BASE_TREE = 'e98c6b563ab1b8092154d3c6c956e4ce18d2339b'
OWNER_PUSH_APP_SNAPSHOT = '1864c4e9687fdabf0e0f2f47463e8fb714952582'
OWNER_PUSH_APP_TREE = '67dbe2ec7da0abd75739da6334d356e125e96a09'
OWNER_PUSH_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_yorkeway_release.py', 'ops/vps/test_code_release.py'}
OWNER_PUSH_APPLICATION_BLOBS = {'app/organizer/workspace/host-rsvp-alerts.tsx': 'a000af310eed3c14a7568d85189fb2f47ff65377',
 'app/the-yorke-way/page.tsx': 'd3ed72340d07ce98f2b377041e8040289799e315',
 'app/the-yorke-way/yorke-motion.tsx': '54d5915443f5678b4c7aee85e9d61d5764c5918c',
 'app/the-yorke-way/yorke-way.css': 'ecbed2245fd5ceba3cfd52672f3eb96fa453e3ed',
 'docs/operations/yorkeway-owner-notifications.md': '1d5814083c9385337e4cac5804d852e78bddac3f',
 'drizzle/0071_yorkeway_owner_push.sql': 'bcf9b06657a8c546e59cc87de51c63204cdca920',
 'lib/brand-arrival.ts': '5053e246614fac432deb641405a37e514512fd5d',
 'lib/transactional-email.ts': '3268b4ec5429b48b53fe552a34064128c1868d44',
 'lib/yorke-motion.ts': '33bdb24bdee95c2e5cffa508a70af784db5f2fcf',
 'lib/yorkeway-early-access.ts': 'e8e2276a58a8a36eee656105d9074a29b96fb879',
 'lib/yorkeway-owner-push.ts': '30aa3241bcbd71c8fe83be0732704870bce676d5',
 'package.json': '80fa4312aef9ac25b97020447bf5a1c29de576b4',
 'public/sw.js': '3f1e2b2eb4d06ed5fd5a1a930110a12dddd67a20',
 'scripts/yorke-motion-checks.mjs': '234b0c9fde8d8e1a4270f9c34a624bf4390d1435',
 'scripts/yorkeway-previews.mjs': 'bce92a5407eb5f0ecb64c910a54652babfba1850',
 'tests/brand-arrival.test.mjs': '762dfbb527595b730ab8bb096ae71d7624513b5d',
 'tests/owner-notification-wiring.test.mjs': 'e29194209f35a503983a609d194cee53ffa30bcf',
 'tests/yorke-motion.test.mjs': '3d708aa6e17f829b848b16c2d97de0ce21bd6f36',
 'tests/yorkeway-early-access.test.ts': 'ca78e2ec2ee1dad9852988953ddc01d323d2a309',
 'tests/yorkeway-owner-push.test.ts': '23606a9837e22ce708654b004052cfcb295dbc78',
 'worker/background.ts': 'e0054f763f7c84ad4ba5f30b46daec5665bd6ccb'}
OWNER_PUSH_PREREQUISITE_BLOBS = {'.github/workflows/tickets-yorkeway-mail-inspect.yml': '19798f30a2d824ac18b38a49efe44412cbe971a3',
 '.github/workflows/tickets-yorkeway-mail-upgrade.yml': '038852c4e78e28fe30cf2faeea072f373b315da7',
 'ops/email/mailer.py': 'e5abf1bda64ea8b3b6829df09eed22bf81ac78bb',
 'ops/email/test_mailer.py': '45d0ee9bb5ca54617a44c40a8038e2fedf164484',
 'ops/email/test_numeric_codes.py': 'a7b2c0515a23e187f51a8122a9427a78d83a9af4',
 'ops/vps/test_mail_upgrade.py': 'bed5cdca2491fe06345044f395721d82b09029e0',
 'ops/vps/test_yorkeway_mail_upgrade.py': 'e3cfbdcb713204e0c71c13ff40fb3d4eb3bf5c89',
 'ops/vps/upgrade-yorkeway-mail.py': '9c3fc4896f10e25eb61b7937eea2035b0757ad4f',
 'tests/e2e/event-details.spec.ts': '3c34fe1c0a93d80803017d8e77851462250e05d0'}
OWNER_PUSH_MAIL_REVISION = 'a06a7b0e80ae04fcf2d31e85f786e94b5dad28c1'
OWNER_PUSH_MAIL_SOURCE_SHA256 = 'acabd6ce85a04cdb59de4d93f2d248749e4af566e558cb39dc97d5307b1bb455'
OWNER_PUSH_SCHEMA_PATH = 'drizzle/0071_yorkeway_owner_push.sql'


def owner_push_migration_plan():
    """Only this new empty outbox; no signup backfill or existing-row mutation."""
    return [dict(path=OWNER_PUSH_SCHEMA_PATH, **{'blob': 'bcf9b06657a8c546e59cc87de51c63204cdca920', 'sha256': '532c87fb7dfc9112f00be309aafa9238c3991e7ab002c7d648b309b6d6175803', 'schemaSha256': '82a5a374798a76a283d4b47a7579f937df57c969f753cc590d2f6cc2aaf71ab5', 'tables': ['yorkeway_owner_push_deliveries']})]


def reviewed_owner_push_application_blobs(expected, source):
    """Bind the owner-only push increment to independent exact C/S/P inventories."""
    controls = OWNER_PUSH_CONTROL_FILES
    application = OWNER_PUSH_APPLICATION_BLOBS
    prerequisites = OWNER_PUSH_PREREQUISITE_BLOBS
    supporting = controls | set(prerequisites)
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_yorkeway_release.py', 'ops/vps/test_code_release.py'}
            and set(application) == {'tests/brand-arrival.test.mjs', 'app/organizer/workspace/host-rsvp-alerts.tsx', 'lib/yorkeway-owner-push.ts', 'tests/yorkeway-early-access.test.ts', 'drizzle/0071_yorkeway_owner_push.sql', 'lib/transactional-email.ts', 'scripts/yorkeway-previews.mjs', 'public/sw.js', 'scripts/yorke-motion-checks.mjs', 'lib/yorkeway-early-access.ts', 'docs/operations/yorkeway-owner-notifications.md', 'app/the-yorke-way/yorke-motion.tsx', 'lib/brand-arrival.ts', 'tests/yorke-motion.test.mjs', 'tests/yorkeway-owner-push.test.ts', 'lib/yorke-motion.ts', 'worker/background.ts', 'app/the-yorke-way/page.tsx', 'package.json', 'app/the-yorke-way/yorke-way.css', 'tests/owner-notification-wiring.test.mjs'}
            and set(prerequisites) == {'ops/email/test_mailer.py', 'ops/email/test_numeric_codes.py', 'ops/vps/test_mail_upgrade.py', 'ops/vps/test_yorkeway_mail_upgrade.py', '.github/workflows/tickets-yorkeway-mail-inspect.yml', '.github/workflows/tickets-yorkeway-mail-upgrade.yml', 'ops/vps/upgrade-yorkeway-mail.py', 'tests/e2e/event-details.spec.ts', 'ops/email/mailer.py'}
            and not controls & set(application)
            and not set(prerequisites) & (controls | set(application)),
            "Owner push release inventory or scope changed.")
    require(expected == OWNER_PUSH_RELEASE_BASELINE
            and git("rev-parse", expected + "^{tree}") == OWNER_PUSH_BASE_TREE
            and git("rev-parse", OWNER_PUSH_APP_SNAPSHOT + "^{tree}") == OWNER_PUSH_APP_TREE,
            "Owner push baseline or application snapshot tree changed.")
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, OWNER_PUSH_APP_SNAPSHOT, source),
            "Owner push requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, OWNER_PUSH_APP_SNAPSHOT), (expected, trusted),
                                 (OWNER_PUSH_APP_SNAPSHOT, source), (OWNER_PUSH_MAIL_REVISION, trusted)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, OWNER_PUSH_APP_SNAPSHOT).splitlines()) == set(application)
            and set(git("diff", "--name-only", expected, trusted).splitlines()) == supporting
            and set(git("diff", "--name-only", trusted, source).splitlines()) == set(application)
            and set(git("diff", "--name-only", OWNER_PUSH_APP_SNAPSHOT, source).splitlines()) == supporting,
            "Owner push controls or application differ from complete reviewed inventories.")
    for before, after in ((expected, OWNER_PUSH_APP_SNAPSHOT), (expected, trusted), (trusted, source)):
        verify_changed_modes(before, after)
    pins = dict(application)
    for name, reviewed in application.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + reviewed + "\t" + name
                    for revision in (OWNER_PUSH_APP_SNAPSHOT, source)),
                "Owner push application differs from reviewed bytes or mode: " + name)
    for name, reviewed in prerequisites.items():
        require(all(git("ls-tree", revision, "--", name) == "100644 blob " + reviewed + "\t" + name
                    for revision in (trusted, source)),
                "Owner push operational prerequisite differs from exact reviewed bytes: " + name)
        pins[name] = reviewed
    for name in sorted(controls):
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Owner push candidate controls differ from independent trusted controls: " + name)
        pins[name] = entry.split()[2]
    require(migration_plan(pins) == owner_push_migration_plan(),
            "Owner push permits only its exact additive outbox migration.")
    return pins


SECURITY_LIVE_BASELINE = '3ba45d0831d130949d7d0cd50e3abbcc4432f8cd'
SECURITY_RELEASE_BASE = '52dc52fe62f709c82224df33688cbba7c4e62349'
SECURITY_RELEASE_BASE_TREE = '487cf9b8734aadf830389390b581c3ee7031901c'
SECURITY_BASE_BLOBS = {'.github/workflows/tickets-yorkeway-mail-inspect.yml': '19798f30a2d824ac18b38a49efe44412cbe971a3',
 '.github/workflows/tickets-yorkeway-mail-upgrade.yml': '038852c4e78e28fe30cf2faeea072f373b315da7',
 'app/organizer/workspace/host-rsvp-alerts.tsx': 'a000af310eed3c14a7568d85189fb2f47ff65377',
 'app/the-yorke-way/page.tsx': 'd3ed72340d07ce98f2b377041e8040289799e315',
 'app/the-yorke-way/yorke-motion.tsx': '54d5915443f5678b4c7aee85e9d61d5764c5918c',
 'app/the-yorke-way/yorke-way.css': 'ecbed2245fd5ceba3cfd52672f3eb96fa453e3ed',
 'docs/operations/yorkeway-owner-notifications.md': '1d5814083c9385337e4cac5804d852e78bddac3f',
 'drizzle/0071_yorkeway_owner_push.sql': 'bcf9b06657a8c546e59cc87de51c63204cdca920',
 'lib/brand-arrival.ts': '5053e246614fac432deb641405a37e514512fd5d',
 'lib/transactional-email.ts': '3268b4ec5429b48b53fe552a34064128c1868d44',
 'lib/yorke-motion.ts': '33bdb24bdee95c2e5cffa508a70af784db5f2fcf',
 'lib/yorkeway-early-access.ts': 'e8e2276a58a8a36eee656105d9074a29b96fb879',
 'lib/yorkeway-owner-push.ts': '30aa3241bcbd71c8fe83be0732704870bce676d5',
 'ops/email/mailer.py': 'e5abf1bda64ea8b3b6829df09eed22bf81ac78bb',
 'ops/email/test_mailer.py': '45d0ee9bb5ca54617a44c40a8038e2fedf164484',
 'ops/email/test_numeric_codes.py': 'a7b2c0515a23e187f51a8122a9427a78d83a9af4',
 'ops/vps/code-release.py': '1cb80310e216ed7991c4f6a98cad0f5fa8eb7444',
 'ops/vps/test_code_release.py': '543d015e9e945664e3825ecb0957c8c2a191244d',
 'ops/vps/test_mail_upgrade.py': 'bed5cdca2491fe06345044f395721d82b09029e0',
 'ops/vps/test_yorkeway_mail_upgrade.py': 'e3cfbdcb713204e0c71c13ff40fb3d4eb3bf5c89',
 'ops/vps/test_yorkeway_release.py': '3b98c6e268f21c8eea74928e63034095e6f2d97e',
 'ops/vps/upgrade-yorkeway-mail.py': '9c3fc4896f10e25eb61b7937eea2035b0757ad4f',
 'package.json': '80fa4312aef9ac25b97020447bf5a1c29de576b4',
 'public/sw.js': '3f1e2b2eb4d06ed5fd5a1a930110a12dddd67a20',
 'scripts/yorke-motion-checks.mjs': '234b0c9fde8d8e1a4270f9c34a624bf4390d1435',
 'scripts/yorkeway-previews.mjs': 'bce92a5407eb5f0ecb64c910a54652babfba1850',
 'tests/brand-arrival.test.mjs': '762dfbb527595b730ab8bb096ae71d7624513b5d',
 'tests/e2e/event-details.spec.ts': '3c34fe1c0a93d80803017d8e77851462250e05d0',
 'tests/owner-notification-wiring.test.mjs': 'e29194209f35a503983a609d194cee53ffa30bcf',
 'tests/yorke-motion.test.mjs': '3d708aa6e17f829b848b16c2d97de0ce21bd6f36',
 'tests/yorkeway-early-access.test.ts': 'ca78e2ec2ee1dad9852988953ddc01d323d2a309',
 'tests/yorkeway-owner-push.test.ts': '23606a9837e22ce708654b004052cfcb295dbc78',
 'worker/background.ts': 'e0054f763f7c84ad4ba5f30b46daec5665bd6ccb'}
SECURITY_PATCH_SNAPSHOT = '0643ce2ee005d0285180e4e7058af2b8c01f4bd5'
SECURITY_PATCH_TREE = '3f261ab4e01f5327468b6f5e2a36883df9969a2a'
SECURITY_PATCH_BLOBS = {'package-lock.json': 'b140ccc0ad69811d614050717352dd80d757dc83',
 'package.json': '53d147f0d7b00eb21b8194a13d5d207559498790',
 'tests/repository-boundaries.test.mjs': 'c97f1cb3ff0f3b5607a0d7b15611cdbf960d27cc'}
SECURITY_CONTROL_FILES = {'ops/vps/test_code_release.py', 'ops/vps/test_yorkeway_release.py', 'ops/vps/code-release.py'}


def security_release_paths():
    return set(SECURITY_BASE_BLOBS) | set(SECURITY_PATCH_BLOBS) | SECURITY_CONTROL_FILES


def reviewed_yorkeway_security_blobs(expected, source):
    """Exact patched successor to the already reviewed, not-yet-deployed release."""
    base, snapshot = SECURITY_RELEASE_BASE, SECURITY_PATCH_SNAPSHOT
    patch, controls = SECURITY_PATCH_BLOBS, SECURITY_CONTROL_FILES
    require(expected == SECURITY_LIVE_BASELINE
            and git("rev-parse", expected + "^{tree}") == OWNER_PUSH_BASE_TREE
            and git("rev-parse", base + "^{tree}") == SECURITY_RELEASE_BASE_TREE
            and git("rev-parse", snapshot + "^{tree}") == SECURITY_PATCH_TREE,
            "Yorke Way security release baseline or snapshot changed.")
    require(controls == {'ops/vps/test_code_release.py', 'ops/vps/test_yorkeway_release.py', 'ops/vps/code-release.py'} and set(patch) == {'package-lock.json', 'tests/repository-boundaries.test.mjs', 'package.json'}
            and set(SECURITY_BASE_BLOBS) == {'ops/vps/test_mail_upgrade.py', 'app/the-yorke-way/yorke-motion.tsx', 'tests/yorkeway-owner-push.test.ts', 'ops/vps/code-release.py', 'tests/e2e/event-details.spec.ts', 'tests/brand-arrival.test.mjs', 'ops/vps/upgrade-yorkeway-mail.py', 'ops/email/mailer.py', 'lib/yorkeway-early-access.ts', 'tests/owner-notification-wiring.test.mjs', 'tests/yorkeway-early-access.test.ts', 'docs/operations/yorkeway-owner-notifications.md', 'worker/background.ts', 'scripts/yorkeway-previews.mjs', 'scripts/yorke-motion-checks.mjs', 'lib/yorkeway-owner-push.ts', 'drizzle/0071_yorkeway_owner_push.sql', 'ops/vps/test_yorkeway_mail_upgrade.py', 'ops/vps/test_yorkeway_release.py', 'lib/transactional-email.ts', 'public/sw.js', 'app/the-yorke-way/page.tsx', 'ops/email/test_numeric_codes.py', '.github/workflows/tickets-yorkeway-mail-inspect.yml', 'tests/yorke-motion.test.mjs', 'ops/vps/test_code_release.py', '.github/workflows/tickets-yorkeway-mail-upgrade.yml', 'lib/yorke-motion.ts', 'lib/brand-arrival.ts', 'app/organizer/workspace/host-rsvp-alerts.tsx', 'app/the-yorke-way/yorke-way.css', 'package.json', 'ops/email/test_mailer.py'}
            and not controls & set(patch), "Yorke Way security release scope changed.")
    trusted = os.environ.get("BECORE_TRUSTED_BASE", "")
    require(SHA.fullmatch(trusted) and trusted not in (expected, base, snapshot, source),
            "Yorke Way security release requires independent merged controls.")
    verify_trusted_operator(source)
    for ancestor, descendant in ((expected, base), (base, snapshot), (snapshot, trusted),
                                 (snapshot, source), (OWNER_PUSH_MAIL_REVISION, base)):
        subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", ancestor, descendant],
                       check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, base).splitlines()) == set(SECURITY_BASE_BLOBS)
            and set(git("diff", "--name-only", base, snapshot).splitlines()) == set(patch)
            and set(git("diff", "--name-only", snapshot, trusted).splitlines()) == controls
            and not git("diff", "--name-only", trusted, source)
            and git("rev-parse", trusted + "^{tree}") == git("rev-parse", source + "^{tree}")
            and set(git("diff", "--name-only", snapshot, source).splitlines()) == controls,
            "Yorke Way security release differs from exact base, patch or control inventories.")
    for before, after in ((expected, base), (base, snapshot), (snapshot, trusted), (trusted, source)):
        verify_changed_modes(before, after)
    pins = dict(SECURITY_BASE_BLOBS)
    for name, reviewed in SECURITY_BASE_BLOBS.items():
        require(git("ls-tree", base, "--", name) == "100644 blob " + reviewed + "\t" + name,
                "Yorke Way security release base bytes changed: " + name)
    pins.update(patch)
    for name, reviewed in pins.items():
        if name not in controls:
            require(git("ls-tree", source, "--", name) == "100644 blob " + reviewed + "\t" + name,
                    "Yorke Way patched candidate bytes or mode changed: " + name)
    for name, reviewed in patch.items():
        require(git("ls-tree", snapshot, "--", name) == "100644 blob " + reviewed + "\t" + name,
                "Yorke Way security patch differs from reviewed bytes: " + name)
    for name in controls:
        entry = git("ls-tree", trusted, "--", name)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(name), entry)
                and git("ls-tree", source, "--", name) == entry,
                "Yorke Way security controls differ from independently trusted bytes: " + name)
        pins[name] = entry.split()[2]
    require(set(git("diff", "--name-only", expected, source).splitlines()) == security_release_paths()
            and migration_plan(pins) == owner_push_migration_plan(),
            "Yorke Way security release changed complete scope or its sole additive migration.")
    return pins


# Accepted staff entry: immutable application snapshot and preceding tooling only.
STAFF_LIVE_BASELINE = 'ab92219f25d10e133b77778e83e8a69e17d6e418'
STAFF_LIVE_TREE = '903d4424205ee199bc7e344b8e17426e434cf38b'
STAFF_MAIN_BASELINE = '6d3514cfe18487e01f6aaf70787da477c9c71509'
STAFF_MAIN_TREE = '2db7f36dbd99e71dcf9cc6955d60e5cdad2e861e'
STAFF_APP_SNAPSHOT = '90c56ba35120615befbd92e51bba1b08c9c1ca46'
STAFF_APP_TREE = '34ff7ded13e40c95af968761d337c5d400d62b2d'
STAFF_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
STAFF_APPLICATION_BLOBS = {'.github/workflows/staff-entry-previews.yml': 'dc190779a236d376623db1e251debe2c28ef579c',
 'app/customer-dock.tsx': 'ecea1f3d1820bc3984a4c34d6e6c509d31cd902e',
 'app/home-screen.tsx': 'bcd395fae2f9aef3b1d4e87db0966fff912e223d',
 'app/mobile-navigation.tsx': '2df322fac6ae55b6c173bc55bcacf6cb6cb946d1',
 'app/robots.ts': 'ed9cf507a190bcabbcc52b4fc975c64329785116',
 'app/staff/page.tsx': '167e8538c4a8e750fbaf8e1e57e888eb5e2576bf',
 'app/workspace-return.tsx': '2dc61379aff6d6f3dce570e40aa86511e755778e',
 'docs/operations/workspace-navigation.md': 'b39f0da2d4f6d3123960050d1c084cda6264a50a',
 'lib/brand-arrival.ts': '1655a61e177c62b1f06449f1539fb0044b2beba7',
 'public/sw.js': '97df15b233c507b33a91acf9c28d58fc4ed373fe',
 'tests/brand-arrival.test.mjs': 'bb4cd16aac0e6c8d25ae0990c43e9f828566786a',
 'tests/e2e/menu-option-a.spec.ts': 'a7dc75a3ab3167fae8427ab14b4476bcff749823',
 'tests/e2e/operations.spec.ts': '4c72a934e9fcc473cc69e7416662420b249ea89a',
 'tests/menu-option-a.test.mjs': 'c896d685fdb43769f46e46135a10a5563055ba85',
 'tests/mobile-ui.test.mjs': '47fdc6106ada1465d0717f683662a521eba94c93',
 'tests/public-page-cache.test.ts': 'c15c776d8a40f435b4bc4fe136530d85783c56af',
 'tests/staff-access.test.ts': '132664a43895581687322e6f5ae3c0710c10d3e8',
 'tests/staff-password-client.test.mjs': 'ceae2279254ea010823d11a5013ee46e7293ce39',
 'worker/security-response.ts': 'f636751a47a1abeaa06c799c02b623da7d328738'}
STAFF_PREREQUISITE_BLOBS = {'.github/dependabot.yml': 'f81cb69d4f90be96c1d66541dcf7d0d5278c1e49',
 '.github/workflows/booking-consent-previews.yml': '07a3832723e242021bd1886069eb582b51a3f0b8',
 '.github/workflows/browser-followup.yml': 'fc66e7aae7f47be45907af8e16acb7dd6243e8fc',
 '.github/workflows/candidate-checks.yml': 'fce0c733744bf53af146a1c707d347935ce80fd3',
 '.github/workflows/candidate-parallel-checks.yml': '7256549ed343b8308553c01f8591379515460c28',
 '.github/workflows/customer-email-previews.yml': 'b667d6f54ee7a2d230c474c26d3a8a2855a0d4a3',
 '.github/workflows/deploy.yml': 'f9be91c0080a8f25bfdb8509ed02ddfc25ff7f70',
 '.github/workflows/input-modality-checks.yml': '74c855d9ad7eb75821b20ea8f3a81caccf2fc350',
 '.github/workflows/native-apps.yml': '77eb667c29f5e8ad4b73d3e17825ad67d496f00f',
 '.github/workflows/tickets-code-release.yml': 'fd18df3deaf74b0ef0e5c9c827daa62ba4e54d40',
 '.github/workflows/tickets-release-operator-checks.yml': 'df578c820a2102b6749c2296a1933a47e494f52e',
 '.github/workflows/yorkeway-previews.yml': 'b3b0872fcc9348d9c192eb7c8fad5ade12bf4afd',
 'ops/vps/candidate_build.py': '5207b85c785f8dff938af5ce32c4a5c38abb7b1c',
 'ops/vps/code-release.py': '5cff6c53ccd98dbbd23451f562a35177089ef042',
 'ops/vps/parallel_candidate.py': 'a63444b9c650da5a13c770efd2a286af634304f4',
 'ops/vps/parallel_candidate_control.py': '28fce119dc22b65780a3461ca5da9d1b435bca46',
 'ops/vps/parallel_candidate_retry.py': 'f77d1c006859176c20f629e94084fd97badc2436',
 'ops/vps/parallel_candidate_retry_control.py': '34c65b714662acaea3e97729fb39b741965e3512',
 'ops/vps/test_candidate_build.py': '96dd4740c985cddf2e99b6e9dbeeecb194a6062b',
 'ops/vps/test_candidate_evidence.py': '5683f38b8cb10b02abc687f35be02a8a6749b996',
 'ops/vps/test_code_release.py': '3ae7f2e66b0a83a330637d6652a3b876ee53f7ab',
 'ops/vps/test_parallel_admission.py': 'ec9fc0edd8abc210749b4eb6f962ad8a898dd4a8',
 'ops/vps/test_parallel_candidate.py': '808359153e33f74681056bba586dbcf7c8df7601',
 'ops/vps/test_parallel_candidate_control.py': '87dac06c7b8f71332e32e89a1e2858d5f849abf6',
 'ops/vps/test_parallel_candidate_retry.py': 'af3d5e1b510d0f900b138a7fac3987b8d9d1ba3a',
 'ops/vps/test_parallel_candidate_retry_control.py': 'f52727b48b1e2308ccbd07c0e432ad607875bf20',
 'ops/vps/test_parallel_retry_admission.py': 'd05626f3051a39d2a787b4da1874c37f95cb0da1',
 'ops/vps/test_yorkeway_release.py': '05cd127b1b360cb7b1cafa8efe1455408bfabda5',
 'package.json': 'cd080a08e3350d17b414e6e62015c9b31cced055',
 'scripts/browser-environment.json': '5364ab400ce4a79e05ac45cfadf322dd9d97cca8',
 'scripts/verify-browser-environment.mjs': '53eba71962ec08f37723096e4320c0634d7ec151',
 'tests/browser-environment.test.mjs': '7fa38e87018ad61646932e3010f0656b2da26f58',
 'tests/e2e/my-nights-studio.spec.ts': '85ae6c972144274551a18493976a90ee39d21b86',
 'tests/repository-boundaries.test.mjs': '46a6e6a0c166b1c3e1561ccdad714c2c1fa4d493',
 'tests/test_candidate_parallel_workflow.py': '64f04506d7045cef64c4399da933429d530f6b72',
 'tests/test_operator_retry_workflow.py': '7c5405ab3309f091ee32ff13dd1b628a5217db10'}


def reviewed_staff_application_blobs(expected, source):
    """Admit only accepted staff bytes on independently merged two-file controls."""
    application = STAFF_APPLICATION_BLOBS
    prerequisites = STAFF_PREREQUISITE_BLOBS
    controls = STAFF_CONTROL_FILES
    require(controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and not set(application) & (set(prerequisites) | controls)
            and controls <= set(prerequisites), 'Staff release scopes overlap or differ.')
    for revision, tree in ((STAFF_LIVE_BASELINE, STAFF_LIVE_TREE),
                           (STAFF_MAIN_BASELINE, STAFF_MAIN_TREE),
                           (STAFF_APP_SNAPSHOT, STAFF_APP_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree,
                'Staff reviewed tree differs.')
    require(expected == STAFF_LIVE_BASELINE, 'Staff live baseline differs.')
    trusted = os.environ.get('BECORE_TRUSTED_BASE', '')
    require(SHA.fullmatch(trusted) and trusted not in
            (expected, STAFF_MAIN_BASELINE, STAFF_APP_SNAPSHOT, source),
            'Staff requires independent merged controls.')
    verify_trusted_operator(source)
    for before, after in ((expected, STAFF_MAIN_BASELINE),
                          (STAFF_MAIN_BASELINE, STAFF_APP_SNAPSHOT),
                          (STAFF_MAIN_BASELINE, trusted)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    for before, after, paths in (
            (expected, STAFF_MAIN_BASELINE, set(prerequisites)),
            (STAFF_MAIN_BASELINE, STAFF_APP_SNAPSHOT, set(application)),
            (STAFF_MAIN_BASELINE, trusted, controls),
            (trusted, source, set(application)),
            (STAFF_APP_SNAPSHOT, source, controls),
            (expected, source, set(prerequisites) | set(application))):
        require(set(git('diff', '--name-only', before, after).splitlines()) == paths,
                'Staff complete source inventory differs.')
        verify_changed_modes(before, after)
    pins = dict(application)
    for name, blob in application.items():
        entry = '100644 blob ' + blob + '\t' + name
        require(all(git('ls-tree', revision, '--', name) == entry
                    for revision in (STAFF_APP_SNAPSHOT, source)),
                'Staff accepted application bytes or mode differ: ' + name)
    for name, blob in prerequisites.items():
        entry = '100644 blob ' + blob + '\t' + name
        require(git('ls-tree', STAFF_MAIN_BASELINE, '--', name) == entry,
                'Staff prerequisite baseline differs: ' + name)
        if name not in controls:
            require(all(git('ls-tree', revision, '--', name) == entry
                        for revision in (trusted, source)),
                    'Staff prerequisite bytes or mode differ: ' + name)
            pins[name] = blob
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Staff controls differ from independently merged controls: ' + name)
        pins[name] = entry.split()[2]
    require(not migration_plan(pins), 'Staff release cannot include migrations.')
    return pins


# Correct only the stale four-link browser contract; accepted application bytes stay exact.
STAFF_MENU_BASELINE = 'bb54c8f7d18f56301a391b5561aedbf67be55566'
STAFF_MENU_BASE_TREE = '6aa6012df02f348e3a60902cac1cd7ef6573199b'
STAFF_MENU_SNAPSHOT = 'a7ad77d11a3599cb10c093193eaeeef6b45caec9'
STAFF_MENU_TREE = '0acb2f0dd9da0e5ef3233a13b40056750453e4bc'
STAFF_MENU_PATH = 'tests/e2e/menu-option-a.spec.ts'
STAFF_MENU_BLOB = '9c46304651cfd575ab218f1f73ecb98d05e2826b'


def reviewed_staff_menu_application_blobs(expected, source):
    """Bind the one-test correction to a separately merged exact control revision."""
    controls = STAFF_CONTROL_FILES
    before_pins = {**STAFF_PREREQUISITE_BLOBS, **STAFF_APPLICATION_BLOBS}
    paths = set(before_pins)
    require(expected == STAFF_LIVE_BASELINE
            and controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and controls <= paths and STAFF_MENU_PATH in STAFF_APPLICATION_BLOBS
            and STAFF_MENU_PATH not in controls,
            'Staff menu correction scope differs.')
    for revision, tree in ((expected, STAFF_LIVE_TREE),
                           (STAFF_MENU_BASELINE, STAFF_MENU_BASE_TREE),
                           (STAFF_MENU_SNAPSHOT, STAFF_MENU_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree,
                'Staff menu correction reviewed tree differs.')
    trusted = os.environ.get('BECORE_TRUSTED_BASE', '')
    require(SHA.fullmatch(trusted) and trusted not in
            (expected, STAFF_MENU_BASELINE, STAFF_MENU_SNAPSHOT, source),
            'Staff menu correction requires independent merged controls.')
    verify_trusted_operator(source)
    for before, after in ((expected, STAFF_MENU_BASELINE),
                          (STAFF_MENU_BASELINE, STAFF_MENU_SNAPSHOT),
                          (STAFF_MENU_BASELINE, trusted)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    for before, after, changed in (
            (expected, STAFF_MENU_BASELINE, paths),
            (STAFF_MENU_BASELINE, STAFF_MENU_SNAPSHOT, {STAFF_MENU_PATH}),
            (STAFF_MENU_BASELINE, trusted, controls),
            (trusted, source, {STAFF_MENU_PATH}),
            (STAFF_MENU_SNAPSHOT, source, controls),
            (expected, source, paths)):
        require(set(git('diff', '--name-only', before, after).splitlines()) == changed,
                'Staff menu correction complete inventory differs.')
        verify_changed_modes(before, after)
    pins = {**before_pins, STAFF_MENU_PATH: STAFF_MENU_BLOB}
    for name in paths - controls:
        original = '100644 blob ' + before_pins[name] + '\t' + name
        corrected = '100644 blob ' + pins[name] + '\t' + name
        require(all(git('ls-tree', revision, '--', name) == original
                    for revision in (STAFF_MENU_BASELINE, trusted))
                and all(git('ls-tree', revision, '--', name) == corrected
                        for revision in (STAFF_MENU_SNAPSHOT, source)),
                'Staff menu correction accepted bytes or modes differ: ' + name)
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Staff menu correction controls differ from merged controls: ' + name)
        pins[name] = entry.split()[2]
    require(not migration_plan(pins), 'Staff menu correction cannot include migrations.')
    return pins


STAFF_TOOLING_BASELINE = '0e66c336c7f6dd309618443dbfaa710f35f05731'
STAFF_TOOLING_TREE = '6cc9b253fcb623dd58cd26881132b6326c5e8f59'
STAFF_PACKAGE_BLOBS = ('53d147f0d7b00eb21b8194a13d5d207559498790',
                       'cd080a08e3350d17b414e6e62015c9b31cced055')
STAFF_LOCK_BLOB = 'b140ccc0ad69811d614050717352dd80d757dc83'


def reviewed_staff_tooling_application_blobs(expected, source):
    """Only the two independently merged controls may change the accepted tree."""
    controls = STAFF_CONTROL_FILES
    pins = {**STAFF_PREREQUISITE_BLOBS, **STAFF_APPLICATION_BLOBS,
            STAFF_MENU_PATH: STAFF_MENU_BLOB}
    require(expected == STAFF_LIVE_BASELINE
            and controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and controls <= pins.keys(), 'Staff tooling correction scope differs.')
    for revision, tree in ((expected, STAFF_LIVE_TREE),
                           (STAFF_TOOLING_BASELINE, STAFF_TOOLING_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree,
                'Staff tooling correction reviewed tree differs.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, STAFF_TOOLING_BASELINE, source),
            'Staff tooling correction requires independent merged controls.')
    for before, after in ((expected, STAFF_TOOLING_BASELINE), (STAFF_TOOLING_BASELINE, trusted)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    for before, after, changed in ((expected, STAFF_TOOLING_BASELINE, set(pins)),
                                   (STAFF_TOOLING_BASELINE, trusted, controls),
                                   (trusted, source, set()), (expected, source, set(pins))):
        require(set(git('diff', '--name-only', before, after).splitlines()) == changed,
                'Staff tooling correction complete inventory differs.')
        verify_changed_modes(before, after)
    for name in pins.keys() - controls:
        entry = '100644 blob ' + pins[name] + '\t' + name
        require(all(git('ls-tree', revision, '--', name) == entry
                    for revision in (STAFF_TOOLING_BASELINE, trusted, source)),
                'Staff tooling correction accepted bytes or modes differ: ' + name)
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Staff tooling correction controls differ from merged controls: ' + name)
        pins[name] = entry.split()[2]
    require(not migration_plan(pins), 'Staff tooling correction cannot include migrations.')
    return pins



# Exact privacy/discovery audit repair; event visibility and dependencies are unchanged.
AUDIT_LIVE_BASELINE = '97d6cd077a0224a517ce1dddee4e8e92661aebc1'
AUDIT_LIVE_TREE = '69c8c5d2599ad472d68d06aa7d3d05166db8e404'
AUDIT_APP_SNAPSHOT = 'de657626eb28b783aec4d5ae0118e08c4ac59d71'
AUDIT_APP_TREE = '8c0ec6cebd634849a7f2353026d42a8496cb79b8'
AUDIT_CONTROL_FILES = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
AUDIT_APPLICATION_BLOBS = {'.github/workflows/browser-audit.yml': '69c01a00520acb194217da407f1451227acc9f79',
 '.github/workflows/tickets-code-release.yml': 'd1f3bffa33b6f2d13cbdf4675862071d94346817',
 'app/privacy/page.tsx': '7d16058edf37f512b093ae9f9c75b84a4967a6f6',
 'tests/browser-audit-harness.test.mjs': '8fdb2851d6123234ad8ecde5af2281e33b546d63',
 'tests/e2e/catalogue.ts': '6f26556b679c1b187159a1c1bf9f7b6f985eafff',
 'tests/e2e/customer-feedback.spec.ts': '1804ae2b4c49153bf25d53d916507666e559350d',
 'tests/e2e/discovery-pass-access.spec.ts': '7d060d0b7c78173ab5b75de0ce79dc0758933f3f',
 'tests/e2e/discovery-segments.spec.ts': 'f02a2de762f13aab73bc7983e6a079084d549e9a',
 'tests/e2e/mobile-app-behavior.spec.ts': '3e048ad4b7bcd17530e8763fa69afe8322a13a33',
 'tests/e2e/public-journey.spec.ts': '9513b96c879cc2e430ad9aa737f4d3fdc628aa9d',
 'tests/e2e/published-catalogue.spec.ts': 'ca528a0964fa19ae7ec3b0709deec7111641e1e0',
 'tests/e2e/room-identity.spec.ts': 'f86a02629abfd701658a2e0a5f1ab341cab474ad',
 'tests/e2e/website-event-unlisting.spec.ts': '532c99c78f34d62b30f02a5193ea5c8e0a8e4285',
 'tests/repository-boundaries.test.mjs': '7657e893a8a2aa48d07f2667a1bba011d43b3911',
 'tests/support-email-rendering.test.mjs': '455441e4da4ce8dde54b844508d6fea1ca97314f'}


def reviewed_audit_application_blobs(expected, source):
    controls = AUDIT_CONTROL_FILES
    application = set(AUDIT_APPLICATION_BLOBS)
    require(expected == AUDIT_LIVE_BASELINE
            and controls == {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
            and not controls & application, 'Production audit correction scope differs.')
    for revision, tree in ((expected, AUDIT_LIVE_TREE), (AUDIT_APP_SNAPSHOT, AUDIT_APP_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree,
                'Production audit reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', AUDIT_APP_SNAPSHOT)
            == AUDIT_APP_SNAPSHOT + ' ' + expected, 'Production audit snapshot parent differs.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, AUDIT_APP_SNAPSHOT, source),
            'Production audit requires independently merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', expected, trusted],
                   check=True, env=git_environment(), timeout=60)
    for before, after, changed in ((expected, AUDIT_APP_SNAPSHOT, application),
                                   (expected, trusted, controls), (trusted, source, application),
                                   (AUDIT_APP_SNAPSHOT, source, controls),
                                   (expected, source, application | controls)):
        require(set(git('diff', '--name-only', before, after).splitlines()) == changed,
                'Production audit complete inventory differs.')
        verify_changed_modes(before, after)
    pins = dict(AUDIT_APPLICATION_BLOBS)
    for name, blob in pins.items():
        entry = '100644 blob ' + blob + '\t' + name
        require(all(git('ls-tree', revision, '--', name) == entry for revision in (AUDIT_APP_SNAPSHOT, source)),
                'Production audit accepted bytes or modes differ: ' + name)
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Production audit controls differ from merged controls: ' + name)
        pins[name] = entry.split()[2]
    for name in ('package.json', 'package-lock.json'):
        require(git('ls-tree', expected, '--', name) == git('ls-tree', source, '--', name),
                'Production audit dependencies and scripts must remain unchanged.')
    require(not migration_plan(pins), 'Production audit correction cannot introduce migrations.')
    return pins



# Exact staff installation repair; customer identity and authorization are unchanged.
STAFF_APP_LIVE_BASELINE = '6e0e718d9d183072968433eef42cdad090545213'
STAFF_APP_LIVE_TREE = '72ccac2d9b4db9912c5ebfe3841b8fc92f51917a'
STAFF_APP_BASELINE = '8049f06d438d8e6a00f92c98ea1a739218774097'
STAFF_APP_BASE_TREE = '7d6d1ecdcfbdf53859570ebad4b857cc3c9a12bc'
STAFF_APP_APP_SNAPSHOT = 'dbf3407f9cfac2dee9174bb87eeef722f6f826dc'
STAFF_APP_APP_TREE = '43d5188e18ec457994905b6da3170013ae80ede7'
STAFF_APP_APPLICATION_BLOBS = {'.github/workflows/staff-entry-previews.yml': 'c75f68a764c3264faed7002df36896412f0792de',
 'app/admin/layout.tsx': 'd25c02d40cda43b3d6f673912e64588243b52175',
 'app/admin/login/page.tsx': '6839d198042361ca406af85d74db70a1465ff51f',
 'app/layout.tsx': 'f6f1d3576ae7d19c0cd293c95663ab5fdb9b2317',
 'app/organizer/analytics/layout.tsx': 'bdc2fd681d3cfe926989b04e1777d50a88aa9e2a',
 'app/organizer/assistant/layout.tsx': 'bdc2fd681d3cfe926989b04e1777d50a88aa9e2a',
 'app/organizer/workspace/layout.tsx': 'bdc2fd681d3cfe926989b04e1777d50a88aa9e2a',
 'app/scan/layout.tsx': 'd25c02d40cda43b3d6f673912e64588243b52175',
 'app/staff-app-session.tsx': '06ff65699b0e8a8614cd2f798f4f8a509c516eb6',
 'app/staff/install/page.tsx': '4bd394f1b8bb579eda0de6a20f81acf3ac8a42bd',
 'app/staff/install/staff-install-button.tsx': 'acfe91d016306b7e7eca6e04344a87fe81a9d02c',
 'app/staff/layout.tsx': '105425d5838e2b1d7344d34ca61ebbfb3431b41c',
 'app/staff/page.tsx': '8fbe86df2d11a26c2887daf9c975a54a52e623c3',
 'app/workspace-chrome.tsx': '0e4555d8c7278605b056b29d7765d6544d25131f',
 'lib/brand-arrival.ts': 'b01877575c7e7378cb4b8b31baae2f2147b6a79a',
 'lib/staff-app-bootstrap.ts': '73b949a57581d0df25e7ecde2817443736df29dc',
 'lib/staff-app-metadata.ts': 'e221586214bc771cb4681e1599a578c21ef6ee86',
 'public/offline-staff.css': 'f3e6ea417217dbd90cbb3598a59dd825696f6f22',
 'public/offline-staff.html': 'd2a08e80572cae36b8561bfb641e132122854308',
 'public/staff.webmanifest': 'e98d77d9baece303099fb73840339c3d6591b99e',
 'public/sw.js': 'cde8ac27f57a22fe539819780231307a15366820',
 'tests/brand-arrival.test.mjs': 'c6752c54840c6ec536e71ea4a14c277a76298bba',
 'tests/e2e/brand-arrival.spec.ts': '21d9660e42b48592d61139660a426e45b4538419',
 'tests/e2e/operations.spec.ts': '7e184fecf06228cf1a63b96c9a37f34da2c0f7c2',
 'tests/repository-boundaries.test.mjs': '2c635f15a1ba56b32e8c34fd1af7a5e4c2473278',
 'tests/staff-app-launch.test.mjs': 'cba58882f999da45ede247e4d4e42668001e86af'}
STAFF_APP_PREREQUISITE_BLOBS = {'.github/workflows/browser-followup.yml': '6b901fa313febda8d2ce1e5ba02e1fb98044fe8c',
 'tests/browser-environment.test.mjs': '537d90f47aec83792fbcef5ae482fed9cb501625',
 'tests/e2e/room-identity.spec.ts': '7b6eb66a1674052308b337cd1854dcde1644a6bf'}


def reviewed_staff_app_application_blobs(expected, source):
    controls = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
    application = set(STAFF_APP_APPLICATION_BLOBS)
    prerequisites = set(STAFF_APP_PREREQUISITE_BLOBS)
    require(expected == STAFF_APP_LIVE_BASELINE and not controls & (application | prerequisites)
            and not application & prerequisites, 'Staff app correction scope differs.')
    for revision, tree in ((expected, STAFF_APP_LIVE_TREE), (STAFF_APP_BASELINE, STAFF_APP_BASE_TREE),
                           (STAFF_APP_APP_SNAPSHOT, STAFF_APP_APP_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Staff app reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', STAFF_APP_APP_SNAPSHOT)
            == STAFF_APP_APP_SNAPSHOT + ' ' + STAFF_APP_BASELINE, 'Staff app snapshot parent differs.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', expected, STAFF_APP_BASELINE],
                   check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, STAFF_APP_BASELINE, STAFF_APP_APP_SNAPSHOT, source),
            'Staff app requires independently merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', STAFF_APP_BASELINE, trusted],
                   check=True, env=git_environment(), timeout=60)
    for before, after, changed in ((STAFF_APP_BASELINE, STAFF_APP_APP_SNAPSHOT, application),
                                   (STAFF_APP_BASELINE, trusted, controls), (trusted, source, application),
                                   (STAFF_APP_APP_SNAPSHOT, source, controls),
                                   (expected, trusted, prerequisites | controls),
                                   (expected, source, prerequisites | application | controls)):
        require(set(git('diff', '--name-only', before, after).splitlines()) == changed,
                'Staff app complete inventory differs.')
        verify_changed_modes(before, after)
    pins = dict(STAFF_APP_PREREQUISITE_BLOBS, **STAFF_APP_APPLICATION_BLOBS)
    for accepted, revisions in ((STAFF_APP_APPLICATION_BLOBS, (STAFF_APP_APP_SNAPSHOT, source)),
                               (STAFF_APP_PREREQUISITE_BLOBS, (STAFF_APP_BASELINE, trusted, source))):
        for name, blob in accepted.items():
            entry = '100644 blob ' + blob + '\t' + name
            require(all(git('ls-tree', revision, '--', name) == entry for revision in revisions),
                    'Staff app accepted bytes or modes differ: ' + name)
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Staff app controls differ from merged controls: ' + name)
        pins[name] = entry.split()[2]
    for name in ('package.json', 'package-lock.json', 'public/manifest.webmanifest',
                 'lib/admin-session.ts', 'lib/staff-roles.ts', 'lib/security-response.ts'):
        require(git('ls-tree', expected, '--', name) == git('ls-tree', source, '--', name),
                'Staff app dependencies, customer identity and authorization must remain unchanged.')
    require(not migration_plan(pins), 'Staff app correction cannot introduce migrations.')
    return pins


# Exact scanner launch release, including its required password-change correction.
SCANNER_LIVE = '72fa3f6a77d922dadd65fa3a788807e1ec57549f'
SCANNER_LIVE_TREE = '599bc68256da4460dbc5961f3394e3e073cb0900'
SCANNER_TOOLING = '5f9d6a6e972b980e2ef4df2707716390d74f5c14'
SCANNER_TOOLING_TREE = '54654063753d62526ca9da3f8586ba0b5932ebde'
SCANNER_BASE = 'e94ee919d7e92d1c7819feb646188c7267706ecc'
SCANNER_BASE_TREE = 'ced7f55cb6d95fe903e9b35eb835852fdf9e5db4'
SCANNER_SNAPSHOT = 'bbe4ee4fa5a651695beb1d2a5f562bfe20b001ae'
SCANNER_SNAPSHOT_TREE = '108d7666009072ddedfa70ee102c652a495801a9'
SCANNER_APPLICATION_BLOBS = {'app/admin/login/login-form.tsx': '10c741d727ba3378a436ae4ffaf37508d25b65e0',
 'app/layout.tsx': 'd54b86f91f49b55e4ff1e8d3eaac96917d97ada6',
 'app/scan/app/layout.tsx': '686bd9af6e57466f209167540d43939aded0ea6d',
 'app/scan/app/page.tsx': '2bfc903ac666a1ff49eb5813b737755e42491632',
 'app/scan/install/layout.tsx': '686bd9af6e57466f209167540d43939aded0ea6d',
 'app/scan/install/page.tsx': 'f3fe9ba1f4148b695839f1b160d7c78df667647b',
 'app/scan/page.tsx': 'cb3432dba64cbf781e286b86b47a2aa700901f27',
 'app/scan/scanner-account.tsx': '1b392b3d370861e31cec10bac8b497d1f8c3dd69',
 'app/scan/scanner-app.css': '45cc73223f8df42f977a651ec61c3662f7498c8d',
 'app/scan/scanner.tsx': 'e182a1fb58d7901fb37201f62fa903f88a19b3b5',
 'app/staff-app-session.tsx': '5bf6edccd98fa1c6c28311137d526f589645bd8f',
 'app/staff/install/page.tsx': '4ae81f5f51fc5f1aa63270666fe7ac5f4fed3041',
 'app/staff/install/staff-install-button.tsx': '4129f702045f430dc2da80385fbced5c0b1a17f0',
 'lib/scanner-app-bootstrap.ts': 'b367b5a16e827aea934fa7613017e2bd39e6da1d',
 'lib/staff-app-bootstrap.ts': 'ebf176654ec02189bcc5e2c04f3733e7e6dc069d',
 'lib/staff-app-metadata.ts': '68c477ae71912805603a34a42d05bd30e6dac1ce',
 'package.json': '363077c8c6c0eafa0d640375e12115f800227d99',
 'public/offline-scanner.html': '4e675c20f3d211f137cc623150dfad0d44b713b6',
 'public/scanner.webmanifest': 'f98313b7f23865cba47d4befdfb580a287f5d3dd',
 'public/sw.js': '32ef48745ad1b88974c1225d26a80793dba50712',
 'tests/e2e/operations.spec.ts': '4b2289577b628fe53175a3a41301cc81961848ea',
 'tests/public-page-cache.test.ts': '5ab340b9974db51244bfabc31a167a47d118d0ff',
 'tests/scanner-app-launch.test.mjs': 'aba104730b0105c81716c7437fcc0c02d8ac81f4',
 'tests/staff-app-launch.test.mjs': 'f89af24cf04ccde806de4a5275be6813a3d6af14',
 'worker/security-response.ts': 'fa4f2edd885a95cf93e13c112e318d84cbe886e4'}
SCANNER_PREREQUISITE_BLOBS = {'.github/workflows/deploy.yml': '0bf4539141356389a96f768ac8305e1355d86834',
 '.github/workflows/tickets-code-release.yml': 'f7877dec7c650e4a14600c3c24347444e38aefed',
 '.gitignore': 'dc6771e6c281bff03cf033e2d09cddccced236f1',
 'ops/vps/operator_evidence.py': 'c13b14b53d9310c71b9ca99b23fbf1b072471c00',
 'ops/vps/test_operator_evidence.py': '9c2472a91d2709354fab1a3b31c4a50f37f2d6de',
 'ops/vps/test_yorkeway_release.py': '003d1eed8fe86481b1558ceaa53f853e8108bcc8',
 'tests/browser-environment.test.mjs': '75a02ca8dc1f1b511f43cf2d6a5290b573bdeb91'}
SCANNER_CORRECTION_BLOBS = {'app/scan/page.tsx': 'cb3432dba64cbf781e286b86b47a2aa700901f27',
 'tests/scanner-app-launch.test.mjs': 'aba104730b0105c81716c7437fcc0c02d8ac81f4'}


def reviewed_scanner_application_blobs(expected, source):
    controls = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
    application, prerequisites = set(SCANNER_APPLICATION_BLOBS), set(SCANNER_PREREQUISITE_BLOBS)
    correction = set(SCANNER_CORRECTION_BLOBS)
    require(expected == SCANNER_LIVE and correction <= application
            and not controls & (application | prerequisites) and not application & prerequisites,
            'Scanner release scope differs.')
    for revision, tree in ((expected, SCANNER_LIVE_TREE), (SCANNER_TOOLING, SCANNER_TOOLING_TREE),
                           (SCANNER_BASE, SCANNER_BASE_TREE), (SCANNER_SNAPSHOT, SCANNER_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Scanner reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', SCANNER_SNAPSHOT)
            == SCANNER_SNAPSHOT + ' ' + SCANNER_BASE, 'Scanner snapshot parent differs.')
    for before, after in ((expected, SCANNER_TOOLING), (SCANNER_TOOLING, SCANNER_BASE)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, SCANNER_TOOLING, SCANNER_BASE, SCANNER_SNAPSHOT, source),
            'Scanner requires independently merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', SCANNER_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    for before, after, changed in ((SCANNER_TOOLING, SCANNER_SNAPSHOT, application),
                                   (SCANNER_BASE, SCANNER_SNAPSHOT, correction),
                                   (SCANNER_BASE, trusted, controls), (trusted, source, correction),
                                   (SCANNER_SNAPSHOT, source, controls),
                                   (expected, source, application | prerequisites | controls)):
        require(set(git('diff', '--name-only', before, after).splitlines()) == changed,
                'Scanner complete inventory differs.')
        verify_changed_modes(before, after)
    pins = dict(SCANNER_PREREQUISITE_BLOBS, **SCANNER_APPLICATION_BLOBS)
    for name, blob in pins.items():
        entry = '100644 blob ' + blob + '\t' + name
        require(all(git('ls-tree', revision, '--', name) == entry for revision in (SCANNER_SNAPSHOT, source)),
                'Scanner accepted bytes or modes differ: ' + name)
    for name, blob in SCANNER_CORRECTION_BLOBS.items():
        require(SCANNER_APPLICATION_BLOBS[name] == blob, 'Scanner correction pin differs.')
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Scanner controls differ from merged controls: ' + name)
        pins[name] = entry.split()[2]
    for name in ('package-lock.json', 'lib/admin-session.ts', 'lib/admin-auth.ts', 'lib/staff-roles.ts',
                 'public/manifest.webmanifest', 'public/staff.webmanifest'):
        require(git('ls-tree', expected, '--', name) == git('ls-tree', source, '--', name),
                'Scanner dependency lock, authorization or existing app identity differs.')
    before, after = (json.loads(git('show', revision + ':package.json')) for revision in (expected, source))
    for package in (before, after):
        package.get('scripts', {}).pop('test:repo', None)
    require(before == after, 'Scanner package changes exceed the reviewed test command.')
    require(not migration_plan(pins), 'Scanner release cannot introduce migrations.')
    return pins


# Exact patched dependency snapshot for the corrected scanner release.
SCANNER_DEPS_LIVE = '72fa3f6a77d922dadd65fa3a788807e1ec57549f'
SCANNER_DEPS_LIVE_TREE = '599bc68256da4460dbc5961f3394e3e073cb0900'
SCANNER_DEPS_CONTROL_BASE = '21c0f27199aece7640b060b3d4812dc1d183a6f0'
SCANNER_DEPS_CONTROL_BASE_TREE = '049ffadfd1a675c3ff19f28441b5d3b9672285e1'
SCANNER_DEPS_BASE = 'b30b3214b59a0a2b933d9936a817dc568ed5981a'
SCANNER_DEPS_BASE_TREE = '9b0d2c533f97d2c88a0115311606efa2ec5da698'
SCANNER_DEPS_SNAPSHOT = 'b421372759623b6c7ff6d1965c6072609e7fa894'
SCANNER_DEPS_SNAPSHOT_TREE = 'fa5f982cd5c59ecdd76e04e099d0e19a714d3216'
SCANNER_DEPS_DELTA_BLOBS = {'eslint.config.mjs': 'd5739b47e8e3154d1ccefd4fc82adc36e8fd1b10',
 'mobile/package-lock.json': '708e1054cdc2360e8c90dfb68b1bc771073e53e1',
 'mobile/package.json': 'bbd83a0139297175da0eff0fff163bfc3155ac1c',
 'package-lock.json': 'a8f17622f1484fede2e40e10c5d900848a8f8f04',
 'package.json': 'fee16fcd126e4cbf33fd0e03ed6a63c8e3e11d17',
 'tests/tooling-glob.test.mjs': '4d9a2c02bfc077b238bd0cb4fcfe33746ad7fe49',
 'vendor/minimatch-compat/index.cjs': '07a14ab52f9ca7030e2461f1272d7fb87c7d43fd',
 'vendor/minimatch-compat/index.d.ts': '40ce6c2426c1dc58611f332aee3a9c1354ae76c2',
 'vendor/minimatch-compat/index.js': '206a2432adce71e3c6a157ddc8ad535250867e8c',
 'vendor/minimatch-compat/package.json': '06db4af0bcf3f8fc33ca1b9e29ebf86bde205835',
 'vendor/tooling-glob/package.json': '4e20b8989378de3ead7927f58731fb11270d954a'}
SCANNER_DEPS_APP_BLOBS = {'app/admin/login/login-form.tsx': '10c741d727ba3378a436ae4ffaf37508d25b65e0',
 'app/layout.tsx': 'd54b86f91f49b55e4ff1e8d3eaac96917d97ada6',
 'app/scan/app/layout.tsx': '686bd9af6e57466f209167540d43939aded0ea6d',
 'app/scan/app/page.tsx': '2bfc903ac666a1ff49eb5813b737755e42491632',
 'app/scan/install/layout.tsx': '686bd9af6e57466f209167540d43939aded0ea6d',
 'app/scan/install/page.tsx': 'f3fe9ba1f4148b695839f1b160d7c78df667647b',
 'app/scan/page.tsx': 'cb3432dba64cbf781e286b86b47a2aa700901f27',
 'app/scan/scanner-account.tsx': '1b392b3d370861e31cec10bac8b497d1f8c3dd69',
 'app/scan/scanner-app.css': '45cc73223f8df42f977a651ec61c3662f7498c8d',
 'app/scan/scanner.tsx': 'e182a1fb58d7901fb37201f62fa903f88a19b3b5',
 'app/staff-app-session.tsx': '5bf6edccd98fa1c6c28311137d526f589645bd8f',
 'app/staff/install/page.tsx': '4ae81f5f51fc5f1aa63270666fe7ac5f4fed3041',
 'app/staff/install/staff-install-button.tsx': '4129f702045f430dc2da80385fbced5c0b1a17f0',
 'eslint.config.mjs': 'd5739b47e8e3154d1ccefd4fc82adc36e8fd1b10',
 'lib/scanner-app-bootstrap.ts': 'b367b5a16e827aea934fa7613017e2bd39e6da1d',
 'lib/staff-app-bootstrap.ts': 'ebf176654ec02189bcc5e2c04f3733e7e6dc069d',
 'lib/staff-app-metadata.ts': '68c477ae71912805603a34a42d05bd30e6dac1ce',
 'mobile/package-lock.json': '708e1054cdc2360e8c90dfb68b1bc771073e53e1',
 'mobile/package.json': 'bbd83a0139297175da0eff0fff163bfc3155ac1c',
 'package-lock.json': 'a8f17622f1484fede2e40e10c5d900848a8f8f04',
 'package.json': 'fee16fcd126e4cbf33fd0e03ed6a63c8e3e11d17',
 'public/offline-scanner.html': '4e675c20f3d211f137cc623150dfad0d44b713b6',
 'public/scanner.webmanifest': 'f98313b7f23865cba47d4befdfb580a287f5d3dd',
 'public/sw.js': '32ef48745ad1b88974c1225d26a80793dba50712',
 'tests/e2e/operations.spec.ts': '4b2289577b628fe53175a3a41301cc81961848ea',
 'tests/public-page-cache.test.ts': '5ab340b9974db51244bfabc31a167a47d118d0ff',
 'tests/scanner-app-launch.test.mjs': 'aba104730b0105c81716c7437fcc0c02d8ac81f4',
 'tests/staff-app-launch.test.mjs': 'f89af24cf04ccde806de4a5275be6813a3d6af14',
 'tests/tooling-glob.test.mjs': '4d9a2c02bfc077b238bd0cb4fcfe33746ad7fe49',
 'vendor/minimatch-compat/index.cjs': '07a14ab52f9ca7030e2461f1272d7fb87c7d43fd',
 'vendor/minimatch-compat/index.d.ts': '40ce6c2426c1dc58611f332aee3a9c1354ae76c2',
 'vendor/minimatch-compat/index.js': '206a2432adce71e3c6a157ddc8ad535250867e8c',
 'vendor/minimatch-compat/package.json': '06db4af0bcf3f8fc33ca1b9e29ebf86bde205835',
 'vendor/tooling-glob/package.json': '4e20b8989378de3ead7927f58731fb11270d954a',
 'worker/security-response.ts': 'fa4f2edd885a95cf93e13c112e318d84cbe886e4'}
SCANNER_DEPS_PREREQUISITE_BLOBS = {'.github/workflows/deploy.yml': '0bf4539141356389a96f768ac8305e1355d86834',
 '.github/workflows/tickets-code-release.yml': 'f7877dec7c650e4a14600c3c24347444e38aefed',
 '.gitignore': 'dc6771e6c281bff03cf033e2d09cddccced236f1',
 'ops/vps/operator_evidence.py': 'c13b14b53d9310c71b9ca99b23fbf1b072471c00',
 'ops/vps/test_operator_evidence.py': '9c2472a91d2709354fab1a3b31c4a50f37f2d6de',
 'ops/vps/test_yorkeway_release.py': '003d1eed8fe86481b1558ceaa53f853e8108bcc8',
 'tests/browser-environment.test.mjs': '75a02ca8dc1f1b511f43cf2d6a5290b573bdeb91'}
SCANNER_DEPS_CORRECTION_BLOBS = {'app/scan/page.tsx': 'cb3432dba64cbf781e286b86b47a2aa700901f27',
 'tests/scanner-app-launch.test.mjs': 'aba104730b0105c81716c7437fcc0c02d8ac81f4'}


def reviewed_scanner_dependency_blobs(expected, source):
    controls = {'ops/vps/code-release.py', 'ops/vps/test_code_release.py'}
    application, prerequisites = set(SCANNER_DEPS_APP_BLOBS), set(SCANNER_DEPS_PREREQUISITE_BLOBS)
    delta, correction = set(SCANNER_DEPS_DELTA_BLOBS), set(SCANNER_DEPS_CORRECTION_BLOBS)
    require(expected == SCANNER_DEPS_LIVE and delta | correction <= application
            and not delta & correction and not controls & (application | prerequisites)
            and not application & prerequisites, 'Scanner dependency scope differs.')
    for revision, tree in ((expected, SCANNER_DEPS_LIVE_TREE), (SCANNER_DEPS_CONTROL_BASE, SCANNER_DEPS_CONTROL_BASE_TREE),
                           (SCANNER_DEPS_BASE, SCANNER_DEPS_BASE_TREE), (SCANNER_DEPS_SNAPSHOT, SCANNER_DEPS_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Scanner dependency reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', SCANNER_DEPS_SNAPSHOT)
            == SCANNER_DEPS_SNAPSHOT + ' ' + SCANNER_DEPS_BASE, 'Scanner dependency snapshot parent differs.')
    for before, after in ((expected, SCANNER_DEPS_CONTROL_BASE), (SCANNER_DEPS_CONTROL_BASE, SCANNER_DEPS_BASE)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, SCANNER_DEPS_CONTROL_BASE, SCANNER_DEPS_BASE, SCANNER_DEPS_SNAPSHOT, source),
            'Scanner dependencies require independently merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', SCANNER_DEPS_CONTROL_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    for before, after, changed in ((SCANNER_DEPS_CONTROL_BASE, SCANNER_DEPS_BASE, correction),
                                   (SCANNER_DEPS_BASE, SCANNER_DEPS_SNAPSHOT, delta),
                                   (SCANNER_DEPS_CONTROL_BASE, trusted, controls),
                                   (trusted, source, correction | delta), (SCANNER_DEPS_SNAPSHOT, source, controls),
                                   (expected, source, application | prerequisites | controls)):
        require(set(git('diff', '--name-only', before, after).splitlines()) == changed,
                'Scanner dependency complete inventory differs.')
        verify_changed_modes(before, after)
    pins = dict(SCANNER_DEPS_PREREQUISITE_BLOBS, **SCANNER_DEPS_APP_BLOBS)
    for name, blob in pins.items():
        entry = '100644 blob ' + blob + '\t' + name
        require(all(git('ls-tree', revision, '--', name) == entry for revision in (SCANNER_DEPS_SNAPSHOT, source)),
                'Scanner dependency accepted bytes or modes differ: ' + name)
    for name, blob in dict(SCANNER_DEPS_DELTA_BLOBS, **SCANNER_DEPS_CORRECTION_BLOBS).items():
        require(SCANNER_DEPS_APP_BLOBS[name] == blob, 'Scanner dependency pin differs.')
    for name in controls:
        entry = git('ls-tree', trusted, '--', name)
        require(re.fullmatch(r'100644 blob [a-f0-9]{40}\t' + re.escape(name), entry)
                and git('ls-tree', source, '--', name) == entry,
                'Scanner dependency controls differ from merged controls: ' + name)
        pins[name] = entry.split()[2]
    for name in ('lib/admin-session.ts', 'lib/admin-auth.ts', 'lib/staff-roles.ts',
                 'public/manifest.webmanifest', 'public/staff.webmanifest'):
        require(git('ls-tree', expected, '--', name) == git('ls-tree', source, '--', name),
                'Scanner dependency release changed authorization or existing app identity.')
    before, after = (strict_json(git('show', revision + ':package.json')) for revision in (SCANNER_DEPS_BASE, source))
    before['devDependencies']['glob'] = '14.0.2'
    before['devDependencies']['minimatch'] = 'file:vendor/minimatch-compat'
    before.setdefault('overrides', {})['minimatch'] = '$minimatch'
    require(before == after, 'Scanner root dependency manifest exceeds the exact patch.')
    before, after = (strict_json(git('show', revision + ':mobile/package.json')) for revision in (SCANNER_DEPS_BASE, source))
    before['overrides'] = {'glob': '14.0.2', 'minimatch': '11.0.1'}
    require(before == after, 'Scanner mobile dependency manifest exceeds the exact patch.')
    require({'package.json', 'package-lock.json', 'mobile/package.json', 'mobile/package-lock.json'} <= delta,
            'Scanner dependency patch requires both exact manifest/lock pairs.')
    require(not migration_plan(pins), 'Scanner dependency patch cannot introduce migrations.')
    return pins


# Owner-approved combined source; independent controls may change only these two files.
COMBINED_LIVE = '72fa3f6a77d922dadd65fa3a788807e1ec57549f'
COMBINED_BASE = 'c3711fed843d2dd9ef7c722e15be48852de5a34b'
COMBINED_BASE_TREE = '86788f925b346c291a03f1a18c33d17fa42275e9'
COMBINED_SNAPSHOT = '5431dc2b264f5da24889434b1a78d1378b33dd4c'
COMBINED_SNAPSHOT_TREE = '3c078eead147e3fb6519534edac56fac85f90440'
COMBINED_CANDIDATE_BRANCH = 'release/tickets-reconciled-20261102'
COMBINED_CONTROLS = frozenset({'ops/vps/code-release.py', 'ops/vps/test_code_release.py'})


def combined_tree_entries(revision):
    entries = {}
    for record in git('ls-tree', '-r', '--full-tree', revision).splitlines():
        metadata, name = record.split('\t', 1)
        mode, kind, blob = metadata.split()
        require(kind == 'blob' and mode in ('100644', '100755'), 'Combined source has unsupported entry.')
        entries[name] = (mode, blob)
    return entries


def reviewed_combined_application_blobs(expected, source):
    require(expected == COMBINED_LIVE, 'Combined live baseline differs.')
    for revision, tree in ((COMBINED_BASE, COMBINED_BASE_TREE), (COMBINED_SNAPSHOT, COMBINED_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Combined reviewed tree differs.')
    for before, after in ((expected, COMBINED_BASE), (COMBINED_BASE, COMBINED_SNAPSHOT), (COMBINED_SNAPSHOT, source)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, COMBINED_BASE, COMBINED_SNAPSHOT, source),
            'Combined source requires independent merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', COMBINED_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git('diff', '--name-only', COMBINED_BASE, trusted).splitlines()) == COMBINED_CONTROLS,
            'Combined controls changed outside their approved scope.')
    base, snapshot = combined_tree_entries(COMBINED_BASE), combined_tree_entries(COMBINED_SNAPSHOT)
    control, candidate = combined_tree_entries(trusted), combined_tree_entries(source)
    without_controls = lambda entries: {name: entry for name, entry in entries.items() if name not in COMBINED_CONTROLS}
    require(without_controls(control) == without_controls(base), 'Combined trusted inventory differs.')
    require(without_controls(candidate) == without_controls(snapshot), 'Combined complete source inventory differs.')
    for name in COMBINED_CONTROLS:
        require(control.get(name) == candidate.get(name) and control.get(name, (None,))[0] == '100644',
                'Combined source control bytes or mode differ: ' + name)
    require(not migration_plan(git('diff', '--name-only', expected, source).splitlines()),
            'Combined source cannot introduce migrations.')
    return {name: blob for name, (_, blob) in candidate.items()}


# Owner-approved customer source; independent controls may change only these two files.
CUSTOMER_LIVE = '32b5956549cb3eff04e2abbcfda177bccb07b0f8'
CUSTOMER_BASE = '32b5956549cb3eff04e2abbcfda177bccb07b0f8'
CUSTOMER_BASE_TREE = '27ab8d9c8df6916f45eb5b2da7807d52ff44d897'
CUSTOMER_SNAPSHOT = '0a3de9f1d5144b20111987bb714afc1f8ab918c2'
CUSTOMER_SNAPSHOT_TREE = 'a1e9a0f21b998270f159a0ffd2c298ceec5a547d'
CUSTOMER_CANDIDATE_BRANCH = 'release/tickets-customer-20261102'
CUSTOMER_CONTROLS = frozenset({'ops/vps/code-release.py', 'ops/vps/test_code_release.py'})


def customer_tree_entries(revision):
    entries = {}
    for record in git('ls-tree', '-r', '--full-tree', revision).splitlines():
        metadata, name = record.split('\t', 1)
        mode, kind, blob = metadata.split()
        require(kind == 'blob' and mode in ('100644', '100755'), 'Customer source has unsupported entry.')
        entries[name] = (mode, blob)
    return entries


def reviewed_customer_application_blobs(expected, source):
    require(expected == CUSTOMER_LIVE, 'Customer live baseline differs.')
    for revision, tree in ((CUSTOMER_BASE, CUSTOMER_BASE_TREE), (CUSTOMER_SNAPSHOT, CUSTOMER_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Customer reviewed tree differs.')
    for before, after in ((expected, CUSTOMER_BASE), (CUSTOMER_BASE, CUSTOMER_SNAPSHOT), (CUSTOMER_SNAPSHOT, source)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, CUSTOMER_BASE, CUSTOMER_SNAPSHOT, source),
            'Customer source requires independent merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', CUSTOMER_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git('diff', '--name-only', CUSTOMER_BASE, trusted).splitlines()) == CUSTOMER_CONTROLS,
            'Customer controls changed outside their approved scope.')
    base, snapshot = customer_tree_entries(CUSTOMER_BASE), customer_tree_entries(CUSTOMER_SNAPSHOT)
    control, candidate = customer_tree_entries(trusted), customer_tree_entries(source)
    without_controls = lambda entries: {name: entry for name, entry in entries.items() if name not in CUSTOMER_CONTROLS}
    require(without_controls(control) == without_controls(base), 'Customer trusted inventory differs.')
    require(without_controls(candidate) == without_controls(snapshot), 'Customer complete source inventory differs.')
    for name in CUSTOMER_CONTROLS:
        require(control.get(name) == candidate.get(name) and control.get(name, (None,))[0] == '100644',
                'Customer source control bytes or mode differ: ' + name)
    changed = set(git('diff', '--name-only', expected, source).splitlines())
    require(not migration_plan(changed) and not any(name.startswith('drizzle/') for name in changed),
            'Customer source cannot introduce migrations.')
    require(not any(Path(name).name in ('package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb') for name in changed),
            'Customer source cannot change dependencies.')
    return {name: blob for name, (_, blob) in candidate.items()}


# Owner-approved room_refresh source; independent controls may change only these two files.
ROOM_REFRESH_LIVE = '3836f3fd96092d0291332b3986955139237a3b03'
ROOM_REFRESH_BASE = '3836f3fd96092d0291332b3986955139237a3b03'
ROOM_REFRESH_BASE_TREE = '48a72bb05cc6397784a9223cc35c2ca3310299ba'
ROOM_REFRESH_SNAPSHOT = 'c1da4ba019bbb3acab66984d0df67adaea727357'
ROOM_REFRESH_SNAPSHOT_TREE = '8b2fb0ba89130f901a11b924eca504d57404ee1d'
ROOM_REFRESH_CANDIDATE_BRANCH = 'release/tickets-room-refresh-20261102'
ROOM_REFRESH_CONTROLS = frozenset({'ops/vps/code-release.py', 'ops/vps/test_code_release.py'})


def room_refresh_tree_entries(revision):
    entries = {}
    for record in git('ls-tree', '-r', '--full-tree', revision).splitlines():
        metadata, name = record.split('\t', 1)
        mode, kind, blob = metadata.split()
        require(kind == 'blob' and mode in ('100644', '100755'), 'Room refresh source has unsupported entry.')
        entries[name] = (mode, blob)
    return entries


def reviewed_room_refresh_application_blobs(expected, source):
    require(expected == ROOM_REFRESH_LIVE, 'Room refresh live baseline differs.')
    for revision, tree in ((ROOM_REFRESH_BASE, ROOM_REFRESH_BASE_TREE), (ROOM_REFRESH_SNAPSHOT, ROOM_REFRESH_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Room refresh reviewed tree differs.')
    for before, after in ((expected, ROOM_REFRESH_BASE), (ROOM_REFRESH_BASE, ROOM_REFRESH_SNAPSHOT), (ROOM_REFRESH_SNAPSHOT, source)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, ROOM_REFRESH_BASE, ROOM_REFRESH_SNAPSHOT, source),
            'Room refresh source requires independent merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', ROOM_REFRESH_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git('diff', '--name-only', ROOM_REFRESH_BASE, trusted).splitlines()) == ROOM_REFRESH_CONTROLS,
            'Room refresh controls changed outside their approved scope.')
    base, snapshot = room_refresh_tree_entries(ROOM_REFRESH_BASE), room_refresh_tree_entries(ROOM_REFRESH_SNAPSHOT)
    control, candidate = room_refresh_tree_entries(trusted), room_refresh_tree_entries(source)
    without_controls = lambda entries: {name: entry for name, entry in entries.items() if name not in ROOM_REFRESH_CONTROLS}
    require(without_controls(control) == without_controls(base), 'Room refresh trusted inventory differs.')
    require(without_controls(candidate) == without_controls(snapshot), 'Room refresh complete source inventory differs.')
    for name in ROOM_REFRESH_CONTROLS:
        require(control.get(name) == candidate.get(name) and control.get(name, (None,))[0] == '100644',
                'Room refresh source control bytes or mode differ: ' + name)
    changed = set(git('diff', '--name-only', expected, source).splitlines())
    require(not migration_plan(changed) and not any(name.startswith('drizzle/') for name in changed),
            'Room refresh source cannot introduce migrations.')
    require(not any(Path(name).name in ('package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb') for name in changed),
            'Room refresh source cannot change dependencies.')
    return {name: blob for name, (_, blob) in candidate.items()}



# Narrow security-only transition; no database or event configuration changes.
RSC_PATCH_LIVE = '6049b25eda0adcfbb25a86c53dbb62f62185358a'
RSC_PATCH_BASE = '6049b25eda0adcfbb25a86c53dbb62f62185358a'
RSC_PATCH_BASE_TREE = 'a29796f98ae359fb3b5482a7d7f1f3bc7e6f3204'
RSC_PATCH_SNAPSHOT = 'a1cdd41f9f3b590ad421c6edcd99d5c548922bb2'
RSC_PATCH_SNAPSHOT_TREE = '812282d6453ca7dca571a034b57f564bf05c44f8'
RSC_PATCH_CANDIDATE_BRANCH = 'release/tickets-rsc-security-20261111'
RSC_PATCH_CONTROLS = frozenset({'ops/vps/code-release.py', 'ops/vps/test_code_release.py'})

RSC_PATCH_DEPENDENCIES = frozenset({'package.json', 'package-lock.json', 'runtime/vps/package.json', 'mobile/package.json', 'mobile/package-lock.json'})

def rsc_patch_tree_entries(revision):
    entries = {}
    for record in git('ls-tree', '-r', '--full-tree', revision).splitlines():
        metadata, name = record.split('\t', 1)
        mode, kind, blob = metadata.split()
        require(kind == 'blob' and mode in ('100644', '100755'), 'RSC security patch source has unsupported entry.')
        entries[name] = (mode, blob)
    return entries


def reviewed_rsc_patch_application_blobs(expected, source):
    require(expected == RSC_PATCH_LIVE, 'RSC security patch live baseline differs.')
    for revision, tree in ((RSC_PATCH_BASE, RSC_PATCH_BASE_TREE), (RSC_PATCH_SNAPSHOT, RSC_PATCH_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'RSC security patch reviewed tree differs.')
    for before, after in ((expected, RSC_PATCH_BASE), (RSC_PATCH_BASE, RSC_PATCH_SNAPSHOT), (RSC_PATCH_SNAPSHOT, source)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, RSC_PATCH_BASE, RSC_PATCH_SNAPSHOT, source),
            'RSC security patch source requires independent merged controls.')
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', RSC_PATCH_BASE, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git('diff', '--name-only', RSC_PATCH_BASE, trusted).splitlines()) == RSC_PATCH_CONTROLS,
            'RSC security patch controls changed outside their approved scope.')
    base, snapshot = rsc_patch_tree_entries(RSC_PATCH_BASE), rsc_patch_tree_entries(RSC_PATCH_SNAPSHOT)
    control, candidate = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(source)
    without_controls = lambda entries: {name: entry for name, entry in entries.items() if name not in RSC_PATCH_CONTROLS}
    require(without_controls(control) == without_controls(base), 'RSC security patch trusted inventory differs.')
    require(without_controls(candidate) == without_controls(snapshot), 'RSC security patch complete source inventory differs.')
    for name in RSC_PATCH_CONTROLS:
        require(control.get(name) == candidate.get(name) and control.get(name, (None,))[0] == '100644',
                'RSC security patch source control bytes or mode differ: ' + name)
    changed = set(git('diff', '--name-only', expected, source).splitlines())
    require(not migration_plan(changed) and not any(name.startswith('drizzle/') for name in changed),
            'RSC security patch source cannot introduce migrations.')
    require(changed == RSC_PATCH_CONTROLS | RSC_PATCH_DEPENDENCIES,
            'RSC security patch must contain only exact dependency and control files.')
    require(set(git('diff', '--name-only', RSC_PATCH_BASE, RSC_PATCH_SNAPSHOT).splitlines()) == RSC_PATCH_DEPENDENCIES,
            'RSC security snapshot must contain the exact five dependency files.')
    return {name: blob for name, (_, blob) in candidate.items()}


# Dormant installment release: exact application and additive schema only.
INSTALLMENT_LIVE = '47c7fe43f44f7cd7eb8a767703aaae061398fe6c'
INSTALLMENT_BASE = '47c7fe43f44f7cd7eb8a767703aaae061398fe6c'
INSTALLMENT_BASE_TREE = '0a696129014085fc9af9885f5b924a6ead2994b7'
INSTALLMENT_SNAPSHOT = 'c37197044d688f339d0a77468e69cc2dc16f7424'
INSTALLMENT_SNAPSHOT_TREE = '5879c0a3fc44cc733c2e04e80fcb20796644851d'
INSTALLMENT_CANDIDATE_BRANCH = 'release/tickets-installments-20261112'
INSTALLMENT_CONTROLS = RSC_PATCH_CONTROLS
INSTALLMENT_PATHS = frozenset(['app/admin/orders/order-operations.tsx', 'app/admin/orders/provider-case-form.tsx', 'app/api/admin/orders/route.ts', 'app/api/customer/my-nights/route.ts', 'app/api/customer/recovery/claim/route.ts', 'app/api/customer/session/route.ts', 'app/api/customer/tickets/route.ts', 'app/api/payments/initialize/route.ts', 'app/api/payments/installments/route.ts', 'app/api/payments/seevplus/webhook/route.ts', 'app/checkout/[slug]/checkout-form.tsx', 'app/checkout/[slug]/page.tsx', 'app/my-nights/[slug]/installment-balance.tsx', 'app/my-nights/[slug]/night-hub.tsx', 'db/schema.ts', 'docs/installments/implementation-status.md', 'drizzle/0072_installment_ledger.sql', 'drizzle/0073_event_installment_settings.sql', 'lib/attendee-auth.ts', 'lib/email-delivery.ts', 'lib/installment-access.ts', 'lib/installment-entitlements.ts', 'lib/installment-ledger.ts', 'lib/installment-policy.ts', 'lib/installment-receipts.ts', 'lib/installment-settings.ts', 'lib/operational-finance.ts', 'lib/organizer-promotions.ts', 'lib/payment-operations.ts', 'lib/provider-operation-tracking.ts', 'lib/seev-installments.ts', 'lib/seevplus.ts', 'lib/ticket-recovery.ts', 'lib/transactional-email.ts', 'tests/e2e/seevplus-checkout.spec.ts', 'tests/installment-continuation.test.ts', 'tests/installment-entitlements.test.ts', 'tests/installment-ledger-worker.test.ts', 'tests/installment-ledger.test.mjs', 'tests/installment-policy.test.ts', 'tests/installment-receipts.test.ts', 'tests/provider-operation-tracking.test.ts', 'tests/seev-installments.test.ts', 'tests/seevplus.test.ts'])
INSTALLMENT_MIGRATIONS = frozenset(['drizzle/0072_installment_ledger.sql', 'drizzle/0073_event_installment_settings.sql'])


def reviewed_installment_application_blobs(expected, source):
    require(expected == INSTALLMENT_LIVE, 'Installment live baseline differs.')
    for revision, tree in ((INSTALLMENT_BASE, INSTALLMENT_BASE_TREE), (INSTALLMENT_SNAPSHOT, INSTALLMENT_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Installment reviewed tree differs.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, INSTALLMENT_SNAPSHOT, source), 'Installments require independently merged controls.')
    for before, after in ((INSTALLMENT_BASE, trusted), (INSTALLMENT_BASE, source), (INSTALLMENT_SNAPSHOT, source)):
        subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', before, after],
                       check=True, env=git_environment(), timeout=60)
    require(set(git('diff', '--name-only', INSTALLMENT_BASE, trusted).splitlines()) == INSTALLMENT_CONTROLS,
            'Installment controls changed outside reviewed scope.')
    base, snapshot = rsc_patch_tree_entries(INSTALLMENT_BASE), rsc_patch_tree_entries(INSTALLMENT_SNAPSHOT)
    control, candidate = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(source)
    without_controls = lambda entries: {name: entry for name, entry in entries.items() if name not in INSTALLMENT_CONTROLS}
    require(without_controls(control) == without_controls(base), 'Installment trusted inventory differs.')
    require(without_controls(candidate) == without_controls(snapshot), 'Installment complete source inventory differs.')
    for name in INSTALLMENT_CONTROLS:
        require(control.get(name) == candidate.get(name) and control.get(name, (None,))[0] == '100644',
                'Installment control bytes or mode differ: ' + name)
    require(set(git('diff', '--name-only', expected, source).splitlines()) == INSTALLMENT_PATHS | INSTALLMENT_CONTROLS,
            'Installment release changed-file inventory differs.')
    require({name for name in INSTALLMENT_PATHS if name.startswith('drizzle/')} == INSTALLMENT_MIGRATIONS,
            'Installment migration inventory differs.')
    require(not any(Path(name).name in ('package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock')
                    for name in INSTALLMENT_PATHS), 'Installments must preserve patched dependencies.')
    return {name: blob for name, (_, blob) in candidate.items()}


# One Box Office visual release with its exact mandatory Next.js patch; no schema or runtime changes.
BOX_OFFICE_LIVE = '8c77eec14c6093a707a15bdaff6c4c631dbd358a'
BOX_OFFICE_BASE_TREE = 'ecaa585e893982b6e7bd35d8a0467d684fd9d8e5'
BOX_OFFICE_SNAPSHOT = 'a4c03b44f876d895c78fdd213dffb396e442c527'
BOX_OFFICE_SNAPSHOT_TREE = '6557ee7049ebb5a65d931c029ab504fd1f4f565e'
BOX_OFFICE_CANDIDATE_BRANCH = 'release/tickets-box-office-20261121'
BOX_OFFICE_CONTROLS = frozenset({
    '.github/workflows/deploy.yml',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/test_box_office_standby_boundary.py',
    'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_audit_readiness.py',
    'ops/vps/test_code_release.py',
    'tests/browser-environment.test.mjs',
    'tests/d1-recovery-privacy.test.mjs',
})
BOX_OFFICE_DEPENDENCY_PAIR = {
    'package.json': 'ad29f6051b61653524c425957f52a557483a278d',
    'package-lock.json': '73a957ec9574541344352d3de17145933ad1b17f',
}
BOX_OFFICE_BLOBS = {
    **BOX_OFFICE_DEPENDENCY_PAIR,
    "app/about/page.tsx": "1518134e12f55e0e9f27a105b382810f566e34e8",
    "app/active-night-experience.tsx": "dd2b27612b81cd551967798f59e330ffbb84efa2",
    "app/box-office-home.css": "9d96a5be6e8a646b358cac533c63069986a4e0d7",
    "app/checkout/[slug]/checkout-form.tsx": "74a899c6bdddb3556625b2a1788cc54b04f0a440",
    "app/checkout/[slug]/checkout-panels.css": "ed7f31ab235123f4c14841956b85e2815a43ce3a",
    "app/event-explorer.tsx": "b42f97c9308fdacbc676f63f6d51e69f80d70d80",
    "app/event/[slug]/event-details.css": "15f66095ccb316b16579d09591dc45ee2c51e0e8",
    "app/event/[slug]/event-screen.tsx": "6e380fc357aa4ffd2028e343dc06dba99a647f9a",
    "app/events/events-screen.tsx": "04a8a23fb4ddf3b6d4a6dfdc853e4bf041da5086",
    "app/help/page.tsx": "35cc19e1a4325f90181f57bfcc5788d5ddcdbd06",
    "app/home-screen.tsx": "453d622f6744851f50fa9a89fa69895d334fd6dd",
    "app/hosts/[slug]/page.tsx": "2c4375b723487b7cd2126146d5de76883dc807f3",
    "app/hosts/hosts.css": "fcd644684ed30b3d9b3c2bbd2eaa0f429c175d29",
    "app/hosts/page.tsx": "8a6cfe92b50afd50b8e56ab8537c2f836f232385",
    "app/hosts/velvet-rope.tsx": "e9928e0c3686f454b854f1aba30b41bec14cc58a",
    "app/my-nights/[slug]/night-hub.tsx": "72e510900a19362f1039308410cfa58022c1cfbc",
    "app/my-nights/access/page.tsx": "61dff4207fbcb28113342f71683a842c86b2282d",
    "app/my-nights/my-nights-client.tsx": "91fa290d2a3733c18eae263fdbb19fd5c91eea21",
    "app/organizer/submit/page.tsx": "4511b51d548e0760749838e5880ff21b68a8a217",
    "app/organizer/submit/submit-box-office.css": "cc255ea77959befd2e8711815a1ad2561ad180f6",
    "app/payment-outcome.css": "b5d2af79f9d0158dd588004d578d8ab88323a103",
    "app/payment/return/page.tsx": "5436a3b5f508c7633d7a62c61d241ec36e68b548",
    "app/rsvp-audience.css": "5438c714e057f05bd8ea9c0c8290e483c57a9baa",
    "app/supporting-box-office.css": "fb1fe2537d6eec64f1c56fa7906375ab11b19135",
    "app/the-yorke-way/yorke-way.css": "ddce125b850fbaddbe4e246f731e6c5e24641ff1",
    "app/tickets/ticket-wallet.tsx": "3eaedd067b251ed937d40c63a876201660a92098",
    "mobile/tests/app.spec.ts": "e83226c6e1b295ba91d745cfe2d40645243f6a56",
    "public/devices/box-office-arrival.webp": "1509d77cfb6b1625ca17f27e88f58fff697de68a",
    "public/devices/box-office-inside.webp": "3663ff852af5f355c32e101344d6e8bd893f278b",
    "styles/customer.css": "c67ab6483f82aafaefb8745e1bcb4241c60031e8",
    "tests/e2e/checkout-quantity.spec.ts": "9e8d0fe99279fc21ef0aff1ca58df0d87adcded1",
    "tests/e2e/event-details.spec.ts": "11554b2ef2ed9037edc5b46559ad2c83a715e659",
    "tests/e2e/host-brand-identity.spec.ts": "cf170c01cf2cef2e28124ebe7f6989f4933e7bd7",
    "tests/e2e/host-profile.spec.ts": "b7db80c8f6affdfd619eb70ab1605b64c983321f",
    "tests/e2e/mobile-app-behavior.spec.ts": "a0e800af21ee97c09953ce9a26b2b409dff7047a",
    "tests/e2e/public-journey.spec.ts": "00ab482cad38aef74160ab4b1e0367f25c3e72a3",
    "tests/e2e/room-demo.spec.ts": "d1dfd848f8e37ffca0836a469586339c030507e5",
    "tests/e2e/room-identity.spec.ts": "3a68dce04376b4ffca3fd1c609d16ef002d25c7d",
    "tests/mobile-ui.test.mjs": "b546dd61059ef931b14de35c42d5e935a835f9c3",
}


def verify_box_office_dependency_pair(expected, snapshot_entries):
    require(all(snapshot_entries.get(name) == ('100644', blob)
                for name, blob in BOX_OFFICE_DEPENDENCY_PAIR.items()),
            'Box Office Next.js dependency or lock blob differs.')
    original = strict_json(git('show', expected + ':package.json').encode())
    patched = strict_json(git('show', BOX_OFFICE_SNAPSHOT + ':package.json').encode())
    lock = strict_json(git('show', BOX_OFFICE_SNAPSHOT + ':package-lock.json').encode())
    require(original.get('dependencies', {}).get('next') == '16.4.1',
            'Box Office must begin at the reviewed Next.js version.')
    original['dependencies']['next'] = '16.4.6'
    packages = lock.get('packages', {})
    require(patched == original and packages.get('', {}).get('dependencies', {}).get('next') == '16.4.6'
            and packages.get('node_modules/next', {}).get('version') == '16.4.6',
            'Box Office must change only the reviewed direct Next.js dependency and exact matching lock.')


def reviewed_box_office_application_blobs(expected, source):
    require(expected == BOX_OFFICE_LIVE, 'Box Office live baseline differs.')
    for revision, tree in ((BOX_OFFICE_LIVE, BOX_OFFICE_BASE_TREE),
                           (BOX_OFFICE_SNAPSHOT, BOX_OFFICE_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Box Office reviewed tree differs.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, BOX_OFFICE_SNAPSHOT, source),
            'Box Office requires independently merged controls.')
    for before, after in ((expected, trusted), (expected, BOX_OFFICE_SNAPSHOT), (BOX_OFFICE_SNAPSHOT, source)):
        require(git('merge-base', before, after) == before, 'Box Office reviewed ancestry differs.')
    base, snapshot = rsc_patch_tree_entries(expected), rsc_patch_tree_entries(BOX_OFFICE_SNAPSHOT)
    control, candidate = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(source)
    require(BOX_OFFICE_CONTROLS.isdisjoint(BOX_OFFICE_BLOBS), 'Box Office app and controls overlap.')
    reviewed = dict(base)
    reviewed.update({name: ('100644', blob) for name, blob in BOX_OFFICE_BLOBS.items()})
    require(snapshot == reviewed and all(base.get(name) != snapshot[name] for name in BOX_OFFICE_BLOBS),
            'Box Office snapshot path, byte or mode inventory differs.')
    verify_box_office_dependency_pair(expected, snapshot)
    require({name for name in base.keys() | control.keys() if base.get(name) != control.get(name)}
            == BOX_OFFICE_CONTROLS, 'Box Office controls changed outside reviewed scope.')
    require(all(control.get(name, (None,))[0] == '100644' for name in BOX_OFFICE_CONTROLS),
            'Box Office trusted controls must be regular files.')
    reviewed.update({name: control[name] for name in BOX_OFFICE_CONTROLS})
    require(candidate == reviewed, 'Box Office complete source inventory differs.')
    return {name: candidate[name][1] for name in BOX_OFFICE_BLOBS.keys() | BOX_OFFICE_CONTROLS}


def verify_box_office_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    if expected == BOX_OFFICE_LIVE or candidate.get('head_branch') == BOX_OFFICE_CANDIDATE_BRANCH:
        require(expected == BOX_OFFICE_LIVE
                and candidate.get('head_branch') == BOX_OFFICE_CANDIDATE_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and candidate.get('schema') == 'tickets-parallel-candidate/v2',
                'Box Office host transaction requires exact parallel candidate proof.')
        require(not enable_crypto and not enable_first_host and not recover_prepared,
                'Box Office must preserve runtime configuration and normal recovery guards.')
        require(len(changes) == len(set(changes))
                and set(changes) == BOX_OFFICE_BLOBS.keys() | BOX_OFFICE_CONTROLS
                and not migration_plan(changes), 'Box Office requires exact code-only source inventory.')



# The one-off Box Office iPhone visual correction does not reopen the first release.
BOX_IPHONE_LIVE = '024eaef59cb08ef277ec6c1598406d6c4ba06862'
BOX_IPHONE_BASE_TREE = '5e4790e1c3cf3262fded40d8178e98dd46a4502e'
BOX_IPHONE_SNAPSHOT = 'afc1dd1b01eaa9841778f099b5f5573a5ac9007b'
BOX_IPHONE_SNAPSHOT_TREE = '01edccf5930337b3e885cf947d2af9091aa0a419'
BOX_IPHONE_CANDIDATE_BRANCH = 'release/tickets-box-office-iphone-20261122'
BOX_IPHONE_CONTROLS = BOX_OFFICE_CONTROLS - {'ops/vps/test_audit_readiness.py'}
BOX_IPHONE_BLOBS = {
    'app/box-office-home.css': 'b92a17317af70eed3a6b1e354f847aeb8fbd7e32',
    'app/box-office-mobile-shell.css': 'afdb18eb108db12b1f238dde2387fc172dcf0036',
    'app/checkout/[slug]/checkout-panels.css': '0ec39bc15e22c2efd02b3796ff61c8aed745b17a',
    'app/payment-outcome.css': '71cb3c048e0f2927a9fc03d1b0720b7406af5f39',
    'app/rsvp-audience.css': '1d93f2cf603bca9df0ce40fe58ab6df0ac3fdb9a',
    'styles/customer.css': '8bea86600e30a59ba8d586f1a0219000514e3a99',
    'tests/e2e/checkout-quantity.spec.ts': 'fee48dc0116060a3bf258beff3f3419305c77b69',
    'tests/e2e/host-profile.spec.ts': 'f866c238f402f1d393f95b2e3449850cb4b8513d',
    'tests/e2e/mobile-app-behavior.spec.ts': '6c2ec1df3bad4a985ef703457c90e77f6bd17505',
    'tests/e2e/payment-return.spec.ts': 'baff806e60d7b9855fa5e5d180621fca0cc07e9f',
    'tests/e2e/registration.spec.ts': 'eb416b34f4134bead540a32f98a4c3e65f351fce',
}


def reviewed_box_iphone_application_blobs(expected, source):
    require(expected == BOX_IPHONE_LIVE, 'Box Office iPhone live baseline differs.')
    for revision, tree in ((expected, BOX_IPHONE_BASE_TREE), (BOX_IPHONE_SNAPSHOT, BOX_IPHONE_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Box Office iPhone reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', BOX_IPHONE_SNAPSHOT) == BOX_IPHONE_SNAPSHOT + ' ' + expected,
            'Box Office iPhone snapshot must be an exact child of the live release.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, BOX_IPHONE_SNAPSHOT, source),
            'Box Office iPhone requires independently merged controls.')
    for before, after in ((expected, trusted), (BOX_IPHONE_SNAPSHOT, source)):
        require(git('merge-base', before, after) == before, 'Box Office iPhone reviewed ancestry differs.')
    base, snapshot = rsc_patch_tree_entries(expected), rsc_patch_tree_entries(BOX_IPHONE_SNAPSHOT)
    control, candidate = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(source)
    require(BOX_IPHONE_CONTROLS.isdisjoint(BOX_IPHONE_BLOBS), 'Box Office iPhone app and controls overlap.')
    reviewed = {**base, **{name: ('100644', blob) for name, blob in BOX_IPHONE_BLOBS.items()}}
    require(snapshot == reviewed and all(base.get(name) != snapshot[name] for name in BOX_IPHONE_BLOBS),
            'Box Office iPhone snapshot path, byte or mode inventory differs.')
    require({name for name in base.keys() | control.keys() if base.get(name) != control.get(name)}
            == BOX_IPHONE_CONTROLS, 'Box Office iPhone controls changed outside reviewed scope.')
    require(all(control.get(name, (None,))[0] == '100644' for name in BOX_IPHONE_CONTROLS),
            'Box Office iPhone trusted controls must be regular files.')
    reviewed.update({name: control[name] for name in BOX_IPHONE_CONTROLS})
    require(candidate == reviewed, 'Box Office iPhone complete source inventory differs.')
    return {name: candidate[name][1] for name in BOX_IPHONE_BLOBS.keys() | BOX_IPHONE_CONTROLS}


def verify_box_iphone_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    if expected == BOX_IPHONE_LIVE or candidate.get('head_branch') == BOX_IPHONE_CANDIDATE_BRANCH:
        require(expected == BOX_IPHONE_LIVE
                and candidate.get('head_branch') == BOX_IPHONE_CANDIDATE_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and candidate.get('schema') == 'tickets-parallel-candidate/v2',
                'Box Office iPhone host transaction requires exact parallel candidate proof.')
        require(not enable_crypto and not enable_first_host and not recover_prepared,
                'Box Office iPhone must preserve runtime configuration and normal recovery guards.')
        require(len(changes) == len(set(changes))
                and set(changes) == BOX_IPHONE_BLOBS.keys() | BOX_IPHONE_CONTROLS
                and not migration_plan(changes), 'Box Office iPhone requires exact code-only source inventory.')


# Unified reviewed public surfaces retain the exact VPS-only posture.
BOX_UNIFIED_LIVE = '46ef0197aa524459d26f3ff046c9da75b929881f'
BOX_UNIFIED_BASE_TREE = '32b464ae8d13393b41de13d089ec86e08f61629e'
BOX_UNIFIED_SNAPSHOT = 'bbfb1e3de3e344f7dbc0e8210e88725436e898eb'
BOX_UNIFIED_SNAPSHOT_TREE = 'ce5e9e1eac6d3f4cf9d547d11ba9f2fc92c615cc'
BOX_UNIFIED_CANDIDATE_BRANCH = 'release/tickets-unified-box-office-20261122'
BOX_UNIFIED_CONTROLS = BOX_OFFICE_CONTROLS - {'ops/vps/test_audit_readiness.py'}
BOX_UNIFIED_BLOBS = {
    'app/active-night-experience.tsx': 'c46439e6d905d4e2535ff708840d021fe8454e98',
    'app/booking-progress.tsx': '84a28300901ad7c59eb787c1f4d9d2a6ca3b7cd9',
    'app/box-office-footer.tsx': '13c8594983bf097752aa701b251522aef0e16147',
    'app/box-office-header.tsx': '2bf7d1bd16d7dc9638441c0c9e86ca5e1e8d2349',
    'app/box-office-home.css': '5b0c2d97b0bd426f559bf93209ff7a957f11a3da',
    'app/box-office-mobile-shell.css': '1dd131b0a195360dd805686453f9aa156a153193',
    'app/checkout/[slug]/checkout-form.tsx': '79d45cdc0ba3ef9a7811065b56e646e0e1b8fed6',
    'app/checkout/[slug]/checkout-panels.css': '3848ade5ab099c8eef79fc1007cc08dd542e4dd1',
    'app/discovery-back-link.tsx': 'fc62ed73550518a88cad81942f6edd5763261034',
    'app/discovery.css': 'd87723037149ad162604491a32875a0115debacf',
    'app/event-explorer.tsx': '6a85c8905693880eb560a9375763c7f63dffca71',
    'app/event/[slug]/event-details.css': '6f11ceea61ae01323c96affb4510c9033accea2a',
    'app/event/[slug]/event-screen.tsx': 'a6bd21626f17b84a33c9cb57d82fcdd72386c8e6',
    'app/events/events-screen.tsx': '74e85247c2e57fc139672a4230ca7779ddd4ff43',
    'app/globals.css': '37bba99b6fa98c57ec11531a7fc80a2e9ac67bb6',
    'app/home-screen.tsx': 'ea819fe868a350221f8e7f4dace7515d3a9936ae',
    'app/hosts/[slug]/page.tsx': 'b51c4bf393371507599f8ec3fa198cfadcdef26f',
    'app/hosts/hosts.css': '875a332532f8d2f268633ecb22d1c4e09bcacfd1',
    'app/hosts/page.tsx': 'b5dfe39e1aa9c94f70d82d1bcd48149b28085e9b',
    'app/organizer/submit/page.tsx': 'c73e2ef44c43e5bcc4fa3358c73cf6ca5e065001',
    'app/organizer/submit/submission-form.tsx': '3c932a9751b7a7c9ae12e6c95fbfd21ac00e72ad',
    'app/organizer/submit/submit-box-office.css': '3489a52eba0fd35af5c2d318ae82d0398627aa0f',
    'app/payment-outcome.css': '668d20e38a19ecf6ced7bdfd1423081eaebbc8de',
    'app/payment/return/page.tsx': '4461467b856ecd0ea3d0f6e78a55d8b9ddb55747',
    'app/registration-form.tsx': 'b16c9e2014c02136d3d79a7105119d54b456a33a',
    'app/rsvp-audience.css': 'f41aeef5117eb33460b22f8e8045ecbe9b2af4ab',
    'app/rsvp/access/page.tsx': '495bdaa2ef43025549fd75fbaf56304b66e5183e',
    'app/the-yorke-way/page.tsx': '902c8dd81dda339fffebd5dc9a13aa866999441c',
    'app/the-yorke-way/signup.tsx': '6ceb784d5938a120f71d9473e43cb1b078ba61bd',
    'app/the-yorke-way/yorke-way.css': '03afccdb49193602bc01f4bdba660d647d8a74b1',
    'mobile/tests/app.spec.ts': '78c0fb6b5eb7e4e30487bf16118a192bace4b67d',
    'tests/e2e/checkout-quantity.spec.ts': 'c85b2166bf562792b28683cd3b7467c1b3788b2f',
    'tests/e2e/discovery-pass-access.spec.ts': 'bb3bbbd0c5a08ec099ebc7a4ade42dac2a27f64e',
    'tests/e2e/event-details.spec.ts': '0ee26007d504ef5479c66f47767b26e282a76237',
    'tests/e2e/guest-clarity.spec.ts': '6957a9099514f9db41cd73906d39bf6f5d0b30c1',
    'tests/e2e/host-brand-identity.spec.ts': '5101ba6b8fdfa26cd2ce966cc6f6f66abcf6b073',
    'tests/e2e/mobile-app-behavior.spec.ts': '63b1489fbf4bf0fbe32850f2e6713cbc54a28cae',
    'tests/e2e/organizer-submission.spec.ts': '9872a16975e847edd3c57804f77bae1ac9484247',
    'tests/e2e/payment-return.spec.ts': 'bd2398c057f9cd320cec2f8e392836e986db2a28',
    'tests/e2e/private-link-recovery.spec.ts': '4dbc9f9ef8206852c2dbfb028b8ad4f5b32ba11a',
    'tests/e2e/public-journey.spec.ts': '38b5b64a8b2a1bcd4b7a0c17a778d85b2e35b487',
    'tests/e2e/registration.spec.ts': '56a11ac3ee38848afcd5fe6b4d6fabc3a0336513',
    'tests/mobile-ui.test.mjs': '18215f78e6925a72f9cb2929c3756994bd2be516',
}


def reviewed_box_unified_application_blobs(expected, source):
    require(expected == BOX_UNIFIED_LIVE, 'Unified Box Office live baseline differs.')
    for revision, tree in ((expected, BOX_UNIFIED_BASE_TREE), (BOX_UNIFIED_SNAPSHOT, BOX_UNIFIED_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Unified Box Office reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', BOX_UNIFIED_SNAPSHOT) == BOX_UNIFIED_SNAPSHOT + ' ' + expected,
            'Unified Box Office snapshot must be an exact child of the live release.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, BOX_UNIFIED_SNAPSHOT, source),
            'Unified Box Office requires independently merged controls.')
    for before, after in ((expected, trusted), (BOX_UNIFIED_SNAPSHOT, source)):
        require(git('merge-base', before, after) == before, 'Unified Box Office reviewed ancestry differs.')
    base, snapshot = rsc_patch_tree_entries(expected), rsc_patch_tree_entries(BOX_UNIFIED_SNAPSHOT)
    control, candidate = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(source)
    require(BOX_UNIFIED_CONTROLS.isdisjoint(BOX_UNIFIED_BLOBS), 'Unified Box Office app and controls overlap.')
    reviewed = {**base, **{name: ('100644', blob) for name, blob in BOX_UNIFIED_BLOBS.items()}}
    require(snapshot == reviewed and all(base.get(name) != snapshot[name] for name in BOX_UNIFIED_BLOBS),
            'Unified Box Office snapshot path, byte or mode inventory differs.')
    require({name for name in base.keys() | control.keys() if base.get(name) != control.get(name)}
            == BOX_UNIFIED_CONTROLS, 'Unified Box Office controls changed outside reviewed scope.')
    require(all(control.get(name, (None,))[0] == '100644' for name in BOX_UNIFIED_CONTROLS),
            'Unified Box Office trusted controls must be regular files.')
    reviewed.update({name: control[name] for name in BOX_UNIFIED_CONTROLS})
    require(candidate == reviewed, 'Unified Box Office complete source inventory differs.')
    return {name: candidate[name][1] for name in BOX_UNIFIED_BLOBS.keys() | BOX_UNIFIED_CONTROLS}


def verify_box_unified_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    if expected == BOX_UNIFIED_LIVE or candidate.get('head_branch') == BOX_UNIFIED_CANDIDATE_BRANCH:
        require(expected == BOX_UNIFIED_LIVE
                and candidate.get('head_branch') == BOX_UNIFIED_CANDIDATE_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and candidate.get('schema') == 'tickets-parallel-candidate/v2',
                'Unified Box Office host transaction requires exact parallel candidate proof.')
        require(not enable_crypto and not enable_first_host and not recover_prepared,
                'Unified Box Office must preserve runtime configuration and normal recovery guards.')
        require(len(changes) == len(set(changes))
                and set(changes) == BOX_UNIFIED_BLOBS.keys() | BOX_UNIFIED_CONTROLS
                and not migration_plan(changes), 'Unified Box Office requires exact code-only source inventory.')


# Exact December campaign release, independent of the Cloudflare standby.
DROP_ART_LIVE = 'd671a06454fd9e841455c04b12c19c40a4606ccf'
DROP_ART_BASE_TREE = 'c91de9deda42744ed3d199dd785428658d26aa92'
DROP_ART_SNAPSHOT = 'cc5328f3d7390ed860faf953cd0c9dab4f7848d0'
DROP_ART_SNAPSHOT_TREE = 'bd5297b46c16acec917d029ac215b5b94d54d145'
DROP_ART_CANDIDATE_BRANCH = 'release/tickets-drop-artwork-20261128'
DROP_ART_WORKFLOW_BLOB = '1c4433e235444bced932dfa05e84524ae00db198'
DROP_ART_CONTROLS = BOX_UNIFIED_CONTROLS | {'.github/workflows/candidate-parallel-checks.yml', 'ops/vps/parallel_candidate.py', 'ops/vps/parallel_candidate_retry.py', 'ops/vps/test_parallel_candidate.py', 'tests/test_candidate_parallel_workflow.py'}
DROP_ART_BLOBS = {
    'mobile/vite.config.ts': 'ce5d0db44c91b1817aa55260bae5452273adf536',
    'app/active-night-experience.tsx': '33916eb20372705dde372c04b3d3eeb93ddd728b',
    'app/box-office-home.css': '71381adae9e8c71ee825bf1ff97c26c9cff1373c',
    'app/drop-campaign-artwork.tsx': 'c421619f508f5869b2660b234733f6b7d9a3f993',
    'public/campaigns/find-the-z-1.webp': 'cc453739b507f3a3119f9c93e21cbcecf1ed1282',
    'public/campaigns/find-the-z-2.webp': '3ee63cf2bb76eb38435d8c1bf9bdea7249d1b6d9',
    'public/campaigns/find-the-z-3.webp': 'c01607d1f4608a871364c0143ad7b92c64846e90',
    'tests/e2e/drop-campaign.spec.ts': 'b3694d6013da9b648c53c16d84e3e009e3dd0e40',
}


DROP_HOME_LIVE = '22aebe0b35d9cb8a7f9832c2248ed3ccd1e25f9c'
DROP_HOME_BASE_TREE = '41441a91b648728fd92ebb7ae8a9ff07c0201c02'
DROP_HOME_SNAPSHOT = 'dbf16b3844593239b32f018774f4f6c1a0d842c9'
DROP_HOME_SNAPSHOT_TREE = '18ab29f9756900f4c84eb7df36ab07ee5884e48c'
DROP_HOME_CONTROLS = frozenset({
    'ops/vps/code-release.py',
    'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/test_box_office_standby_boundary.py',
})
DROP_HOME_BLOBS = {
    'app/active-night-experience.tsx': 'c9668027a1dfe096c64786486c977f2d9b4470eb',
    'app/box-office-home.css': '584da9788174bc091b77084f7603965a720ca7c4',
    'tests/e2e/drop-campaign.spec.ts': '609ac48d58429858782fccd85e81576a92caeaf6',
    'tests/e2e/mobile-app-behavior.spec.ts': '5d9aef95152eaaa8fb041c72b19d0641cea05ce5',
    'tests/e2e/public-journey.spec.ts': 'c1b3562af637cb2d0a023f69696a8095ba2fd77b',
    'tests/mobile-ui.test.mjs': '6e994198022f77db5596cc747c65bb22cb6d1ac3',
    'mobile/tests/app.spec.ts': 'b15ee1b2919b0839e386e0dc3b5cedbef38f6609',
}


def reviewed_drop_art_application_blobs(expected, source):
    require(expected in (DROP_ART_LIVE, DROP_HOME_LIVE), 'Drop artwork live baseline differs.')
    home = expected == DROP_HOME_LIVE
    base_tree, app_snapshot, app_tree, app_blobs, controls = (
        (DROP_HOME_BASE_TREE, DROP_HOME_SNAPSHOT, DROP_HOME_SNAPSHOT_TREE,
         DROP_HOME_BLOBS, DROP_HOME_CONTROLS) if home else
        (DROP_ART_BASE_TREE, DROP_ART_SNAPSHOT, DROP_ART_SNAPSHOT_TREE,
         DROP_ART_BLOBS, DROP_ART_CONTROLS))
    for revision, tree in ((expected, base_tree), (app_snapshot, app_tree)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Drop artwork reviewed tree differs.')
    require(git('rev-list', '--parents', '-n', '1', app_snapshot) == app_snapshot + ' ' + expected,
            'Drop artwork snapshot must be an exact child of the live release.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, app_snapshot, source),
            'Drop artwork requires independently merged controls.')
    for before, after in ((expected, trusted), (app_snapshot, source)):
        require(git('merge-base', before, after) == before, 'Drop artwork reviewed ancestry differs.')
    base, snapshot = rsc_patch_tree_entries(expected), rsc_patch_tree_entries(app_snapshot)
    control, candidate = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(source)
    require(controls.isdisjoint(app_blobs), 'Drop artwork app and controls overlap.')
    reviewed = {**base, **{name: ('100644', blob) for name, blob in app_blobs.items()}}
    require(snapshot == reviewed and all(base.get(name) != snapshot[name] for name in app_blobs),
            'Drop artwork snapshot path, byte or mode inventory differs.')
    require({name for name in base.keys() | control.keys() if base.get(name) != control.get(name)}
            == controls, 'Drop artwork controls changed outside reviewed scope.')
    require(all(control.get(name, (None,))[0] == '100644' for name in controls),
            'Drop artwork trusted controls must be regular files.')
    reviewed.update({name: control[name] for name in controls})
    require(candidate == reviewed, 'Drop artwork complete source inventory differs.')
    return {name: candidate[name][1] for name in app_blobs.keys() | controls}


def verify_drop_art_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    if expected in (DROP_ART_LIVE, DROP_HOME_LIVE) or candidate.get('head_branch') == DROP_ART_CANDIDATE_BRANCH:
        app_blobs, controls = ((DROP_HOME_BLOBS, DROP_HOME_CONTROLS) if expected == DROP_HOME_LIVE
                              else (DROP_ART_BLOBS, DROP_ART_CONTROLS))
        require(expected in (DROP_ART_LIVE, DROP_HOME_LIVE)
                and candidate.get('head_branch') == DROP_ART_CANDIDATE_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and candidate.get('schema') == 'tickets-parallel-candidate/v2'
                and candidate.get('workflow_blob') == DROP_ART_WORKFLOW_BLOB,
                'Drop artwork host transaction requires exact parallel candidate proof.')
        require(not enable_crypto and not enable_first_host and not recover_prepared,
                'Drop artwork must preserve runtime configuration and normal recovery guards.')
        require(len(changes) == len(set(changes))
                and set(changes) == app_blobs.keys() | controls
                and not migration_plan(changes), 'Drop artwork requires exact code-only source inventory.')


SHUKO_LIVE = 'bbb8db82bd239f0000e8693499aa0f6cd2114247'
SHUKO_BASE_TREE = '2853eb39d97cbe7ae4fb80a2cd906b0adeadb104'
SHUKO_SNAPSHOT = 'a8fd5c9a0cef885edb53680fe332acf410cd45f3'
SHUKO_SNAPSHOT_TREE = 'b369580984c2227d2c08b90efc351b8dc5d4d337'
SHUKO_BRANCH = 'release/tickets-shuko-announcement-20261130'
SHUKO_WORKFLOW_BLOB = '940e94dc091851d70818c162ac7d47d8de8dbfe9'
SHUKO_CONTROLS = frozenset({
    '.github/workflows/candidate-parallel-checks.yml',
    '.github/workflows/deploy.yml',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/parallel_candidate.py',
    'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_operator_evidence.py',
    'ops/vps/test_parallel_candidate.py',
    'ops/vps/test_shuko_release.py',
    'tests/browser-environment.test.mjs',
    'tests/d1-recovery-privacy.test.mjs',
    'tests/e2e/shuko-announcement.spec.ts',
    'tests/test_candidate_parallel_workflow.py',
})
SHUKO_BLOBS = {
    "tests/browser-audit-harness.test.mjs": "3dd5bf94125f2d4cf5a297f2211fd450c524287a",
    "app/event-explorer.tsx": "0023a08cb628278932489039083859c8d343f210",
    "app/shuko-announcement.css": "e6515e1cbe6c8997355fe3a8a708319af3640fde",
    "public/announcements/clubhouse-flyer-mark.webp": "89eca5e14c035d90b0ebedaa00172de8ac099c27",
    "public/announcements/font-license.txt": "1c2ebf67357c187ece4d70cb333357b6b0e71a74",
    "public/announcements/shuko-card.webp": "e2cb0e23884caa4edea06bfb4b6a0b1973f6093e",
    "public/announcements/shuko-clubhouse.html": "f65d63be0d28b98d7428d68b5ee283dfe5b6b005",
    "public/announcements/shuko-clubhouse.webp": "d4be158fa5064c0effa03d4e010dd3879dd34a99",
    "public/announcements/shuko-display.woff": "28705d35b163d17ce927a60e052f363cfa832dd2",
    "public/announcements/shuko-paper.webp": "42c21ac2a3e1e25e3f6fb0beff1c8b29bf164169",
    "public/announcements/shuko.css": "c24b6e74b867ed172ebcf802afaead5b50fcb2ec",
    "public/announcements/yorke-way-flyer-mark.webp": "c525a9dd17ec157e17a421e5e9bd515dd28ae19a"
}


SHUKO_PAID_PARENT = '8b4d2e234e74e6a4fb1c0a3f1dd32c110e258d99'
SHUKO_PAID_PARENT_TREE = 'a47099289fd0175d3f93b890479ec26a2faad462'
SHUKO_PAID_SNAPSHOT = '1facf6dd405fc128b025be2059175e51f08a1cf5'
SHUKO_PAID_TREE = '46c7696d605431858abe518bfdd8e2cc21171048'
SHUKO_PAID_BRANCH = 'release/tickets-shuko-paid-20261130'
SHUKO_PAID_CONTROL_DELTA = frozenset({
    'ops/vps/code-release.py',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_shuko_release.py',
    'tests/e2e/shuko-announcement.spec.ts',
})
SHUKO_PAID_CHANGES = (SHUKO_BLOBS.keys() - {'public/announcements/shuko-clubhouse.html', 'tests/browser-audit-harness.test.mjs'}) | SHUKO_CONTROLS | {
    '.github/workflows/tickets-vps-diagnostics.yml',
    'app/api/payments/initialize/route.ts',
    'app/checkout/[slug]/page.tsx',
    'app/event/[slug]/event-screen.tsx',
    'app/events.ts',
    'lib/event-pricing.ts',
    'lib/shuko-launch.ts',
    'lib/ticket-selection.ts',
    'tests/payment-selection.test.ts',
}


def reviewed_shuko_paid_application_blobs(expected, source):
    require(expected == SHUKO_LIVE, 'Shuko paid live baseline differs.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('merge-base', expected, SHUKO_PAID_PARENT) == expected
            and git('merge-base', SHUKO_PAID_PARENT, trusted) == SHUKO_PAID_PARENT
            and git('merge-base', SHUKO_PAID_PARENT, SHUKO_PAID_SNAPSHOT) == SHUKO_PAID_PARENT
            and git('merge-base', SHUKO_PAID_SNAPSHOT, source) == SHUKO_PAID_SNAPSHOT
            and git('merge-base', SHUKO_PAID_SNAPSHOT, trusted) != SHUKO_PAID_SNAPSHOT,
            'Shuko paid requires independently merged controls and reviewed checkout source.')
    require(git('rev-parse', expected + '^{tree}') == SHUKO_BASE_TREE
            and git('rev-parse', SHUKO_PAID_SNAPSHOT + '^{tree}') == SHUKO_PAID_TREE,
            'Shuko paid snapshot tree differs from review.')
    base, parent = rsc_patch_tree_entries(expected), rsc_patch_tree_entries(SHUKO_PAID_PARENT)
    control, paid = rsc_patch_tree_entries(trusted), rsc_patch_tree_entries(SHUKO_PAID_SNAPSHOT)
    candidate = rsc_patch_tree_entries(source)
    def change_paths(a, b):
        return {path for path in a.keys() | b.keys() if a.get(path) != b.get(path)}
    require(change_paths(parent, control) == SHUKO_PAID_CONTROL_DELTA
            and not (change_paths(parent, paid) & SHUKO_PAID_CONTROL_DELTA)
            and all(control[path][0] == '100644' for path in SHUKO_PAID_CONTROL_DELTA),
            'Shuko paid controls must be independently reviewed and disjoint.')
    require(paid['.github/workflows/candidate-parallel-checks.yml'][1] == SHUKO_WORKFLOW_BLOB
            and candidate == {**paid, **{path: control[path] for path in SHUKO_PAID_CONTROL_DELTA}}
            and change_paths(base, candidate) == SHUKO_PAID_CHANGES,
            'Shuko paid source differs from its complete reviewed release tree.')
    return {path: candidate[path][1] for path in SHUKO_PAID_CHANGES}


def reviewed_shuko_application_blobs(expected, source):
    require(expected == SHUKO_LIVE, 'Shuko live baseline differs.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(trusted not in (expected, SHUKO_SNAPSHOT, source)
            and git('merge-base', expected, trusted) == expected
            and git('merge-base', SHUKO_SNAPSHOT, source) == SHUKO_SNAPSHOT,
            'Shuko requires independent merged controls and the reviewed snapshot.')
    require(git('rev-parse', expected + '^{tree}') == SHUKO_BASE_TREE
            and git('rev-parse', SHUKO_SNAPSHOT + '^{tree}') == SHUKO_SNAPSHOT_TREE
            and git('rev-list', '--parents', '-n', '1', SHUKO_SNAPSHOT) == SHUKO_SNAPSHOT + ' ' + expected,
            'Shuko reviewed baseline or application snapshot differs.')
    base, control = rsc_patch_tree_entries(expected), rsc_patch_tree_entries(trusted)
    snapshot, candidate = rsc_patch_tree_entries(SHUKO_SNAPSHOT), rsc_patch_tree_entries(source)
    app = {path: ('100644', blob) for path, blob in SHUKO_BLOBS.items()}
    require(SHUKO_CONTROLS.isdisjoint(app) and snapshot == {**base, **app}
            and all(base.get(path) != value for path, value in app.items()),
            'Shuko application files differ from exact review.')
    require({path for path in base.keys() | control.keys() if base.get(path) != control.get(path)}
            == SHUKO_CONTROLS and all(control.get(path, (None,))[0] == '100644' for path in SHUKO_CONTROLS),
            'Shuko independently merged controls differ from their exact file scope.')
    require(control['.github/workflows/candidate-parallel-checks.yml'][1] == SHUKO_WORKFLOW_BLOB
            and candidate == {**control, **app}, 'Shuko candidate differs from the reviewed complete tree.')
    return {path: candidate[path][1] for path in SHUKO_CONTROLS | app.keys()}


def verify_shuko_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    branch = candidate.get('head_branch')
    if expected == SHUKO_LIVE or branch in (SHUKO_BRANCH, SHUKO_PAID_BRANCH):
        require(expected == SHUKO_LIVE and branch in (SHUKO_BRANCH, SHUKO_PAID_BRANCH)
                and candidate.get('event') == 'workflow_dispatch'
                and candidate.get('schema') == 'tickets-parallel-candidate/v2'
                and candidate.get('workflow_blob') == SHUKO_WORKFLOW_BLOB,
                'Shuko host transaction requires exact focused candidate proof.')
        require(not enable_crypto and not enable_first_host and not recover_prepared
                and len(changes) == len(set(changes))
                and set(changes) == (SHUKO_PAID_CHANGES if branch == SHUKO_PAID_BRANCH else SHUKO_BLOBS.keys() | SHUKO_CONTROLS)
                and not migration_plan(changes), 'Shuko host transaction differs from its reviewed release scope.')


SHUKO_VISUAL_LIVE = 'a8e8ddfa76cb5ba85c96012d047315d057465fae'
SHUKO_VISUAL_LIVE_TREE = '08b8192e8893cd807c030ca0c92ebeb233fadb86'
SHUKO_VISUAL_MAIN = '05362cabf69839f6d0f11fab96e5db2aa824c196'
SHUKO_VISUAL_MAIN_TREE = 'bbce29543fc9f5cd73383887fffb5325b620aa29'
SHUKO_VISUAL_APP_BASE = 'a8e8ddfa76cb5ba85c96012d047315d057465fae'
SHUKO_VISUAL_APP_BASE_TREE = '08b8192e8893cd807c030ca0c92ebeb233fadb86'
SHUKO_VISUAL_SNAPSHOT = 'a1ea41fff2954a40cd41508ff35357b4fbe91a6c'
SHUKO_VISUAL_SNAPSHOT_TREE = '215608da54eb3b32781e7af841c67f6fa5f7b681'
SHUKO_VISUAL_BRANCH = 'release/tickets-shuko-visual-20261201'
SHUKO_VISUAL_WORKFLOW_BLOB = '940e94dc091851d70818c162ac7d47d8de8dbfe9'
SHUKO_VISUAL_APP = frozenset({
    'app/checkout/[slug]/checkout-form.tsx',
    'app/checkout/[slug]/checkout-panels.css',
    'app/event/[slug]/event-screen.tsx',
    'app/event/[slug]/shuko-listing.tsx',
    'app/event/[slug]/shuko-listing.css',
    'tests/e2e/public-runtime-evidence.spec.ts',
    'tests/e2e/published-catalogue.spec.ts',
    'tests/e2e/room-identity.spec.ts',
    'tests/e2e/seevplus-checkout.spec.ts',
    'tests/mobile-ui.test.mjs',
    'mobile/package-lock.json',
    'mobile/package.json',
    'package-lock.json',
    'package.json',
    'tests/tooling-glob.test.mjs',
    'vendor/minimatch-compat/package.json',
    'vendor/tooling-glob/package.json',
})
SHUKO_VISUAL_CONTROLS = frozenset({
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
    'tests/browser-environment.test.mjs', 'tests/d1-recovery-privacy.test.mjs',
})
# The already-merged admission policy is part of main but did not replace the
# running VPS package. Keep those exact bytes without authorizing its rollout.
SHUKO_VISUAL_POLICY = frozenset({
    '.github/seev-hermes/admit.py', '.github/seev-hermes/test_admit.py',
    '.github/workflows/deploy.yml', '.github/workflows/seev-hermes-admission.yml',
    '.github/workflows/vps-runtime.yml', 'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_code_release.py',
})
# If the separately reviewed verifier is already running, this inventory can
# pin its unchanged application files when composing the visual package.
SHUKO_VISUAL_RUNNING_OVERLAY = frozenset()
SHUKO_VISUAL_CHANGED = SHUKO_VISUAL_APP | SHUKO_VISUAL_CONTROLS | SHUKO_VISUAL_POLICY


def reviewed_shuko_visual_blobs(expected, source):
    require(expected == SHUKO_VISUAL_LIVE and all(SHA.fullmatch(value) for value in
            (SHUKO_VISUAL_SNAPSHOT, SHUKO_VISUAL_SNAPSHOT_TREE)),
            'Shuko visual release needs the pinned active revision and reviewed visual snapshot.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(all(git('rev-parse', revision + '^{tree}') == pin for revision, pin in (
        (expected, SHUKO_VISUAL_LIVE_TREE), (SHUKO_VISUAL_MAIN, SHUKO_VISUAL_MAIN_TREE),
        (SHUKO_VISUAL_APP_BASE, SHUKO_VISUAL_APP_BASE_TREE), (SHUKO_VISUAL_SNAPSHOT, SHUKO_VISUAL_SNAPSHOT_TREE),
    )), 'Shuko visual pinned tree differs.')
    require(all(git('merge-base', ancestor, child) == ancestor for ancestor, child in (
        (SHUKO_VISUAL_MAIN, trusted), (SHUKO_VISUAL_APP_BASE, SHUKO_VISUAL_SNAPSHOT),
        (SHUKO_VISUAL_SNAPSHOT, source), (expected, source),
    )), 'Shuko visual ancestry differs.')
    active = rsc_patch_tree_entries(expected)
    main, controls = (rsc_patch_tree_entries(commit) for commit in (SHUKO_VISUAL_MAIN, trusted))
    app_base, app = (rsc_patch_tree_entries(commit) for commit in (SHUKO_VISUAL_APP_BASE, SHUKO_VISUAL_SNAPSHOT))
    candidate = rsc_patch_tree_entries(source)

    def delta(before, after):
        return {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}

    require(delta(app_base, main) == SHUKO_VISUAL_POLICY
            and delta(main, controls) == SHUKO_VISUAL_CONTROLS
            and delta(app_base, app) == SHUKO_VISUAL_APP
            and all(controls.get(path, ('',))[0] == '100644' for path in SHUKO_VISUAL_CONTROLS)
            and all(app.get(path, ('',))[0] == '100644' for path in SHUKO_VISUAL_APP),
            'Shuko visual release exceeds the independently reviewed app or control inventory.')
    require(SHUKO_VISUAL_RUNNING_OVERLAY.isdisjoint(SHUKO_VISUAL_APP | SHUKO_VISUAL_CONTROLS | SHUKO_VISUAL_POLICY)
            and delta(app_base, active) == (SHUKO_VISUAL_CONTROLS | SHUKO_VISUAL_RUNNING_OVERLAY
                                          if SHUKO_VISUAL_RUNNING_OVERLAY else set()),
            'Shuko visual release would change an already deployed application or credential feature.')
    overlay = {**controls, **{path: app[path] for path in SHUKO_VISUAL_APP},
               **{path: active[path] for path in SHUKO_VISUAL_RUNNING_OVERLAY}}
    require(candidate == overlay and delta(active, candidate) == SHUKO_VISUAL_CHANGED,
            'Shuko visual candidate differs from the exact reviewed release tree.')
    return {path: candidate[path][1] for path in SHUKO_VISUAL_CHANGED}


def verify_shuko_visual_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    if expected == SHUKO_VISUAL_LIVE or candidate.get('head_branch') == SHUKO_VISUAL_BRANCH:
        require(expected == SHUKO_VISUAL_LIVE and candidate.get('head_branch') == SHUKO_VISUAL_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and candidate.get('schema') == 'tickets-parallel-candidate/v2'
                and candidate.get('workflow_blob') == SHUKO_VISUAL_WORKFLOW_BLOB,
                'Shuko visual host transaction requires exact independently verified browser evidence.')
        require(not enable_crypto and not enable_first_host and not recover_prepared
                and len(changes) == len(set(changes)) and set(changes) == SHUKO_VISUAL_CHANGED
                and not migration_plan(changes),
                'Shuko listing and checkout release must preserve credentials, data and payment routing.')


SHUKO_DISCOVERY_LIVE = '0123541cbed6a9192e8bee409364f5b290300bc3'
SHUKO_DISCOVERY_LIVE_TREE = '5eca8f0bf4dd03e63b4e8e63be5be4ce2f6538c7'
SHUKO_DISCOVERY_SNAPSHOT = '59501e45eee8baa86201b5f9e28b36b52894526d'
SHUKO_DISCOVERY_SNAPSHOT_TREE = '0479bf9cde8f4f46072251ab741f9601ea1cdb7c'
SHUKO_DISCOVERY_BRANCH = 'fix/shuko-discovery-release-audit'
SHUKO_DISCOVERY_WORKFLOW_BLOB = '940e94dc091851d70818c162ac7d47d8de8dbfe9'
SHUKO_DISCOVERY_APP = frozenset({
    'app/event-explorer.tsx', 'tests/e2e/published-catalogue.spec.ts',
})
SHUKO_DISCOVERY_CONTROLS = frozenset({
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
})
SHUKO_DISCOVERY_CHANGED = SHUKO_DISCOVERY_APP | SHUKO_DISCOVERY_CONTROLS


def reviewed_shuko_discovery_blobs(expected, source):
    require(expected == SHUKO_DISCOVERY_LIVE, 'Shuko discovery requires the reviewed active release.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', expected + '^{tree}') == SHUKO_DISCOVERY_LIVE_TREE
            and git('rev-parse', SHUKO_DISCOVERY_SNAPSHOT + '^{tree}') == SHUKO_DISCOVERY_SNAPSHOT_TREE
            and all(git('merge-base', ancestor, child) == ancestor for ancestor, child in (
                (expected, trusted), (expected, SHUKO_DISCOVERY_SNAPSHOT),
                (SHUKO_DISCOVERY_SNAPSHOT, source),
            )), 'Shuko discovery pinned tree or ancestry differs.')
    live, controls, application, candidate = map(
        rsc_patch_tree_entries, (expected, trusted, SHUKO_DISCOVERY_SNAPSHOT, source)
    )

    def delta(entries):
        return {path for path in entries.keys() | live.keys() if entries.get(path) != live.get(path)}

    require(delta(controls) == SHUKO_DISCOVERY_CONTROLS and delta(application) == SHUKO_DISCOVERY_APP
            and all(controls.get(path, ('',))[0] == '100644' for path in SHUKO_DISCOVERY_CONTROLS)
            and all(application.get(path, ('',))[0] == '100644' for path in SHUKO_DISCOVERY_APP),
            'Shuko discovery exceeds the reviewed application or control inventory.')
    require(candidate == {**controls, **{path: application[path] for path in SHUKO_DISCOVERY_APP}}
            and delta(candidate) == SHUKO_DISCOVERY_CHANGED,
            'Shuko discovery candidate differs from the exact reviewed trees.')
    return {path: candidate[path][1] for path in SHUKO_DISCOVERY_CHANGED}


def verify_shuko_discovery_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    candidate = proof.get('candidateVerification') or {}
    if expected != SHUKO_DISCOVERY_LIVE and candidate.get('head_branch') != SHUKO_DISCOVERY_BRANCH:
        return
    require(expected == SHUKO_DISCOVERY_LIVE and candidate.get('head_branch') == SHUKO_DISCOVERY_BRANCH
            and candidate.get('event') == 'workflow_dispatch'
            and candidate.get('schema') == 'tickets-parallel-candidate/v2'
            and candidate.get('workflow_blob') == SHUKO_DISCOVERY_WORKFLOW_BLOB,
            'Shuko discovery requires exact independently verified browser evidence.')
    require(not enable_crypto and not enable_first_host and not recover_prepared
            and len(changes) == len(set(changes)) and set(changes) == SHUKO_DISCOVERY_CHANGED
            and not migration_plan(changes),
            'Shuko discovery must preserve credentials, data and payment routing.')


SHUKO_FLYER_LIVE = 'a3da482e0072161c5447701066191a8d4edf8f3d'
SHUKO_FLYER_MAIN = '85e31bfa3a1fc80142fa0646c7f75182318b7811'
SHUKO_FLYER_BRANCH = 'fix/shuko-checkout-flyer-thumbnail'
SHUKO_FLYER_WORKFLOW = '9437b186644e1b44820fd7ae02bd4a129b97269a'
SHUKO_FLYER_FILE = 'app/checkout/[slug]/checkout-form.tsx'
SHUKO_FLYER_BLOB = '28602a5b894c79271577ab4647351f3a80b000e1'
SHUKO_FLYER_INHERITED = '.github/workflows/tickets-handover.yml'
SHUKO_FLYER_CONTROLS = frozenset({
    '.github/workflows/browser-audit.yml',
    '.github/workflows/candidate-parallel-checks.yml',
    '.github/workflows/tickets-code-release.yml',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/parallel_candidate.py',
    'ops/vps/test_operator_evidence.py',
    'ops/vps/test_parallel_candidate.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_shuko_flyer_scope.py',
    'ops/vps/test_yorkeway_release.py',
    'scripts/prepare-shuko-flyer-fixture.mjs',
    'tests/e2e/shuko-checkout-flyer.spec.ts',
    'tests/repository-boundaries.test.mjs',
    'tests/test_candidate_parallel_workflow.py',
})
SHUKO_FLYER_CHANGED = SHUKO_FLYER_CONTROLS | {SHUKO_FLYER_FILE, SHUKO_FLYER_INHERITED}


def reviewed_shuko_flyer_blobs(expected, source):
    """Accept one reviewed presentation blob, never an arbitrary checkout edit."""
    require(expected == SHUKO_FLYER_LIVE, 'Shuko flyer requires its verified live baseline.')
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('merge-base', SHUKO_FLYER_MAIN, trusted) == SHUKO_FLYER_MAIN,
            'Shuko flyer controls must follow the completed handover.')
    live, main, control, candidate = map(rsc_patch_tree_entries,
                                        (expected, SHUKO_FLYER_MAIN, trusted, source))
    def delta(x, y):
        return {p for p in x.keys() | y.keys() if x.get(p) != y.get(p)}
    require(delta(live, main) == {SHUKO_FLYER_INHERITED}
            and delta(main, control) == SHUKO_FLYER_CONTROLS
            and all(control.get(p, ('',))[0] == '100644' for p in SHUKO_FLYER_CONTROLS)
            and control['.github/workflows/candidate-parallel-checks.yml'] == ('100644', SHUKO_FLYER_WORKFLOW),
            'The independently merged flyer controls must have exact scope.')
    require(candidate == {**control, SHUKO_FLYER_FILE: ('100644', SHUKO_FLYER_BLOB)}
            and delta(live, candidate) == SHUKO_FLYER_CHANGED,
            'Shuko flyer candidate changes more than the reviewed presentation.')
    return {name: candidate[name][1] for name in SHUKO_FLYER_CHANGED}


def verify_shuko_flyer_host_scope(expected, changes, proof, *, enable_crypto, enable_first_host, recover_prepared):
    lane = proof.get('candidateVerification') or {}
    if lane.get('head_branch') != SHUKO_FLYER_BRANCH and expected != SHUKO_FLYER_LIVE:
        return
    require(expected == SHUKO_FLYER_LIVE
            and lane.get('head_branch') == SHUKO_FLYER_BRANCH
            and lane.get('event') == 'workflow_dispatch'
            and lane.get('schema') == 'tickets-parallel-candidate/v2'
            and lane.get('workflow_blob') == SHUKO_FLYER_WORKFLOW
            and len(changes) == len(set(changes)) and set(changes) == SHUKO_FLYER_CHANGED
            and not migration_plan(changes)
            and not enable_crypto and not enable_first_host and not recover_prepared,
            'A flyer-only activation cannot modify payment settings, data, or recovery state.')


def reviewed_application_blobs(expected, source):
    """Select each exact application tree only from its approved live baseline."""
    if expected == SHUKO_FLYER_LIVE:
        return reviewed_shuko_flyer_blobs(expected, source)
    if expected == SHUKO_DISCOVERY_LIVE:
        return reviewed_shuko_discovery_blobs(expected, source)
    if expected == SHUKO_VISUAL_LIVE:
        return reviewed_shuko_visual_blobs(expected, source)
    if expected == SHUKO_LIVE:
        if git('ls-tree', source, '--', 'lib/shuko-launch.ts'):
            return reviewed_shuko_paid_application_blobs(expected, source)
        return reviewed_shuko_application_blobs(expected, source)
    if expected in (DROP_ART_LIVE, DROP_HOME_LIVE):
        return reviewed_drop_art_application_blobs(expected, source)
    if expected == BOX_UNIFIED_LIVE:
        return reviewed_box_unified_application_blobs(expected, source)
    if expected == BOX_IPHONE_LIVE:
        return reviewed_box_iphone_application_blobs(expected, source)
    if expected == BOX_OFFICE_LIVE:
        return reviewed_box_office_application_blobs(expected, source)
    if expected == INSTALLMENT_LIVE:
        return reviewed_installment_application_blobs(expected, source)
    if expected == RSC_PATCH_LIVE:
        return reviewed_rsc_patch_application_blobs(expected, source)
    if expected == ROOM_REFRESH_LIVE:
        return reviewed_room_refresh_application_blobs(expected, source)
    if expected == CUSTOMER_LIVE:
        return reviewed_customer_application_blobs(expected, source)
    if expected == COMBINED_LIVE and git('merge-base', COMBINED_SNAPSHOT, source) == COMBINED_SNAPSHOT:
        return reviewed_combined_application_blobs(expected, source)
    if expected == SCANNER_DEPS_LIVE:
        return reviewed_scanner_dependency_blobs(expected, source)
    if expected == SCANNER_LIVE:
        return reviewed_scanner_application_blobs(expected, source)
    if expected == STAFF_APP_LIVE_BASELINE:
        return reviewed_staff_app_application_blobs(expected, source)
    if expected == AUDIT_LIVE_BASELINE:
        return reviewed_audit_application_blobs(expected, source)
    if expected == STAFF_LIVE_BASELINE:
        return reviewed_staff_tooling_application_blobs(expected, source)
    if expected == SECURITY_LIVE_BASELINE:
        return reviewed_yorkeway_security_blobs(expected, source)
    if expected == OWNER_PUSH_RELEASE_BASELINE:
        return reviewed_owner_push_application_blobs(expected, source)
    if expected == YORKEWAY_RELEASE_BASELINE:
        return reviewed_yorkeway_application_blobs(expected, source)
    if expected == ROOM_MAIL_VPS_RELEASE_BASELINE:
        return reviewed_room_mail_vps_application_blobs(expected, source)
    if expected == ROOM_MAIL_FOCUS_RELEASE_BASELINE:
        return reviewed_room_mail_focus_application_blobs(expected, source)
    if expected == FIRST_HOST_RELEASE_BASELINE:
        return reviewed_first_host_application_blobs(expected, source)
    if expected == CAMERA_LOOKS_RELEASE_BASELINE:
        return reviewed_camera_looks_application_blobs(expected, source)
    if expected == INTEGRATED_EXPERIENCE_RELEASE_BASELINE:
        return reviewed_integrated_experience_application_blobs(expected, source)
    if expected == RECOVERY_AUDIT_RELEASE_BASELINE:
        return reviewed_recovery_audit_application_blobs(expected, source)
    if expected == FILTERS_ROOM_RELEASE_BASELINE:
        return reviewed_filters_room_application_blobs(expected, source)
    if expected == NAVIGATION_RELEASE_BASELINE:
        return reviewed_navigation_application_blobs(expected, source)
    if expected == FLASHES_RELEASE_BASELINE:
        return reviewed_flashes_application_blobs(expected, source)
    if expected == CINCO_RECOVERY_RELEASE_BASELINE:
        return reviewed_cinco_recovery_application_blobs(expected, source)
    if expected == CINCO_RELEASE_BASELINE and git("rev-parse", source + ":lib/registrations.ts") == CINCO_APPLICATION_BLOBS["lib/registrations.ts"]:
        return reviewed_cinco_application_blobs(expected, source)
    if expected == PARALLEL_RELEASE_BASELINE:
        return reviewed_parallel_application_blobs(expected, source)
    if expected == RSVP_READINESS_LIVE_BASELINE:
        return reviewed_readiness_application_blobs(expected, source)
    if expected == YORKE_RELEASE_BASELINE:
        return reviewed_yorke_application_blobs(expected, source)
    if expected != WORKSPACE_RELEASE_BASELINE:
        return REVIEWED_APPLICATION_BLOBS
    require(git("rev-parse", expected + "^{tree}") == WORKSPACE_BASE_TREE
            and git("rev-parse", WORKSPACE_APP_SNAPSHOT + "^{tree}") == WORKSPACE_APP_TREE
            and git("rev-list", "--parents", "-n", "1", WORKSPACE_APP_SNAPSHOT)
            == WORKSPACE_APP_SNAPSHOT + " " + expected,
            "Workspace snapshot or its exact baseline changed.")
    require(set(git("diff", "--name-only", expected, WORKSPACE_APP_SNAPSHOT).splitlines())
            == set(WORKSPACE_APPLICATION_BLOBS) | WORKSPACE_MIGRATION_FILES,
            "Workspace snapshot differs from its complete reviewed inventory.")
    # C must be independently selected and already merged, with no application
    # changes. P copies S application bytes onto C; S need not be a P ancestor.
    verify_trusted_operator(source)
    trusted = os.environ["BECORE_TRUSTED_BASE"]
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, trusted],
                   check=True, env=git_environment(), timeout=60)
    require(set(git("diff", "--name-only", expected, trusted).splitlines()) <= WORKSPACE_CONTROL_FILES,
            "Workspace trusted controls contain application changes.")
    require(set(git("diff", "--name-only", WORKSPACE_APP_SNAPSHOT, source).splitlines())
            <= WORKSPACE_CONTROL_FILES,
            "Workspace candidate differs from the exact application snapshot.")
    pins = {**REVIEWED_APPLICATION_BLOBS, **WORKSPACE_APPLICATION_BLOBS}
    for name in sorted(WORKSPACE_CONTROL_FILES):
        blob = git("rev-parse", trusted + ":" + name)
        require(git("rev-parse", source + ":" + name) == blob,
                "Workspace candidate controls differ from the trusted baseline.")
        pins[name] = blob
    # SQL still requires its independent reviewed-migration entry and validator.
    return pins


# One exact VPS-only SeevCash verifier release. Not a provider routing change.
SEEV_RELEASE_MAIN = 'd2178a7a06b38e249d25aaee2120ed9c24652064'
SEEV_RELEASE_MAIN_TREE = '01068b5b7e2254df27cb1b563856facced5c4397'
SEEV_RELEASE_SNAPSHOT = '5cc430ecca63617c20e41672cbe511586ebf9d73'
SEEV_RELEASE_TREE = 'a0ee4f5c58c1c98a8d9148ba8409c399e19a8eff'
SEEV_RELEASE_CONTROLS = frozenset({
    'tests/d1-recovery-privacy.test.mjs',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/test_box_office_standby_boundary.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_yorkeway_release.py',
})
SEEV_RELEASE_BRANCH = 'release/seev-hermes-verifier-20261201'
SEEV_RELEASE_BROWSER_WORKFLOW = '9437b186644e1b44820fd7ae02bd4a129b97269a'
SEEV_RELEASE_LIVE = '78799f643909452de46b36fb3c0e3c4b8c730382'
SEEV_RELEASE_LIVE_TREE = 'bba11bdd667f7b0963ae45f72187c00e1c615792'
SEEV_WEBHOOK_BRANCH = 'release/seev-webhook-only-runtime'
SEEV_WEBHOOK_SOURCE = '640fcaf4d02de26ad468b0f6366db3d632432f1b'
SEEV_WEBHOOK_TREE = 'bf15143364ff165b86697a00b7dcf084e84d8bc5'
SEEV_WEBHOOK_CHANGED = frozenset({
    'docs/runbooks/seevplus.md',
    'lib/seevplus.ts',
    'package-lock.json',
    'package.json',
    'runtime/vps/package.json',
    'tests/e2e/shuko-announcement.spec.ts',
    'tests/e2e/shuko-catalogue-lock.ts',
    'tests/e2e/shuko-checkout-flyer.spec.ts',
    'tests/seevplus.test.ts',
    'tests/tooling-glob.test.mjs',
    'vendor/minimatch-compat/package.json',
})
SEEV_RELEASE_DELTA = frozenset({
    '.github/workflows/browser-audit.yml',
    '.github/workflows/deploy.yml',
    '.github/workflows/tickets-release-impact.yml',
    'AGENTS.md',
    'docs/reliability/tickets-release-impact.md',
    'docs/runbooks/seevplus.md',
    'lib/seevplus.ts',
    'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_code_release.py',
    'package-lock.json',
    'package.json',
    'runtime/vps/package.json',
    'scripts/release-impact/release_impact.py',
    'scripts/release-impact/report_release_impact.py',
    'scripts/release-impact/test_release_impact.py',
    'tests/browser-environment.test.mjs',
    'tests/e2e/my-nights-studio.spec.ts',
    'tests/e2e/shuko-announcement.spec.ts',
    'tests/e2e/shuko-catalogue-lock.ts',
    'tests/e2e/shuko-checkout-flyer.spec.ts',
    'tests/repository-boundaries.test.mjs',
    'tests/seevplus.test.ts',
    'tests/test_tickets_release_impact_routing.py',
    'tests/tooling-glob.test.mjs',
    'vendor/minimatch-compat/package.json',
})


def verify_seev_browser_scope(expected, candidate, *, parallel_v1):
    if expected == SEEV_RELEASE_LIVE or candidate.get('head_branch') == SEEV_RELEASE_BRANCH:
        require(expected == SEEV_RELEASE_LIVE and candidate.get('head_branch') == SEEV_RELEASE_BRANCH
                and candidate.get('event') == 'workflow_dispatch' and parallel_v1,
                'Seev verifier requires its exact manually dispatched parallel browser candidate.')


def verify_seev_host_browser_scope(expected, proof):
    candidate = proof.get('candidateVerification') or {}
    verify_seev_browser_scope(expected, candidate,
                              parallel_v1=(candidate.get('schema') == 'tickets-parallel-candidate/v2'
                                           and candidate.get('workflow_blob') == SEEV_RELEASE_BROWSER_WORKFLOW))


def verify_seev_webhook_host_scope(expected, source, proof, changes):
    lane = proof.get('candidateVerification') or {}
    approval = proof.get('seevWebhookApproval')
    require(expected == SEEV_RELEASE_LIVE and source == SEEV_WEBHOOK_SOURCE
            and proof.get('sourceTree') == proof.get('candidateTree') == SEEV_WEBHOOK_TREE
            and proof.get('candidateSha') == source
            and len(changes) == len(SEEV_WEBHOOK_CHANGED) and set(changes) == SEEV_WEBHOOK_CHANGED
            and not migration_plan(changes),
            'Webhook cutover must use its exact live base, runtime tree, and file inventory.')
    require(type(approval) is dict and set(approval) == {'pullRequest', 'reviewedHead', 'reviewer', 'mergeCommit'}
            and type(approval['pullRequest']) is int and 0 < approval['pullRequest'] < 10 ** 20
            and approval['reviewer'] == 'bechirobob'
            and all(isinstance(approval[key], str) and SHA.fullmatch(approval[key])
                    for key in ('reviewedHead', 'mergeCommit')),
            'Webhook cutover requires the independently reviewed and merged approval receipt.')
    require(type(lane) is dict and lane.get('schema') == 'tickets-parallel-candidate/v2'
            and lane.get('head_branch') == SEEV_WEBHOOK_BRANCH and lane.get('event') == 'workflow_dispatch'
            and lane.get('workflow_blob') == SEEV_RELEASE_BROWSER_WORKFLOW
            and lane.get('audit_trusted_base') == expected,
            'Webhook cutover requires the exact manually dispatched browser evidence.')


def verify_seev_release_source(expected, source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    for revision, pinned in ((expected, SEEV_RELEASE_LIVE_TREE),
                             (SEEV_RELEASE_MAIN, SEEV_RELEASE_MAIN_TREE),
                             (SEEV_RELEASE_SNAPSHOT, SEEV_RELEASE_TREE)):
        require(git('rev-parse', revision + '^{tree}') == pinned,
                'Seev verifier release tree pin differs.')
    require(git('merge-base', SEEV_RELEASE_MAIN, trusted) == SEEV_RELEASE_MAIN
            and git('merge-base', SEEV_RELEASE_SNAPSHOT, source) == SEEV_RELEASE_SNAPSHOT,
            'Seev verifier release ancestry differs.')
    base = rsc_patch_tree_entries(SEEV_RELEASE_MAIN)
    controls = rsc_patch_tree_entries(trusted)
    reviewed = rsc_patch_tree_entries(SEEV_RELEASE_SNAPSHOT)
    require({p for p in base.keys() | controls.keys() if base.get(p) != controls.get(p)} == SEEV_RELEASE_CONTROLS
            and all(controls[p][0] == '100644' for p in SEEV_RELEASE_CONTROLS),
            'Seev verifier trusted controls changed outside their isolated review.')
    require(rsc_patch_tree_entries(source) == {**reviewed, **{p: controls[p] for p in SEEV_RELEASE_CONTROLS}},
            'Seev verifier source differs from the exact reviewed application and trusted controls.')
    require(set(changed) == SEEV_RELEASE_DELTA | SEEV_RELEASE_CONTROLS and not migration_plan(changed),
            'Seev verifier has changes outside the reviewed inventory.')


# Allow the Guest List journey from the current VPS without the staged SeevCash code.
GUEST_LIST_BRANCH = 'release/guest-list-customer-journey'
GUEST_LIST_MAIN = 'e9a0a48c85d3de5814a75d087caece96ddf9f5a4'
GUEST_LIST_MAIN_TREE = '20cb95748731f7be417102463b3f3e8f936dcd8b'
GUEST_LIST_SNAPSHOT = 'cd9203b1510faff5b950447ff39d65e553c3c362'
GUEST_LIST_SNAPSHOT_TREE = '7fcc31e0a8ca2ffcead609f602e55b2fa5439ca8'
GUEST_LIST_CONTROLS = frozenset({
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_yorkeway_release.py',
})
# SHA-256 of the sorted, LF-terminated changed paths from live to the snapshot.
# The independently reviewed control paths already differ in those trees.
GUEST_LIST_DELTA = '11aba5b2dc50ef1df7fda7a14c8b9879b6e9fbb07daefe2f67a47ee56fc6af5e'


def verify_guest_list_browser_scope(expected, candidate, *, parallel_v1):
    require(expected == SEEV_RELEASE_LIVE and candidate.get('head_branch') == GUEST_LIST_BRANCH
            and candidate.get('event') == 'workflow_dispatch' and parallel_v1,
            'Guest List requires its exact manually dispatched parallel browser candidate.')


def verify_guest_list_changed_paths(changed):
    inventory = '\n'.join(sorted(changed)) + '\n'
    require(hashlib.sha256(inventory.encode()).hexdigest() == GUEST_LIST_DELTA
            and not migration_plan(changed),
            'Guest List changed paths differ from the reviewed release.')


def verify_guest_list_release_source(expected, source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    for revision, tree in ((expected, SEEV_RELEASE_LIVE_TREE), (GUEST_LIST_MAIN, GUEST_LIST_MAIN_TREE),
                           (GUEST_LIST_SNAPSHOT, GUEST_LIST_SNAPSHOT_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree, 'Guest List release tree pin differs.')
    require(expected == SEEV_RELEASE_LIVE
            and git('merge-base', GUEST_LIST_MAIN, trusted) == GUEST_LIST_MAIN
            and git('merge-base', GUEST_LIST_SNAPSHOT, source) == GUEST_LIST_SNAPSHOT,
            'Guest List release ancestry differs.')
    main, controls, reviewed = map(rsc_patch_tree_entries, (GUEST_LIST_MAIN, trusted, GUEST_LIST_SNAPSHOT))
    require({path for path in main.keys() | controls.keys() if main.get(path) != controls.get(path)}
            == GUEST_LIST_CONTROLS
            and all(controls.get(path, ('',))[0] == '100644' for path in GUEST_LIST_CONTROLS),
            'Guest List trusted controls changed outside their isolated review.')
    require(rsc_patch_tree_entries(source) == {**reviewed, **{path: controls[path] for path in GUEST_LIST_CONTROLS}},
            'Guest List source differs from the exact reviewed application and trusted controls.')
    verify_guest_list_changed_paths(changed)


def verify_guest_list_host_scope(expected, lane, changed, *, enable_crypto, enable_first_host, recover_prepared):
    verify_guest_list_browser_scope(expected, lane,
                                    parallel_v1=(lane.get('schema') == 'tickets-parallel-candidate/v2'
                                                 and lane.get('workflow_blob') == SEEV_RELEASE_BROWSER_WORKFLOW))
    verify_guest_list_changed_paths(changed)
    require(not enable_crypto and not enable_first_host and not recover_prepared,
            'Guest List cannot change payment settings or use recovery activation.')


GUEST_LIST_VISUAL_BRANCH = 'release/guest-list-visual-runtime'
GUEST_LIST_VISUAL_SOURCE = 'f9906db1ab30f77bdc1ff962c50ab2647b901bf2'
GUEST_LIST_VISUAL_TREE = '530d114e7636c760be11003003c2cc016fa572b2'
GUEST_LIST_VISUAL_DELTA = '4576aa2b03e1aeb0c2713d793202bf3ae63b135cb8ca134631b109ddfc16dbd4'


def verify_guest_list_visual_host_scope(expected, source, proof, changed, *,
                                        enable_crypto, enable_first_host, recover_prepared):
    lane = proof.get('candidateVerification') or {}
    inventory = '\n'.join(sorted(changed)) + '\n'
    require(expected == SEEV_WEBHOOK_SOURCE and source == GUEST_LIST_VISUAL_SOURCE
            and proof.get('candidateSha') == source
            and proof.get('sourceTree') == proof.get('candidateTree') == GUEST_LIST_VISUAL_TREE
            and hashlib.sha256(inventory.encode()).hexdigest() == GUEST_LIST_VISUAL_DELTA
            and not migration_plan(changed)
            and not (enable_crypto or enable_first_host or recover_prepared),
            'Guest List visual release must match the pinned code-only candidate and live baseline.')
    approval = proof.get('guestListVisualApproval')
    require(type(approval) is dict and set(approval) == {'pullRequest', 'reviewedHead', 'reviewer', 'mergeCommit'}
            and type(approval['pullRequest']) is int and 0 < approval['pullRequest'] < 10 ** 20
            and approval['reviewer'] == 'bechirobob'
            and all(isinstance(approval[key], str) and SHA.fullmatch(approval[key])
                    for key in ('reviewedHead', 'mergeCommit')),
            'Guest List visual release requires the independently reviewed and merged approval receipt.')
    require(lane.get('schema') == 'tickets-parallel-candidate/v2'
            and lane.get('head_branch') == GUEST_LIST_VISUAL_BRANCH
            and lane.get('event') == 'workflow_dispatch'
            and lane.get('workflow_blob') == SEEV_RELEASE_BROWSER_WORKFLOW
            and lane.get('audit_trusted_base') == SEEV_RELEASE_LIVE,
            'Guest List visual release requires the exact manually dispatched browser evidence.')


TABLE_PAYMENT_BRANCH = 'release/tickets-table-payments-20261207'
TABLE_PAYMENT_BASE = GUEST_LIST_VISUAL_SOURCE
TABLE_PAYMENT_SOURCE = '0b4e0b914d9e0c6d8977f155b8a207c178eb25cb'
TABLE_PAYMENT_TREE = '9731b3141c5d560763e034ae046d7dfd03611272'
TABLE_PAYMENT_BROWSER_RUN = '47720290005'
TABLE_PAYMENT_RUNTIME_RUN = '47720336451'
# SHA-256 of Git's full raw, no-renames diff (old/new modes and blob IDs,
# status and path, one LF-terminated record per entry in Git's default order).
TABLE_PAYMENT_DELTA = '2fe663e4f762bc6bd1f4e462300e778423c37e538fe0d06821dbb79591488681'


def table_payment_inventory_paths(inventory):
    # Keep one record per array element: embedded LF must not let a caller
    # retain the digest while hiding a path from the changed-files cross-check.
    require(type(inventory) is list and all(isinstance(line, str) and line.isascii()
            and '\n' not in line and '\r' not in line and line.count('\t') == 1 for line in inventory)
            and hashlib.sha256(('\n'.join(inventory) + '\n').encode()).hexdigest() == TABLE_PAYMENT_DELTA,
            'Table payments require the exact reviewed Git blob and mode inventory.')
    return [line.rsplit('\t', 1)[1] for line in inventory]


def verify_table_payment_release_source(expected, source):
    """Independent collector check in a full Git checkout; never needed on the VPS."""
    require((expected, source) == (TABLE_PAYMENT_BASE, TABLE_PAYMENT_SOURCE),
            'Table payments require the pinned live-to-source transition.')
    require(git('rev-list', '--parents', '-n', '1', source).split() == [source, expected]
            and git('rev-parse', source + '^{tree}') == TABLE_PAYMENT_TREE,
            'Table payments require the exact sole parent and tree.')
    inventory = git('diff', '--raw', '--full-index', '--no-abbrev', '--no-renames', '--no-ext-diff',
                    '--no-textconv', '--no-color', '--no-relative', '-O', os.devnull, expected, source, '--').splitlines()
    return inventory, table_payment_inventory_paths(inventory)


def is_table_payment_host_release(expected, source, proof, changed):
    lane = proof.get('candidateVerification') or {}
    return (expected == TABLE_PAYMENT_BASE or source == TABLE_PAYMENT_SOURCE
            or proof.get('candidateSha') == TABLE_PAYMENT_SOURCE
            or TABLE_PAYMENT_TREE in (proof.get('sourceTree'), proof.get('candidateTree'))
            or lane.get('head_branch') == TABLE_PAYMENT_BRANCH
            or 'tablePaymentApproval' in proof or 'tablePaymentInventory' in proof
            or bool(TABLE_PAYMENT_MIGRATIONS.keys() & set(changed)))


def verify_table_payment_host_scope(expected, source, proof, changed, *, run_id, attempt,
                                    enable_crypto, enable_first_host, recover_prepared, seev_webhook):
    require((expected, source) == (TABLE_PAYMENT_BASE, TABLE_PAYMENT_SOURCE)
            and proof.get('candidateSha') == source
            and proof.get('sourceTree') == proof.get('candidateTree') == TABLE_PAYMENT_TREE
            and not (enable_crypto or enable_first_host or recover_prepared or seev_webhook),
            'Table payments require the pinned transition without config changes or prepared recovery.')
    paths = table_payment_inventory_paths(proof.get('tablePaymentInventory'))
    plan = migration_plan(TABLE_PAYMENT_MIGRATIONS)
    require(len(changed) == len(paths) and set(changed) == set(paths)
            and {path for path in changed if path.startswith('drizzle/')} == TABLE_PAYMENT_MIGRATIONS.keys()
            and migration_plan(changed) == proof.get('migrations') == plan,
            'Table payments require the complete reviewed inventory and only migrations 0074/0075.')
    lane = proof.get('candidateVerification')
    require(type(lane) is dict and lane.get('schema') == 'tickets-parallel-candidate/v2'
            and lane.get('head_branch') == TABLE_PAYMENT_BRANCH and lane.get('event') == 'workflow_dispatch'
            and lane.get('workflow_blob') == SEEV_RELEASE_BROWSER_WORKFLOW
            and lane.get('audit_trusted_base') == SEEV_RELEASE_LIVE
            and proof.get('candidateRun') == run_id == TABLE_PAYMENT_BROWSER_RUN and attempt == '1'
            and type(proof.get('candidateAttempt')) is int and proof['candidateAttempt'] == 1,
            'Table payments require the exact manual browser run and first attempt.')
    runtime_run = proof.get('runtimeRun')
    require(runtime_run == TABLE_PAYMENT_RUNTIME_RUN and runtime_run != run_id
            and type(proof.get('runtimeAttempt')) is int and proof['runtimeAttempt'] == 1,
            'Table payments require separate first-attempt Linux runtime evidence.')
    approval = proof.get('tablePaymentApproval')
    require(type(approval) is dict and set(approval) == {'pullRequest', 'reviewedHead', 'reviewer', 'mergeCommit'}
            and type(approval['pullRequest']) is int and 0 < approval['pullRequest'] < 10 ** 20
            and approval['reviewer'] == 'bechirobob'
            and all(isinstance(approval[key], str) and SHA.fullmatch(approval[key])
                    and approval[key] not in (expected, source) for key in ('reviewedHead', 'mergeCommit'))
            and approval['reviewedHead'] != approval['mergeCommit'],
            'Table payments require an independent merged owner approval receipt.')


VIP_PRESENTATION_BASE = TABLE_PAYMENT_SOURCE
VIP_PRESENTATION_SOURCE = '7217881c5eb6fea06c20c462224d97f14ae50ab1'
VIP_PRESENTATION_TREE = '6b1a97fb1f4ab6f722bf369d278a2e2436fe778e'
VIP_PRESENTATION_BRANCH = 'fix/vip-table-presentation'
VIP_PRESENTATION_BROWSER_RUN = '47736967227'
VIP_PRESENTATION_RUNTIME_RUN = '47737374543'
VIP_PRESENTATION_LINUX_ARTIFACT_ID = 16024222081
VIP_PRESENTATION_LINUX_ARTIFACT_DIGEST = 'sha256:06720ab6177b44cf48affa400beb3c4b4afc868af7e81a62f350f43001a2c190'
VIP_PRESENTATION_ARCHIVE_DIGEST = '15035fa1e56c3329087abc6506dc68821163c22455c03a7dc62c715ce846112f'
VIP_PRESENTATION_MANIFEST_DIGEST = '9e8b2ec36dfff4de73878e7f11dc8bdc715c67f37302d5dbeb755ef2ab3bf49e'
VIP_PRESENTATION_AUDIT_DIGEST = 'e2cee673d7fc5db8c141d721ffa8f0041662031c615a109ed585e274b4c1fe88'
VIP_PRESENTATION_DELTA = 'bd6a1d16580c1259c2b0adbe7bcdadf6320fddc10963639b67608534dc64fa7d'


def vip_presentation_inventory_paths(inventory):
    # One ASCII raw Git record per element; do not allow LF folding or quoting.
    require(type(inventory) is list and len(inventory) == 15 and all(type(line) is str and re.fullmatch(
        r':(?:000000|100644) 100644 [a-f0-9]{40} [a-f0-9]{40} [AM]\t[A-Za-z0-9_.\[\]/-]+', line)
        for line in inventory)
        and hashlib.sha256(('\n'.join(inventory) + '\n').encode()).hexdigest() == VIP_PRESENTATION_DELTA,
        'VIP presentation requires the exact reviewed raw Git inventory.')
    return [record.split('\t', 1)[1] for record in inventory]


def verify_vip_presentation_host_scope(expected, source, proof, *, run_id, attempt):
    require((expected, source, run_id, attempt) == (VIP_PRESENTATION_BASE, VIP_PRESENTATION_SOURCE,
                VIP_PRESENTATION_BROWSER_RUN, '1'), 'VIP presentation requires the exact live transition and attempt.')
    require(type(proof) is dict and set(proof) == {'version', 'repository', 'source', 'expectedActive',
            'sourceTree', 'candidateTree', 'candidateSha', 'ancestryVerified', 'archiveSha256',
            'candidateVerification', 'dependencyAudit', 'candidateRun', 'candidateAttempt',
            'runtimeRun', 'runtimeAttempt', 'changedFiles', 'migrations', 'vipPresentationInventory',
            'vipPresentationApproval', 'vipPresentationRuntime'}
            and proof['candidateSha'] == proof['source'] == source and proof['expectedActive'] == expected
            and proof['sourceTree'] == proof['candidateTree'] == VIP_PRESENTATION_TREE
            and proof['candidateRun'] == run_id and type(proof['candidateAttempt']) is int
            and proof['candidateAttempt'] == 1 and proof['runtimeRun'] == VIP_PRESENTATION_RUNTIME_RUN
            and type(proof['runtimeAttempt']) is int and proof['runtimeAttempt'] == 1
            and proof['repository'] == 'bechirobob/tickets' and type(proof['version']) is int
            and proof['version'] == 1 and proof['ancestryVerified'] is True
            and proof['archiveSha256'] == VIP_PRESENTATION_ARCHIVE_DIGEST,
            'VIP presentation has incomplete or wrong exact producer provenance.')
    paths = vip_presentation_inventory_paths(proof['vipPresentationInventory'])
    require(proof['changedFiles'] == paths and len(set(paths)) == len(paths)
            and proof['migrations'] == migration_plan(paths) == [],
            'VIP presentation cannot change configuration, payment logic, or apply migrations.')
    lane = proof['candidateVerification']
    require(type(lane) is dict and lane.get('head_branch') == VIP_PRESENTATION_BRANCH
            and lane.get('schema') == 'tickets-parallel-candidate/v2',
            'VIP presentation requires the pinned first-attempt browser proof.')
    validate_parallel_proof(lane, repository=proof['repository'], candidate=source, tree=VIP_PRESENTATION_TREE,
                            run_id=run_id, attempt=1)
    approval = proof['vipPresentationApproval']
    require(type(approval) is dict and set(approval) == {'pullRequest', 'reviewedHead', 'reviewer', 'mergeCommit'}
            and type(approval['pullRequest']) is int and 0 < approval['pullRequest'] < 10 ** 20
            and approval['reviewer'] == 'bechirobob'
            and all(type(approval[key]) is str and SHA.fullmatch(approval[key])
                    and approval[key] not in (expected, source) for key in ('reviewedHead', 'mergeCommit'))
            and approval['reviewedHead'] != approval['mergeCommit'],
            'VIP presentation requires the independently approved and merged controls receipt.')
    runtime = proof['vipPresentationRuntime']
    require(type(runtime) is dict and set(runtime) == {'artifactId', 'artifactDigest', 'manifestSha256'}
            and type(runtime['artifactId']) is int and runtime['artifactId'] == VIP_PRESENTATION_LINUX_ARTIFACT_ID
            and runtime['artifactDigest'] == VIP_PRESENTATION_LINUX_ARTIFACT_DIGEST
            and runtime['manifestSha256'] == VIP_PRESENTATION_MANIFEST_DIGEST,
            'VIP presentation requires the authenticated Linux archive receipt.')


# One application snapshot reconciles the two previously separate histories.
# Only the five independently merged control files may differ from that tree.
DECEMBER_LIVE = '7217881c5eb6fea06c20c462224d97f14ae50ab1'
DECEMBER_MAIN = '77dd635f1496da403ebda00619d865eeca37125e'
DECEMBER_INTEGRATION = '079805e258f71ab9db3ff6cded1c20398d97abfa'
DECEMBER_MOBILE = 'd2153d9260d443e5a9bfbdfc22d948800cc5cbf9'
DECEMBER_SNAPSHOT = '9ca54ca013289f7e1e49bac241a655e96f5bd766'
DECEMBER_TREE = '4e809598c2d34b9be3f2b66e2f8a4df1746f08c3'
DECEMBER_BRANCH = 'release/tickets-review-kofi-20261216'
DECEMBER_CONTROLS = frozenset({
    'ops/vps/test_yorkeway_release.py',
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
})
DECEMBER_PATHS_SHA256 = '4f6932d0ac1bb85174f8899dd1926084a28bff59041f9c312e6fca72c4a6449c'


CALENDAR_BASE = 'cab81baa799ae75034d701f330d6c77678075cd7'
CALENDAR_BASE_TREE = '578747932730f64a97d25a5de0791a194cfd25a6'
CALENDAR_PROFILE = '296b3646365b1d4be81b0160707fff585e71eb80'
CALENDAR_LAYOUT = '8dfa2c5cac7bb70a29d34373d842fdbddf9c0e0a'
CALENDAR_SNAPSHOT = 'dbf39b5b97e9b1eb0365f78da9ee67f4546f7973'
CALENDAR_TREE = '08c5ae40bc582ab7650fb0d574ab3708f73815a6'
CALENDAR_CONTROLS = DECEMBER_CONTROLS
CALENDAR_BRANCH = 'release/tickets-host-calendar-20261216'
CALENDAR_APP = frozenset({
    'app/box-office-home.css',
    'app/globals.css',
    'app/hosts/[slug]/page.tsx',
    'app/hosts/page.tsx',
    'lib/site-host.ts',
    'scripts/capture-iphone-layouts.mjs',
    'scripts/iphone-layout-parity.mjs',
    'tests/e2e/catalogue.ts',
    'tests/e2e/cuppy-guest.spec.ts',
    'tests/e2e/customer-feedback.spec.ts',
    'tests/e2e/guest-clarity.spec.ts',
    'tests/e2e/host-brand-identity.spec.ts',
    'tests/e2e/host-profile.spec.ts',
    'tests/e2e/mobile-app-behavior.spec.ts',
    'tests/e2e/public-runtime-evidence.spec.ts',
    'tests/e2e/room-identity.spec.ts',
    'tests/e2e/shuko-checkout-flyer.spec.ts',
    'tests/e2e/website-event-unlisting.spec.ts',
    'tests/host-brand-identity.test.ts',
    'tests/iphone-layout-parity.test.mjs',
})
CALENDAR_PATHS = CALENDAR_APP | CALENDAR_CONTROLS


def verify_calendar_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', CALENDAR_BASE + '^{tree}') == CALENDAR_BASE_TREE
            and git('rev-parse', CALENDAR_SNAPSHOT + '^{tree}') == CALENDAR_TREE
            and git('rev-list', '--parents', '-n', '1', CALENDAR_SNAPSHOT).split() ==
                [CALENDAR_SNAPSHOT, CALENDAR_LAYOUT]
            and git('rev-list', '--parents', '-n', '1', CALENDAR_LAYOUT).split() ==
                [CALENDAR_LAYOUT, CALENDAR_PROFILE]
            and git('rev-list', '--parents', '-n', '1', CALENDAR_PROFILE).split() ==
                [CALENDAR_PROFILE, CALENDAR_BASE]
            and git('diff', '--name-only', CALENDAR_PROFILE, CALENDAR_LAYOUT) == 'app/globals.css',
            'Host calendar snapshot differs from review.')
    for base, head, paths in ((CALENDAR_BASE, trusted, CALENDAR_CONTROLS),
                              (CALENDAR_BASE, CALENDAR_SNAPSHOT, CALENDAR_APP),
                              (CALENDAR_SNAPSHOT, source, CALENDAR_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Host calendar review scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(CALENDAR_CONTROLS))
            and sorted(changed) == sorted(CALENDAR_PATHS) and not migration_plan(changed),
            'Host calendar must use exactly the reviewed controls and application.')


ROOM_DROP_BASE = 'd1c2c04d0bcba5b28c74d350208b7caf82312c3a'
ROOM_DROP_BASE_TREE = 'a912b5e91cc3697185cd66bce0b1e0f18c7db4ea'
ROOM_DROP_SNAPSHOT = 'c465c1a25fd08eda1731e801492a60799d44a322'
ROOM_DROP_TREE = '13b645b17cf141c3ee77d9b05d871119168b479c'
ROOM_DROP_CONTROLS = DECEMBER_CONTROLS
ROOM_DROP_PREVIEW = 'c8439e1f0dfc66f660284632d9fae4282125fd64'
ROOM_DROP_PREVIEW_TREE = 'f552f5f1f52954c72211a0ad7b9b0cafaebaff39'
ROOM_DROP_INITIAL = '84f3daeb46c0cf1903d5fc92e8fde2ea94fc0482'
ROOM_DROP_BRANCH = 'release/tickets-room-shuko-return-20261216'
ROOM_DROP_APP = frozenset({
    'app/active-night-experience.tsx',
    'app/api/payments/initialize/route.ts',
    'app/api/registrations/route.ts',
    'app/box-office-footer.tsx',
    'app/box-office-home.css',
    'app/event/[slug]/event-screen.tsx',
    'app/events.ts',
    'app/home-room.css',
    'app/home-screen.tsx',
    'app/registration-form.tsx',
    'app/room-demo.css',
    'app/room-preview-carousel.tsx',
    'app/rsvp/[slug]/page.tsx',
    'lib/event-pricing.ts',
    'lib/registrations.ts',
    'lib/shuko-launch.ts',
    'public/events/shuko-clubhouse-2000s-night.webp',
    'styles/customer.css',
    'tests/e2e/room-demo.spec.ts',
    'tests/mobile-ui.test.mjs',
    'tests/payment-selection.test.ts',
    'tests/registration-readiness.test.mjs',
    'tests/room-demo-lifecycle.test.mjs',
})
ROOM_VITE_BASE = 'f2428637cc77464a229d08a73c1b38a603dbd682'
ROOM_VITE_BASE_TREE = '2ca50063f97d78b2017a240b9d3fc1706edf2684'
ROOM_VITE_SNAPSHOT = '5a5a014a805a966956fe6959179f89c52ed9ae4f'
ROOM_VITE_TREE = '2f96c1fc4bcabbc5b9cbbf7e68f73d211a67a6e3'
ROOM_VITE_CONTROLS = frozenset({
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
})
ROOM_VITE_PACKAGES = '41ed08043cef9bea935562e1c8a1e6990bb24aab'
ROOM_VITE_FILES = frozenset({'package.json', 'package-lock.json', 'mobile/package.json', 'mobile/package-lock.json', 'app/home-room.css'})
ROOM_RETURN_BASE = 'd96cf53da4b9c9a2a1ca715a24c73d524a3d97f3'
ROOM_RETURN_BASE_TREE = 'd61f05b7f59c4bedbdb4185a8d37a409d3b69ac7'
ROOM_RETURN_SNAPSHOT = '20049031807ecd551bc0aff1cb210ab19cbcfbfa'
ROOM_RETURN_TREE = '1424fc7f84cdd6ea52839f24d45e3824edf3bed8'
ROOM_RETURN_CONTROLS = ROOM_VITE_CONTROLS
ROOM_RETURN_FILES = frozenset({'app/box-office-footer.tsx', 'app/home-screen.tsx', 'tests/e2e/room-demo.spec.ts'})
ROOM_DROP_PATHS = ROOM_DROP_APP | ROOM_DROP_CONTROLS | ROOM_VITE_FILES


SHUKO_EMAIL_BASE = '2c64dc4ce67037c32b28cff9ea65539116bd2114'
SHUKO_EMAIL_BASE_TREE = '4248a13ed63596ee489738d1511bc1b0d17cc75c'
SHUKO_EMAIL_SNAPSHOT = '049b3a94c28b8e87616f1d6a8743e82c582ef3df'
SHUKO_EMAIL_TREE = 'ceb907aa3d58732321a191aab07182ae33cbfcc5'
SHUKO_EMAIL_CONTROLS = ROOM_RETURN_CONTROLS
SHUKO_EMAIL_LIVE = 'de8bcbb71a87182635a34437ddfecb6f27e9140d'
SHUKO_EMAIL_BRANCH = 'release/shuko-confirmation-email'
SHUKO_EMAIL_APP = frozenset({'lib/registrations.ts', 'tests/payment-selection.test.ts'})
SHUKO_EMAIL_PATHS = SHUKO_EMAIL_APP | SHUKO_EMAIL_CONTROLS | {SHUKO_FLYER_INHERITED}


def verify_shuko_email_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', SHUKO_EMAIL_BASE + '^{tree}') == SHUKO_EMAIL_BASE_TREE
            and git('rev-parse', SHUKO_EMAIL_SNAPSHOT + '^{tree}') == SHUKO_EMAIL_TREE
            and git('rev-list', '--parents', '-n', '1', SHUKO_EMAIL_SNAPSHOT).split() ==
                [SHUKO_EMAIL_SNAPSHOT, SHUKO_EMAIL_BASE],
            'Shuko confirmation snapshot differs from review.')
    # The publication workflow was merged after activation. It must stay byte-identical.
    for base, head, paths in ((SHUKO_EMAIL_LIVE, SHUKO_EMAIL_BASE, {SHUKO_FLYER_INHERITED}),
                              (SHUKO_EMAIL_BASE, trusted, SHUKO_EMAIL_CONTROLS),
                              (SHUKO_EMAIL_BASE, SHUKO_EMAIL_SNAPSHOT, SHUKO_EMAIL_APP),
                              (SHUKO_EMAIL_SNAPSHOT, source, SHUKO_EMAIL_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Shuko confirmation review scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(SHUKO_EMAIL_CONTROLS))
            and sorted(changed) == sorted(SHUKO_EMAIL_PATHS) and not migration_plan(changed),
            'Shuko confirmations require the exact reviewed controls and app.')


HOME_PREVIEW_BASE = '56435b4eb5bc50568ffab2f4bd628560f09b8ac5'
HOME_PREVIEW_BASE_TREE = 'a021d7ee4cd4dab4e72d57bbfb0521fa996247f8'
HOME_PREVIEW_SNAPSHOT = 'e29de6909e56f4d1c18eef8dd24b891221ac40d1'
HOME_PREVIEW_TREE = 'd9ab528775386b700edcfed2ba7d2a2cd42001fe'
HOME_PREVIEW_CONTROLS = ROOM_RETURN_CONTROLS
HOME_PREVIEW_BRANCH = 'release/homepage-flyer-transfer'
HOME_PREVIEW_APP = frozenset({
    'app/page.tsx', 'public/events/shuko-clubhouse-2000s-night-720.webp',
    'tests/e2e/public-journey.spec.ts', 'tests/rendered-html.test.mjs',
})
HOME_PREVIEW_PATHS = HOME_PREVIEW_APP | HOME_PREVIEW_CONTROLS


def verify_home_preview_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', HOME_PREVIEW_BASE + '^{tree}') == HOME_PREVIEW_BASE_TREE
            and git('rev-parse', HOME_PREVIEW_SNAPSHOT + '^{tree}') == HOME_PREVIEW_TREE
            and git('rev-list', '--parents', '-n', '1', HOME_PREVIEW_SNAPSHOT).split() ==
                [HOME_PREVIEW_SNAPSHOT, HOME_PREVIEW_BASE],
            'Homepage preview snapshot differs from review.')
    for base, head, paths in ((HOME_PREVIEW_BASE, trusted, HOME_PREVIEW_CONTROLS),
                              (HOME_PREVIEW_BASE, HOME_PREVIEW_SNAPSHOT, HOME_PREVIEW_APP),
                              (HOME_PREVIEW_SNAPSHOT, source, HOME_PREVIEW_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Homepage preview scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(HOME_PREVIEW_CONTROLS))
            and sorted(changed) == sorted(HOME_PREVIEW_PATHS) and not migration_plan(changed),
            'Homepage preview requires the exact reviewed controls and app.')


STAFF_HOST_BASE = '4c33a1366c889a1fa624309c08d8b0e4ad166425'
STAFF_HOST_BASE_TREE = 'ceb20554c3c2683c6479ef68efce73a22994b263'
STAFF_HOST_SNAPSHOT = '382c631fb1c1c6ffbb9400fc9452904331d515e5'
STAFF_HOST_TREE = '3bb9daf4eafdcdb71170668a63feed7cb86622ac'
STAFF_HOST_CONTROLS = ROOM_RETURN_CONTROLS
STAFF_HOST_BRANCH = 'release/staff-host-directory'
STAFF_HOST_APP = frozenset({
    'app/admin/accounts/staff-accounts.tsx',
    'app/admin/curation-desk.tsx',
    'app/admin/events/event-operations.tsx',
    'app/admin/host-directory/directory.tsx',
    'app/admin/host-directory/host-controls.tsx',
    'app/admin/host-directory/hosts.css',
    'app/admin/host-directory/page.tsx',
    'app/admin/hosts/host-applications.tsx',
    'app/admin/layout.tsx',
    'app/admin/login/login-form.tsx',
    'app/admin/operations-nav.tsx',
    'app/admin/operations/event-operations-hub.tsx',
    'app/admin/orders/order-operations.tsx',
    'app/admin/platform-audience/platform-audience.tsx',
    'app/admin/refresh-button.tsx',
    'app/admin/rooms/room-operations.tsx',
    'app/admin/staff.css',
    'app/admin/support/support-operations.tsx',
    'app/admin/today/data.tsx',
    'app/admin/today/page.tsx',
    'app/admin/today/tasks.tsx',
    'app/admin/today/today.css',
    'app/admin/today/today.tsx',
    'app/admin/yorkeway-audience/yorkeway-audience.tsx',
    'app/api/admin/host-applications/route.ts',
    'app/api/admin/hosts/route.ts',
    'app/api/admin/operations/route.ts',
    'app/api/admin/session/route.ts',
    'app/api/admin/submissions/route.ts',
    'app/api/admin/support/route.ts',
    'app/api/admin/today/route.ts',
    'app/api/customer/my-nights/route.ts',
    'app/api/customer/preferences/route.ts',
    'app/api/public/events/route.ts',
    'app/api/submissions/route.ts',
    'app/event/[slug]/page.tsx',
    'app/hosts/[slug]/page.tsx',
    'app/hosts/page.tsx',
    'app/operations-design.css',
    'app/organizer/submit/submission-form.tsx',
    'app/organizer/workspace/organizer-suite.tsx',
    'app/staff/page.tsx',
    'app/workspace-chrome.tsx',
    'app/workspace.css',
    'db/schema.ts',
    'docs/operations/workspace-navigation.md',
    'drizzle/0076_staff_today.sql',
    'drizzle/0077_host_directory.sql',
    'lib/admin-session.ts',
    'lib/event-experience.ts',
    'lib/event-readiness.ts',
    'lib/host-applications.ts',
    'lib/host-directory.ts',
    'lib/room-host-first-post.ts',
    'lib/site-host.ts',
    'lib/staff-roles.ts',
    'lib/staff-tasks.ts',
    'lib/staff-today.ts',
    'lib/staff-views.ts',
    'tests/e2e/operations.spec.ts',
    'tests/host-directory.test.ts',
    'tests/mobile-ui.test.mjs',
    'tests/staff-password-client.test.mjs',
    'tests/staff-today.test.ts',
})
STAFF_HOST_PATHS = STAFF_HOST_APP | STAFF_HOST_CONTROLS
STAFF_HOST_MIGRATIONS = {
    'drizzle/0076_staff_today.sql': {
        'blob': '17641cfdb7fb6f01bf954b4c589fc481c0c3907b',
        'sha256': 'b5214f60c06bab73410526b1421ef3fa8bfa3a99e9451c7846faca9395a05ddf',
        'beforeSchemaSha256': 'fade7ce3fe1ef2e7e0c9881b552726234aa8b26f9e5cfae7e510e468b64660eb',
        'schemaSha256': 'e5e6bcb0c986c4aa2488b3f6b9c0f4c5789f87e1f9842f5549ea916319897bdf',
        'objects': ['operational_audit_events', 'operational_audit_time', 'staff_accounts',
                    'staff_notice_reads', 'staff_task_updates', 'staff_tasks', 'staff_tasks_assigned',
                    'staff_tasks_open'],
        'writers': ['operational_audit_events', 'staff_accounts'],
        'statementCount': 6,
    },
    'drizzle/0077_host_directory.sql': {
        'blob': '432a509e0e5691b676386b514943ec960c75500d',
        'sha256': '8ebf73212e225342177d04d153b7d14dc8ddf239d80370497c12527d8f076064',
        'beforeSchemaSha256': '76197f80b45ad0f2edaab6947b277f3d0f01b28250ea1f8a7606437eb41df7c4',
        'schemaSha256': '9a2018ddcfcb1b189eaff00b23f44c0b608aca824447d84ee2c292c9ca460efb',
        'objects': ['curated_event_records', 'hosts', 'party_submissions'],
        'writers': ['hosts', 'party_submissions', 'curated_event_records'],
        'statementCount': 4,
    },
}


def verify_staff_host_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', STAFF_HOST_BASE + '^{tree}') == STAFF_HOST_BASE_TREE
            and git('rev-parse', STAFF_HOST_SNAPSHOT + '^{tree}') == STAFF_HOST_TREE
            and git('merge-base', STAFF_HOST_BASE, STAFF_HOST_SNAPSHOT) == STAFF_HOST_BASE,
            'Staff and hosts snapshot differs from review.')
    for base, head, paths in ((STAFF_HOST_BASE, trusted, STAFF_HOST_CONTROLS),
                              (STAFF_HOST_BASE, STAFF_HOST_SNAPSHOT, STAFF_HOST_APP),
                              (STAFF_HOST_SNAPSHOT, source, STAFF_HOST_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Staff and hosts scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(STAFF_HOST_CONTROLS))
            and sorted(changed) == sorted(STAFF_HOST_PATHS)
            and migration_plan(changed) == migration_plan(STAFF_HOST_MIGRATIONS),
            'Staff and hosts requires the exact reviewed controls and app.')


HOST_SUITE_BASE = '0a64c336164ffdd84bcfe724b932177486d2d5fa'
HOST_SUITE_BASE_TREE = 'aa6b839e7ee14ecf09e968b5e3ac60e1780a1e42'
HOST_SUITE_SNAPSHOT = '034329d7e31b53e9b6eeba117c1654f0e97b1abb'
HOST_SUITE_TREE = 'fcdac0f17844c041d90b6dff6a2ace6501ae55a6'
HOST_SUITE_CONTROLS = ROOM_RETURN_CONTROLS
HOST_SUITE_BRANCH = 'release/host-workspace'
HOST_SUITE_APP = frozenset({
    'app/admin/host-directory/directory.tsx',
    'app/admin/today/data.tsx',
    'app/admin/today/tasks.tsx',
    'app/api/organizer/tools/route.ts',
    'app/organizer/workspace/host-dashboard.css',
    'app/organizer/workspace/host-dashboard.tsx',
    'app/organizer/workspace/organizer-suite.tsx',
    'app/organizer/workspace/page.tsx',
    'app/organizer/workspace/suite-shared.tsx',
    'app/workspace-chrome.tsx',
    'docs/operations/workspace-navigation.md',
    'lib/organizer-records.ts',
    'lib/staff-tasks.ts',
    'tests/e2e/operations.spec.ts',
    'tests/organizer-business.test.ts',
})
HOST_SUITE_PATHS = HOST_SUITE_APP | HOST_SUITE_CONTROLS


def verify_host_suite_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', HOST_SUITE_BASE + '^{tree}') == HOST_SUITE_BASE_TREE
            and git('rev-parse', HOST_SUITE_SNAPSHOT + '^{tree}') == HOST_SUITE_TREE
            and git('rev-list', '--parents', '-n', '1', HOST_SUITE_SNAPSHOT).split() ==
                [HOST_SUITE_SNAPSHOT, HOST_SUITE_BASE],
            'Host workspace snapshot differs from review.')
    for base, head, paths in ((HOST_SUITE_BASE, trusted, HOST_SUITE_CONTROLS),
                              (HOST_SUITE_BASE, HOST_SUITE_SNAPSHOT, HOST_SUITE_APP),
                              (HOST_SUITE_SNAPSHOT, source, HOST_SUITE_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Host workspace scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(HOST_SUITE_CONTROLS))
            and sorted(changed) == sorted(HOST_SUITE_PATHS) and not migration_plan(changed),
            'Host workspace requires the exact reviewed controls and app.')


OPENING_RSVP_BASE = 'fc239906d779163c629729d68b49c4146bbc7463'
OPENING_RSVP_BASE_TREE = '9fa4239669793cb11018bd4a49fc5d86ee3c7d3c'
OPENING_RSVP_SNAPSHOT = 'e8375b4e8fc92c2d4f10b21be2c58d2c579a44bf'
OPENING_RSVP_TREE = '315cd3e9c51e42be068bffefea369f2de93fc8be'
OPENING_RSVP_BRANCH = 'feat/free-rsvp-then-paid-20261223'
OPENING_RSVP_CONTROLS = ROOM_RETURN_CONTROLS
OPENING_RSVP_PATH = 'drizzle/0078_free_then_paid_registrations.sql'
OPENING_RSVP_APP = frozenset({
    'app/api/admin/registrations/route.ts',
    'app/event/[slug]/event-screen.tsx',
    'app/events.ts',
    'app/registration-form.tsx',
    'app/registration-manager.tsx',
    'app/rsvp/[slug]/page.tsx',
    'db/schema.ts',
    'drizzle/0078_free_then_paid_registrations.sql',
    'lib/customer-screen.ts',
    'lib/event-pricing.ts',
    'lib/registrations.ts',
    'tests/rsvp-audience.test.ts',
})
OPENING_RSVP_PATHS = OPENING_RSVP_APP | OPENING_RSVP_CONTROLS
OPENING_RSVP_MIGRATIONS = {
    OPENING_RSVP_PATH: {
        'blob': '3d41f75b940d381195af1d6a3e6e3e657cfb393f',
        'sha256': '9d49841e03f9e0d3e412005f1065744fbb4bfd4a161cc7c4699b211588e53113',
        'beforeSchemaSha256': '2a0196ec3bebccccd3f895bd2add34b3a1d3dd0617a6d51c82c8efcc8f6b286e',
        'schemaSha256': '028456e0ccf57f82ac8bcecd85b38b96d6cfb61904a7248641e630817ed38eaf',
        'objects': ['event_registration_settings'],
        'writers': ['event_registration_settings'],
        'statementCount': 2,
    },
}


def verify_opening_rsvp_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', OPENING_RSVP_BASE + '^{tree}') == OPENING_RSVP_BASE_TREE
            and git('rev-parse', OPENING_RSVP_SNAPSHOT + '^{tree}') == OPENING_RSVP_TREE
            and git('rev-list', '--parents', '-n', '1', OPENING_RSVP_SNAPSHOT).split() ==
                [OPENING_RSVP_SNAPSHOT, OPENING_RSVP_BASE],
            'Opening RSVP snapshot differs from exact review.')
    for base, head, paths in ((OPENING_RSVP_BASE, trusted, OPENING_RSVP_CONTROLS),
                              (OPENING_RSVP_BASE, OPENING_RSVP_SNAPSHOT, OPENING_RSVP_APP),
                              (OPENING_RSVP_SNAPSHOT, source, OPENING_RSVP_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Opening RSVP scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(OPENING_RSVP_CONTROLS))
            and sorted(changed) == sorted(OPENING_RSVP_PATHS)
            and migration_plan(changed) == migration_plan(OPENING_RSVP_MIGRATIONS),
            'Opening RSVP requires the exact reviewed application, controls and migration.')


RSVP_ROSTER_BASE = 'd139c43ada0c18672fae71c0a4d21dbc90172a85'
RSVP_ROSTER_BASE_TREE = 'd6aec047f06805a1cad6d5e9c926b038ba2f46ec'
RSVP_ROSTER_SNAPSHOT = 'd6b5585e13b57fada891ed9e046187aac97ea1d3'
RSVP_ROSTER_TREE = 'b56b207a46197ce9d8cc68dbd65ce1322f2a597c'
RSVP_ROSTER_CONTROLS = ROOM_RETURN_CONTROLS | frozenset({'ops/vps/test_yorkeway_release.py'})
RSVP_ROSTER_BRANCH = 'fix/guest-roster-exclude-expired-failed'
RSVP_ROSTER_APP = frozenset({'lib/organizer-records.ts', 'tests/organizer-business.test.ts'})
RSVP_ROSTER_PATHS = RSVP_ROSTER_APP | RSVP_ROSTER_CONTROLS


def verify_rsvp_roster_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', RSVP_ROSTER_BASE + '^{tree}') == RSVP_ROSTER_BASE_TREE
            and git('rev-parse', RSVP_ROSTER_SNAPSHOT + '^{tree}') == RSVP_ROSTER_TREE
            and git('rev-list', '--parents', '-n', '1', RSVP_ROSTER_SNAPSHOT).split() ==
                [RSVP_ROSTER_SNAPSHOT, RSVP_ROSTER_BASE],
            'RSVP roster snapshot differs from exact review.')
    for base, head, paths in ((RSVP_ROSTER_BASE, trusted, RSVP_ROSTER_CONTROLS),
                              (RSVP_ROSTER_BASE, RSVP_ROSTER_SNAPSHOT, RSVP_ROSTER_APP),
                              (RSVP_ROSTER_SNAPSHOT, source, RSVP_ROSTER_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'RSVP roster scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(RSVP_ROSTER_CONTROLS))
            and sorted(changed) == sorted(RSVP_ROSTER_PATHS) and not migration_plan(changed),
            'RSVP roster requires exactly the reviewed application and controls, without migrations.')


PROVIDER_DASHBOARD_BASE = 'd2fb9afad07b796a62673262915a224c5aa654e3'
PROVIDER_DASHBOARD_BASE_TREE = '376f0029a29c8b74306702fb68ded8a39e5d7e5f'
PROVIDER_DASHBOARD_SNAPSHOT = '8fd00a633f69e014925942373a9369815a207456'
PROVIDER_DASHBOARD_TREE = '4c35a4fd5e325232a23c7d912b565f8c521b104f'
PROVIDER_DASHBOARD_CONTROLS = RSVP_ROSTER_CONTROLS
PROVIDER_DASHBOARD_BRANCH = 'feat/dashboard-payment-provider'
PROVIDER_DASHBOARD_APP = frozenset({
    'app/admin/operations/event-operations-hub.tsx',
    'app/admin/orders/order-operations.tsx',
    'app/admin/orders/provider-case-form.tsx',
    'app/api/admin/operations/route.ts',
    'app/api/organizer/analytics/route.ts',
    'app/checkout/[slug]/checkout-form.tsx',
    'app/checkout/[slug]/page.tsx',
    'app/event/[slug]/event-ticket-options.tsx',
    'app/operations-layout.css',
    'app/organizer/analytics/organizer-analytics.tsx',
    'app/organizer/workspace/suite-records.tsx',
    'app/workspace-chrome.tsx',
    'lib/customer-screen.ts',
    'lib/operations-exceptions.ts',
    'lib/payment-provider-label.ts',
    'lib/site-host.ts',
    'mobile/src/screen-catalogue.ts',
    'tests/e2e/operations.spec.ts',
    'tests/e2e/published-catalogue.spec.ts',
    'tests/host-brand-identity.test.ts',
    'tests/mobile-ui.test.mjs',
    'tests/operations-audit.test.ts',
    'tests/organizer-analytics.test.ts',
    'tests/public-catalogue.test.ts',
})
PROVIDER_DASHBOARD_PATHS = PROVIDER_DASHBOARD_APP | PROVIDER_DASHBOARD_CONTROLS

SHUKO_CHAT_BASE = 'c168f141b5d025eb6aa2160309953484095da91e'
SHUKO_CHAT_BASE_TREE = '302fc9a1f04c913623b17aa23951035e8e17945a'
SHUKO_CHAT_SNAPSHOT = '717a85b3dac94510c8f6eeb28e3cdf30af328c85'
SHUKO_CHAT_TREE = 'd51c16c8bbc572fee40c075bf717ac0abcc4dc64'
SHUKO_CHAT_CONTROLS = RSVP_ROSTER_CONTROLS
SHUKO_CHAT_BRANCH = 'fix/shuko-chat-host-20261226'
SHUKO_CHAT_APP = frozenset({
    'app/room/[slug]/room-client.tsx',
    'tests/e2e/room-host-messages.spec.ts',
    'tests/room-host-first-post.test.ts',
    'worker/the-room.ts',
})
SHUKO_CHAT_PATHS = SHUKO_CHAT_APP | SHUKO_CHAT_CONTROLS

ROOM_OPTIN_BASE = '833b43e712ce31eef49d9abcad7e4160a978dbba'
ROOM_OPTIN_BASE_TREE = '7c6e3cc052adb37dd8d9ba95653a6d3f030ee74e'
ROOM_OPTIN_SNAPSHOT = '9012fe4bfdc4eb215ceb35890a84930fac41ca9e'
ROOM_OPTIN_TREE = '1d3c44cdc50bbf6fdb6c2933a42a708cb71b2e50'
ROOM_OPTIN_CONTROLS = RSVP_ROSTER_CONTROLS
ROOM_OPTIN_BRANCH = 'feat/my-nights-room-optin-20261227'
ROOM_OPTIN_APP = frozenset({
    'app/api/customer/my-nights/route.ts',
    'app/api/customer/notifications/subscription/route.ts',
    'app/my-nights/[slug]/night-hub.tsx',
    'app/my-nights/my-nights-client.tsx',
    'app/my-nights/room-notification-opt-in.css',
    'app/my-nights/room-notification-opt-in.tsx',
    'package.json',
    'tests/member-experience.test.ts',
    'tests/room-notification-opt-in-ui.test.mjs',
    'tests/room-notification-opt-in.test.ts',
})
ROOM_OPTIN_PATHS = ROOM_OPTIN_APP | ROOM_OPTIN_CONTROLS

REGISTRATION_REPEAT_BASE = '5e54e1dbb5911d16b9170de0d7c0a0326faaf41f'
REGISTRATION_REPEAT_BASE_TREE = '34d1cf20cb1f9e44dcc09cbb8840e85918a227c2'
REGISTRATION_REPEAT_SNAPSHOT = 'd601fb19299ee605fd2298ecb4c62e0165f19fa7'
REGISTRATION_REPEAT_TREE = 'db3d04fd61fd93d79ffe2ceb913a5aff5510a479'
REGISTRATION_REPEAT_CONTROLS = RSVP_ROSTER_CONTROLS
REGISTRATION_REPEAT_BRANCH = 'fix/registration-repeat-pointer-20261227'
REGISTRATION_REPEAT_APP = frozenset({
    'tests/e2e/room-demo.spec.ts',
    'app/registration-form.tsx',
    'tests/e2e/guest-clarity.spec.ts',
})
REGISTRATION_REPEAT_PATHS = REGISTRATION_REPEAT_APP | REGISTRATION_REPEAT_CONTROLS

ROOM_GESTURES_BASE = 'e68b64a0669c80e53bf9270e815fba0ca97c2c9e'
ROOM_GESTURES_BASE_TREE = 'fdf3f8839e1ce89a2d49ca0216994820676d8526'
ROOM_GESTURES_SNAPSHOT = 'fc08c34ef0c8f151a5cde505e9b7f9c74163787a'
ROOM_GESTURES_TREE = 'dec1a6df03d839bda097a65b8819b26717bf5338'
ROOM_GESTURES_CONTROLS = RSVP_ROSTER_CONTROLS
ROOM_GESTURES_BRANCH = 'feat/room-gestures-20261227'
ROOM_GESTURES_APP = frozenset({
    'tests/e2e/input-modality.spec.ts',
    'app/room-overlay.tsx',
    'app/use-top-panel-position.ts',
    'app/room-admission.css',
    'app/room/[slug]/message-tools.tsx',
    'app/room/[slug]/room-client.tsx',
    'styles/customer.css',
    'tests/e2e/room-features.spec.ts',
    'tests/e2e/room-identity.spec.ts',
    'tests/e2e/room-shortcut.spec.ts',
})
ROOM_GESTURES_PATHS = ROOM_GESTURES_APP | ROOM_GESTURES_CONTROLS

VERIFIED_ROOM_HOST_BASE = 'b8b0e403241f623eb6e917835fc559df31babe68'
VERIFIED_ROOM_HOST_BASE_TREE = '97bc2acf40afa862a4d4905debfa69754993bab4'
VERIFIED_ROOM_HOST_SNAPSHOT = '2840a9bc15a8955b7c10e3024ae713ccbe15c370'
VERIFIED_ROOM_HOST_TREE = 'b835b38656795e22b02eb7b192df503d45cc0f5e'
VERIFIED_ROOM_HOST_CONTROLS = RSVP_ROSTER_CONTROLS
VERIFIED_ROOM_HOST_BRANCH = 'fix/verified-room-host-20261227'
VERIFIED_ROOM_HOST_APP = frozenset({
    'tests/room-host-first-post.test.ts',
    'worker/the-room.ts',
})
VERIFIED_ROOM_HOST_PATHS = VERIFIED_ROOM_HOST_APP | VERIFIED_ROOM_HOST_CONTROLS

MOMO_FALLBACK_BASE = 'b9d1bec34189e00e0eee4b1c15c4a91a8cafddd4'
MOMO_FALLBACK_BASE_TREE = '0e06228ca012063bcf77468ff16b316577eef890'
MOMO_FALLBACK_SNAPSHOT = 'dc211683278b31e4bbcbae4a4e65fdf7c7af4dce'
MOMO_FALLBACK_TREE = 'e77ea150401ba9893c17a45a0cb87d77f22f2108'
MOMO_FALLBACK_CONTROLS = RSVP_ROSTER_CONTROLS

MOMO_FALLBACK_BRANCH = 'fix/new-momo-paystack'
MOMO_FALLBACK_APP = frozenset({
    'app/api/payments/initialize/route.ts',
    'app/checkout/[slug]/checkout-form.tsx',
    'app/checkout/[slug]/page.tsx',
    'lib/paystack-environment.ts',
    'tests/payment-selection.test.ts',
})
MOMO_FALLBACK_PATHS = MOMO_FALLBACK_APP | MOMO_FALLBACK_CONTROLS

OYARA_LIVE = 'b9d1bec34189e00e0eee4b1c15c4a91a8cafddd4'
OYARA_LIVE_TREE = '0e06228ca012063bcf77468ff16b316577eef890'
OYARA_MAIN = '98def08cd3db3dafc96a22cc4d6ecb92bd6a5eab'
OYARA_MAIN_TREE = 'bec5c81b320885644a0ad79c832038276aa94bfc'
OYARA_SNAPSHOT = 'bb05efd4f11f751aa93fc0a1befcb801333e2410'
OYARA_TREE = '61b0a6f98b82d605c977c4b136836c95cb37feb0'
OYARA_CONTROLS = RSVP_ROSTER_CONTROLS

OYARA_BRANCH = 'fix/oyara-paid-audited-candidate'
OYARA_APP = frozenset({
    'app/api/admin/registrations/route.ts',
    'app/registration-manager.tsx',
    'mobile/package-lock.json',
    'mobile/package.json',
    'package-lock.json',
    'package.json',
    'runtime/vps/package.json',
    'scripts/prepare-operations-browser-fixture.mjs',
    'tests/e2e/operations.spec.ts',
    'tests/registrations.test.ts',
    'tests/tooling-glob.test.mjs',
    'tests/yorkeway-early-access.test.ts',
    'vendor/minimatch-compat/package.json',
    'vendor/tooling-glob/package.json',
})
OYARA_PATHS = OYARA_APP | OYARA_CONTROLS

ROOM_READ_BASE = 'df200c618826eba89cd4d380af48f37e01efae60'
ROOM_READ_BASE_TREE = '40e1734c8834a9454ea9dbbe20c0e634726bb2ee'
ROOM_READ_SNAPSHOT = '8b17de2f63093e710121b700354b08363c582843'
ROOM_READ_TREE = '114cd9b532950845c5ea89e828f9abe867c45dec'
ROOM_READ_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_READ_BRANCH = 'fix/room-read-after-render'
ROOM_READ_APP = frozenset({
    'app/room/[slug]/room-client.tsx',
    'tests/e2e/room-shortcut.spec.ts',
    'tests/room-lifecycle.test.mjs',
})
ROOM_READ_PATHS = ROOM_READ_APP | ROOM_READ_CONTROLS

ROOM_MENTIONS_BASE = 'd7e9364d7fb43237d7f17101e5f0404ac10d808a'
ROOM_MENTIONS_BASE_TREE = 'b47f895cb9facb792261ff2ca6cf52ca6ecac609'
ROOM_MENTIONS_SNAPSHOT = 'b53f211e01a0f52db6bec65ed903fecd8e7c7079'
ROOM_MENTIONS_TREE = '3455c54ca6f31168b1eeb1cac74446360ddd388f'
ROOM_MENTIONS_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_MENTIONS_BRANCH = 'feat/room-host-mentions'
ROOM_MENTIONS_APP = frozenset({
    'app/room-admission.css',
    'app/room/[slug]/room-client.tsx',
    'lib/notifications.ts',
    'lib/room-mention-targets.ts',
    'lib/room-mentions.ts',
    'tests/e2e/room-features.spec.ts',
    'tests/handover-room-return.test.mjs',
    'tests/room-host-first-post.test.ts',
    'worker/room-return.ts',
    'worker/the-room.ts',
})
ROOM_MENTIONS_PATHS = ROOM_MENTIONS_APP | ROOM_MENTIONS_CONTROLS

ROOM_KEYBOARD_BASE = 'a45da5422168c7cdd6fb4022539729303d12a05b'
ROOM_KEYBOARD_BASE_TREE = 'a180d5a76de411bc02936b60321ee63c8df4e795'
ROOM_KEYBOARD_SNAPSHOT = '14fe2ae4262936864d90ba71ab2a75d109809905'
ROOM_KEYBOARD_TREE = '31982ff38e1db0470d00ae3a9bf0e6e0387cf0d5'
ROOM_KEYBOARD_CONTROLS = RSVP_ROSTER_CONTROLS
ROOM_KEYBOARD_BRANCH = 'fix/room-keyboard-20261227'
ROOM_KEYBOARD_APP = frozenset({
    'app/room-admission.css',
    'app/room/[slug]/message-tools.tsx',
    'app/room/[slug]/room-client.tsx',
    'lib/room-viewport.ts',
    'tests/e2e/room-features.spec.ts',
})
ROOM_KEYBOARD_PATHS = ROOM_KEYBOARD_APP | ROOM_KEYBOARD_CONTROLS

OWNER_HOST_LINK_PATH = 'drizzle/0079_room_host_links.sql'
OWNER_HOST_LINK_MIGRATIONS = {OWNER_HOST_LINK_PATH: {
    'blob': '8f84ffb30877b5f2f3ce82993d6bf5d86d00c62c',
    'sha256': '81a9589bb69663d8ab6a654cfa70caef51b5ec63dcc4da14736bdd8715c26282',
    'schemaSha256': '2b16aa6e970ea698a85eb296e7eeca54a9d17acfa191bcc7acab8d99d1da26c0',
    'tables': ['room_host_links'],
}}
OWNER_HOST_LINK_BASE = '7228f93402a661db464d8670fda7889381243c4b'
OWNER_HOST_LINK_BASE_TREE = '8cbe17d4a1f03726e94acc4fe589d48c6c8a1fcd'
OWNER_HOST_LINK_SNAPSHOT = '16ad7cdf9937f4b20a3ce894919923141adf072e'
OWNER_HOST_LINK_TREE = '9b9c995eb169389fd84e416128aedab21dc5db50'
OWNER_HOST_LINK_CONTROLS = RSVP_ROSTER_CONTROLS
OWNER_HOST_LINK_BRANCH = 'feat/owner-host-link-20261227'
OWNER_HOST_LINK_APP = frozenset({
    'app/admin/hosts/host-applications.tsx',
    'app/admin/hosts/room-host-links.tsx',
    'app/api/admin/room-host-links/route.ts',
    'drizzle/0079_room_host_links.sql',
    'lib/host-applications.ts',
    'lib/room-host-links.ts',
    'scripts/prepare-operations-browser-fixture.mjs',
    'tests/e2e/operations.spec.ts',
    'tests/room-host-first-post.test.ts',
    'worker/the-room.ts',
})
OWNER_HOST_LINK_PATHS = OWNER_HOST_LINK_APP | OWNER_HOST_LINK_CONTROLS


def verify_owner_host_link_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', OWNER_HOST_LINK_BASE + '^{tree}') == OWNER_HOST_LINK_BASE_TREE
            and git('rev-parse', OWNER_HOST_LINK_SNAPSHOT + '^{tree}') == OWNER_HOST_LINK_TREE
            and git('rev-list', '--parents', '-n', '1', OWNER_HOST_LINK_SNAPSHOT).split() ==
                [OWNER_HOST_LINK_SNAPSHOT, OWNER_HOST_LINK_BASE],
            'Owner host link snapshot differs from exact review.')
    for base, head, paths in ((OWNER_HOST_LINK_BASE, trusted, OWNER_HOST_LINK_CONTROLS),
                              (OWNER_HOST_LINK_BASE, OWNER_HOST_LINK_SNAPSHOT, OWNER_HOST_LINK_APP),
                              (OWNER_HOST_LINK_SNAPSHOT, source, OWNER_HOST_LINK_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Owner host link scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(OWNER_HOST_LINK_CONTROLS))
            and sorted(changed) == sorted(OWNER_HOST_LINK_PATHS)
            and migration_plan(changed) == migration_plan(OWNER_HOST_LINK_MIGRATIONS),
            'Owner host link requires exactly the reviewed application and controls, without migrations.')


def verify_momo_fallback_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', MOMO_FALLBACK_BASE + '^{tree}') == MOMO_FALLBACK_BASE_TREE
            and git('rev-parse', MOMO_FALLBACK_SNAPSHOT + '^{tree}') == MOMO_FALLBACK_TREE
            and git('merge-base', MOMO_FALLBACK_BASE, MOMO_FALLBACK_SNAPSHOT) == MOMO_FALLBACK_BASE,
            'MoMo fallback snapshot differs from exact review.')
    for base, head, paths in ((MOMO_FALLBACK_BASE, trusted, MOMO_FALLBACK_CONTROLS),
                              (MOMO_FALLBACK_BASE, MOMO_FALLBACK_SNAPSHOT, MOMO_FALLBACK_APP),
                              (MOMO_FALLBACK_SNAPSHOT, source, MOMO_FALLBACK_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'MoMo fallback scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(MOMO_FALLBACK_CONTROLS))
            and sorted(changed) == sorted(MOMO_FALLBACK_PATHS) and not migration_plan(changed),
            'MoMo fallback requires exactly the reviewed application and controls, without migrations.')


def verify_oyara_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    for revision, tree in ((OYARA_LIVE, OYARA_LIVE_TREE), (OYARA_MAIN, OYARA_MAIN_TREE),
                           (OYARA_SNAPSHOT, OYARA_TREE)):
        require(git('rev-parse', revision + '^{tree}') == tree,
                'Oyara pinned source tree differs.')
    for base, head, paths in ((OYARA_LIVE, OYARA_MAIN, OYARA_CONTROLS),
                              (OYARA_MAIN, trusted, OYARA_CONTROLS),
                              (OYARA_MAIN, OYARA_SNAPSHOT, OYARA_APP),
                              (OYARA_SNAPSHOT, source, OYARA_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Oyara source scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(OYARA_CONTROLS))
            and sorted(changed) == sorted(OYARA_PATHS) and not migration_plan(changed),
            'Oyara requires the independently reviewed source and controls, without migrations.')


def verify_room_read_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', ROOM_READ_BASE + '^{tree}') == ROOM_READ_BASE_TREE
            and git('rev-parse', ROOM_READ_SNAPSHOT + '^{tree}') == ROOM_READ_TREE
            and git('merge-base', ROOM_READ_BASE, ROOM_READ_SNAPSHOT) == ROOM_READ_BASE,
            'Room read snapshot differs from exact review.')
    for base, head, paths in ((ROOM_READ_BASE, trusted, ROOM_READ_CONTROLS),
                              (ROOM_READ_BASE, ROOM_READ_SNAPSHOT, ROOM_READ_APP),
                              (ROOM_READ_SNAPSHOT, source, ROOM_READ_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Room read scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(ROOM_READ_CONTROLS))
            and sorted(changed) == sorted(ROOM_READ_PATHS) and not migration_plan(changed),
            'Room read requires exactly the reviewed application and controls, without migrations.')


def verify_room_mentions_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', ROOM_MENTIONS_BASE + '^{tree}') == ROOM_MENTIONS_BASE_TREE
            and git('rev-parse', ROOM_MENTIONS_SNAPSHOT + '^{tree}') == ROOM_MENTIONS_TREE
            and git('merge-base', ROOM_MENTIONS_BASE, ROOM_MENTIONS_SNAPSHOT) == ROOM_MENTIONS_BASE,
            'Room mentions snapshot differs from exact review.')
    for base, head, paths in ((ROOM_MENTIONS_BASE, trusted, ROOM_MENTIONS_CONTROLS),
                              (ROOM_MENTIONS_BASE, ROOM_MENTIONS_SNAPSHOT, ROOM_MENTIONS_APP),
                              (ROOM_MENTIONS_SNAPSHOT, source, ROOM_MENTIONS_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Room mentions scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(ROOM_MENTIONS_CONTROLS))
            and sorted(changed) == sorted(ROOM_MENTIONS_PATHS) and not migration_plan(changed),
            'Room mentions requires exactly the reviewed application and controls, without migrations.')


def verify_room_keyboard_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', ROOM_KEYBOARD_BASE + '^{tree}') == ROOM_KEYBOARD_BASE_TREE
            and git('rev-parse', ROOM_KEYBOARD_SNAPSHOT + '^{tree}') == ROOM_KEYBOARD_TREE
            and git('rev-list', '--parents', '-n', '1', ROOM_KEYBOARD_SNAPSHOT).split() ==
                [ROOM_KEYBOARD_SNAPSHOT, ROOM_KEYBOARD_BASE],
            'Room keyboard snapshot differs from exact review.')
    for base, head, paths in ((ROOM_KEYBOARD_BASE, trusted, ROOM_KEYBOARD_CONTROLS),
                              (ROOM_KEYBOARD_BASE, ROOM_KEYBOARD_SNAPSHOT, ROOM_KEYBOARD_APP),
                              (ROOM_KEYBOARD_SNAPSHOT, source, ROOM_KEYBOARD_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Room keyboard scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(ROOM_KEYBOARD_CONTROLS))
            and sorted(changed) == sorted(ROOM_KEYBOARD_PATHS) and not migration_plan(changed),
            'Room keyboard requires exactly the reviewed application and controls, without migrations.')


def verify_verified_room_host_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', VERIFIED_ROOM_HOST_BASE + '^{tree}') == VERIFIED_ROOM_HOST_BASE_TREE
            and git('rev-parse', VERIFIED_ROOM_HOST_SNAPSHOT + '^{tree}') == VERIFIED_ROOM_HOST_TREE
            and git('rev-list', '--parents', '-n', '1', VERIFIED_ROOM_HOST_SNAPSHOT).split() ==
                [VERIFIED_ROOM_HOST_SNAPSHOT, VERIFIED_ROOM_HOST_BASE],
            'Verified Room Host snapshot differs from exact review.')
    for base, head, paths in ((VERIFIED_ROOM_HOST_BASE, trusted, VERIFIED_ROOM_HOST_CONTROLS),
                              (VERIFIED_ROOM_HOST_BASE, VERIFIED_ROOM_HOST_SNAPSHOT, VERIFIED_ROOM_HOST_APP),
                              (VERIFIED_ROOM_HOST_SNAPSHOT, source, VERIFIED_ROOM_HOST_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Verified Room Host scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(VERIFIED_ROOM_HOST_CONTROLS))
            and sorted(changed) == sorted(VERIFIED_ROOM_HOST_PATHS) and not migration_plan(changed),
            'Verified Room Host requires exactly the reviewed application and controls, without migrations.')


def verify_room_gestures_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', ROOM_GESTURES_BASE + '^{tree}') == ROOM_GESTURES_BASE_TREE
            and git('rev-parse', ROOM_GESTURES_SNAPSHOT + '^{tree}') == ROOM_GESTURES_TREE
            and git('rev-list', '--parents', '-n', '1', ROOM_GESTURES_SNAPSHOT).split() ==
                [ROOM_GESTURES_SNAPSHOT, ROOM_GESTURES_BASE],
            'Room gestures snapshot differs from exact review.')
    for base, head, paths in ((ROOM_GESTURES_BASE, trusted, ROOM_GESTURES_CONTROLS),
                              (ROOM_GESTURES_BASE, ROOM_GESTURES_SNAPSHOT, ROOM_GESTURES_APP),
                              (ROOM_GESTURES_SNAPSHOT, source, ROOM_GESTURES_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Room gestures scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(ROOM_GESTURES_CONTROLS))
            and sorted(changed) == sorted(ROOM_GESTURES_PATHS) and not migration_plan(changed),
            'Room gestures requires exactly the reviewed application and controls, without migrations.')


def verify_registration_repeat_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', REGISTRATION_REPEAT_BASE + '^{tree}') == REGISTRATION_REPEAT_BASE_TREE
            and git('rev-parse', REGISTRATION_REPEAT_SNAPSHOT + '^{tree}') == REGISTRATION_REPEAT_TREE
            and git('rev-list', '--parents', '-n', '1', REGISTRATION_REPEAT_SNAPSHOT).split() ==
                [REGISTRATION_REPEAT_SNAPSHOT, REGISTRATION_REPEAT_BASE],
            'Registration repeat snapshot differs from exact review.')
    for base, head, paths in ((REGISTRATION_REPEAT_BASE, trusted, REGISTRATION_REPEAT_CONTROLS),
                              (REGISTRATION_REPEAT_BASE, REGISTRATION_REPEAT_SNAPSHOT, REGISTRATION_REPEAT_APP),
                              (REGISTRATION_REPEAT_SNAPSHOT, source, REGISTRATION_REPEAT_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Registration repeat scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(REGISTRATION_REPEAT_CONTROLS))
            and sorted(changed) == sorted(REGISTRATION_REPEAT_PATHS) and not migration_plan(changed),
            'Registration repeat requires exactly the reviewed application and controls, without migrations.')


def verify_room_optin_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', ROOM_OPTIN_BASE + '^{tree}') == ROOM_OPTIN_BASE_TREE
            and git('rev-parse', ROOM_OPTIN_SNAPSHOT + '^{tree}') == ROOM_OPTIN_TREE
            and git('rev-list', '--parents', '-n', '1', ROOM_OPTIN_SNAPSHOT).split() ==
                [ROOM_OPTIN_SNAPSHOT, ROOM_OPTIN_BASE],
            'Room opt-in snapshot differs from exact review.')
    for base, head, paths in ((ROOM_OPTIN_BASE, trusted, ROOM_OPTIN_CONTROLS),
                              (ROOM_OPTIN_BASE, ROOM_OPTIN_SNAPSHOT, ROOM_OPTIN_APP),
                              (ROOM_OPTIN_SNAPSHOT, source, ROOM_OPTIN_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Room opt-in scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(ROOM_OPTIN_CONTROLS))
            and sorted(changed) == sorted(ROOM_OPTIN_PATHS) and not migration_plan(changed),
            'Room opt-in requires exactly the reviewed application and controls, without migrations.')


def verify_shuko_chat_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', SHUKO_CHAT_BASE + '^{tree}') == SHUKO_CHAT_BASE_TREE
            and git('rev-parse', SHUKO_CHAT_SNAPSHOT + '^{tree}') == SHUKO_CHAT_TREE
            and git('rev-list', '--parents', '-n', '1', SHUKO_CHAT_SNAPSHOT).split() ==
                [SHUKO_CHAT_SNAPSHOT, SHUKO_CHAT_BASE],
            'Shuko chat snapshot differs from exact review.')
    for base, head, paths in ((SHUKO_CHAT_BASE, trusted, SHUKO_CHAT_CONTROLS),
                              (SHUKO_CHAT_BASE, SHUKO_CHAT_SNAPSHOT, SHUKO_CHAT_APP),
                              (SHUKO_CHAT_SNAPSHOT, source, SHUKO_CHAT_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Shuko chat scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(SHUKO_CHAT_CONTROLS))
            and sorted(changed) == sorted(SHUKO_CHAT_PATHS) and not migration_plan(changed),
            'Shuko chat requires exactly the reviewed application and controls, without migrations.')


def verify_provider_dashboard_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', PROVIDER_DASHBOARD_BASE + '^{tree}') == PROVIDER_DASHBOARD_BASE_TREE
            and git('rev-parse', PROVIDER_DASHBOARD_SNAPSHOT + '^{tree}') == PROVIDER_DASHBOARD_TREE
            and git('rev-list', '--parents', '-n', '1', PROVIDER_DASHBOARD_SNAPSHOT).split() ==
                [PROVIDER_DASHBOARD_SNAPSHOT, PROVIDER_DASHBOARD_BASE],
            'Provider dashboard snapshot differs from exact review.')
    for base, head, paths in ((PROVIDER_DASHBOARD_BASE, trusted, PROVIDER_DASHBOARD_CONTROLS),
                              (PROVIDER_DASHBOARD_BASE, PROVIDER_DASHBOARD_SNAPSHOT, PROVIDER_DASHBOARD_APP),
                              (PROVIDER_DASHBOARD_SNAPSHOT, source, PROVIDER_DASHBOARD_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Provider dashboard scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(PROVIDER_DASHBOARD_CONTROLS))
            and sorted(changed) == sorted(PROVIDER_DASHBOARD_PATHS) and not migration_plan(changed),
            'Provider dashboard requires exactly the reviewed application and controls, without migrations.')


def verify_room_drop_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', ROOM_DROP_BASE + '^{tree}') == ROOM_DROP_BASE_TREE
            and git('rev-parse', ROOM_DROP_PREVIEW + '^{tree}') == ROOM_DROP_PREVIEW_TREE
            and git('rev-parse', ROOM_DROP_SNAPSHOT + '^{tree}') == ROOM_DROP_TREE
            and git('rev-parse', ROOM_VITE_BASE + '^{tree}') == ROOM_VITE_BASE_TREE
            and git('rev-parse', ROOM_VITE_SNAPSHOT + '^{tree}') == ROOM_VITE_TREE
            and git('rev-parse', ROOM_RETURN_BASE + '^{tree}') == ROOM_RETURN_BASE_TREE
            and git('rev-parse', ROOM_RETURN_SNAPSHOT + '^{tree}') == ROOM_RETURN_TREE
            and git('rev-list', '--parents', '-n', '1', ROOM_RETURN_SNAPSHOT).split() ==
                [ROOM_RETURN_SNAPSHOT, ROOM_RETURN_BASE]
            and git('rev-list', '--parents', '-n', '1', ROOM_VITE_SNAPSHOT).split() ==
                [ROOM_VITE_SNAPSHOT, ROOM_VITE_PACKAGES]
            and git('rev-list', '--parents', '-n', '1', ROOM_VITE_PACKAGES).split() ==
                [ROOM_VITE_PACKAGES, ROOM_VITE_BASE]
            and git('diff', '--no-renames', '--name-only', ROOM_VITE_PACKAGES, ROOM_VITE_SNAPSHOT) ==
                'app/home-room.css'
            and git('rev-list', '--parents', '-n', '1', ROOM_DROP_SNAPSHOT).split() ==
                [ROOM_DROP_SNAPSHOT, ROOM_DROP_INITIAL]
            and git('diff', '--no-renames', '--name-only', ROOM_DROP_INITIAL, ROOM_DROP_SNAPSHOT) ==
                'app/registration-form.tsx'
            and git('rev-list', '--parents', '-n', '1', ROOM_DROP_INITIAL).split() ==
                [ROOM_DROP_INITIAL, ROOM_DROP_PREVIEW]
            and git('rev-list', '--parents', '-n', '1', ROOM_DROP_PREVIEW).split() ==
                [ROOM_DROP_PREVIEW, ROOM_DROP_BASE],
            'Room preview or Shuko snapshot differs from review.')
    for base, head, paths in ((ROOM_DROP_BASE, trusted, ROOM_DROP_CONTROLS),
                              (ROOM_DROP_BASE, ROOM_DROP_SNAPSHOT, ROOM_DROP_APP),
                              (ROOM_DROP_SNAPSHOT, ROOM_VITE_BASE, ROOM_DROP_CONTROLS),
                              (ROOM_VITE_BASE, ROOM_VITE_SNAPSHOT, ROOM_VITE_FILES),
                              (ROOM_VITE_SNAPSHOT, ROOM_RETURN_BASE, ROOM_VITE_CONTROLS),
                              (ROOM_RETURN_BASE, ROOM_RETURN_SNAPSHOT, ROOM_RETURN_FILES),
                              (ROOM_RETURN_SNAPSHOT, source, ROOM_RETURN_CONTROLS)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == paths,
                'Room and Shuko review scope or ancestry differs.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(ROOM_DROP_CONTROLS))
            and sorted(changed) == sorted(ROOM_DROP_PATHS) and not migration_plan(changed),
            'Room and Shuko must use exactly the reviewed controls and application.')


def verify_december_paths(paths):
    require(len(paths) == 95 and len(set(paths)) == len(paths)
            and not migration_plan(paths)
            and hashlib.sha256(('\n'.join(sorted(paths)) + '\n').encode()).hexdigest() == DECEMBER_PATHS_SHA256,
            'December release file list differs or introduces a migration.')


def verify_december_source(source, changed):
    verify_trusted_operator(source)
    trusted = os.environ['BECORE_TRUSTED_BASE']
    require(git('rev-parse', DECEMBER_SNAPSHOT + '^{tree}') == DECEMBER_TREE
            and git('rev-list', '--parents', '-n', '1', DECEMBER_SNAPSHOT).split() ==
            [DECEMBER_SNAPSHOT, DECEMBER_MOBILE]
            and git('rev-list', '--parents', '-n', '1', DECEMBER_MOBILE).split() ==
            [DECEMBER_MOBILE, DECEMBER_INTEGRATION]
            and git('rev-list', '--parents', '-n', '1', DECEMBER_INTEGRATION).split() ==
            [DECEMBER_INTEGRATION, DECEMBER_MAIN, DECEMBER_LIVE]
            and git('diff', '--name-only', DECEMBER_INTEGRATION, DECEMBER_MOBILE) == 'mobile/tests/app.spec.ts'
            and git('diff', '--name-only', DECEMBER_MOBILE, DECEMBER_SNAPSHOT) == 'app/hosts/[slug]/page.tsx',
            'December application snapshot or live ancestry differs.')
    for base, head in ((DECEMBER_MAIN, trusted), (DECEMBER_SNAPSHOT, source)):
        require(git('merge-base', base, head) == base
                and set(git('diff', '--no-renames', '--name-only', base, head).splitlines()) == DECEMBER_CONTROLS,
                'December application and release controls must stay separate.')
    require(not git('diff', '--no-renames', '--name-only', trusted, source, '--', *sorted(DECEMBER_CONTROLS)),
            'December controls differ from the trusted operator.')
    verify_december_paths(changed)


def verify_december_browser(expected, lane, *, parallel):
    if expected == OWNER_HOST_LINK_BASE or lane.get('head_branch') == OWNER_HOST_LINK_BRANCH:
        require(expected == OWNER_HOST_LINK_BASE and lane.get('head_branch') == OWNER_HOST_LINK_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Owner host link requires its exact manual parallel verification.')
    if lane.get('head_branch') == OYARA_BRANCH:
        require(expected == OYARA_LIVE and lane.get('event') == 'workflow_dispatch' and parallel,
                'Oyara requires its exact manual parallel verification.')
    elif expected == MOMO_FALLBACK_BASE or lane.get('head_branch') == MOMO_FALLBACK_BRANCH:
        require(expected == MOMO_FALLBACK_BASE and lane.get('head_branch') == MOMO_FALLBACK_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'MoMo fallback requires its exact manual parallel verification.')
    if expected == ROOM_READ_BASE or lane.get('head_branch') == ROOM_READ_BRANCH:
        require(expected == ROOM_READ_BASE and lane.get('head_branch') == ROOM_READ_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Room read requires its exact manual parallel verification.')
    if expected == ROOM_MENTIONS_BASE or lane.get('head_branch') == ROOM_MENTIONS_BRANCH:
        require(expected == ROOM_MENTIONS_BASE and lane.get('head_branch') == ROOM_MENTIONS_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Room mentions requires its exact manual parallel verification.')
    if expected == ROOM_KEYBOARD_BASE or lane.get('head_branch') == ROOM_KEYBOARD_BRANCH:
        require(expected == ROOM_KEYBOARD_BASE and lane.get('head_branch') == ROOM_KEYBOARD_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Room keyboard requires its exact manual parallel verification.')
    if expected == VERIFIED_ROOM_HOST_BASE or lane.get('head_branch') == VERIFIED_ROOM_HOST_BRANCH:
        require(expected == VERIFIED_ROOM_HOST_BASE and lane.get('head_branch') == VERIFIED_ROOM_HOST_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Verified Room Host requires its exact manual parallel verification.')
    if expected == ROOM_GESTURES_BASE or lane.get('head_branch') == ROOM_GESTURES_BRANCH:
        require(expected == ROOM_GESTURES_BASE and lane.get('head_branch') == ROOM_GESTURES_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Room gestures requires its exact manual parallel verification.')
    if expected == REGISTRATION_REPEAT_BASE or lane.get('head_branch') == REGISTRATION_REPEAT_BRANCH:
        require(expected == REGISTRATION_REPEAT_BASE and lane.get('head_branch') == REGISTRATION_REPEAT_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Registration repeat requires its exact manual parallel verification.')
    if expected == ROOM_OPTIN_BASE or lane.get('head_branch') == ROOM_OPTIN_BRANCH:
        require(expected == ROOM_OPTIN_BASE and lane.get('head_branch') == ROOM_OPTIN_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Room opt-in requires its exact manual parallel verification.')
    if expected == SHUKO_CHAT_BASE or lane.get('head_branch') == SHUKO_CHAT_BRANCH:
        require(expected == SHUKO_CHAT_BASE and lane.get('head_branch') == SHUKO_CHAT_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Shuko chat requires its exact manual parallel verification.')
    if expected == PROVIDER_DASHBOARD_BASE or lane.get('head_branch') == PROVIDER_DASHBOARD_BRANCH:
        require(expected == PROVIDER_DASHBOARD_BASE and lane.get('head_branch') == PROVIDER_DASHBOARD_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Provider dashboard requires its exact manual parallel verification.')
    if expected == RSVP_ROSTER_BASE or lane.get('head_branch') == RSVP_ROSTER_BRANCH:
        require(expected == RSVP_ROSTER_BASE and lane.get('head_branch') == RSVP_ROSTER_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'RSVP roster requires its exact manual parallel verification.')
    if expected == OPENING_RSVP_BASE or lane.get('head_branch') == OPENING_RSVP_BRANCH:
        require(expected == OPENING_RSVP_BASE and lane.get('head_branch') == OPENING_RSVP_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Opening RSVP requires its exact manual parallel verification.')
    if expected == STAFF_HOST_BASE or lane.get('head_branch') == STAFF_HOST_BRANCH:
        require(expected == STAFF_HOST_BASE and lane.get('head_branch') == STAFF_HOST_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Staff and hosts requires its own manual parallel verification.')
    if expected == HOST_SUITE_BASE or lane.get('head_branch') == HOST_SUITE_BRANCH:
        require(expected == HOST_SUITE_BASE and lane.get('head_branch') == HOST_SUITE_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Host workspace requires its own manual parallel verification.')
    if expected == HOME_PREVIEW_BASE or lane.get('head_branch') == HOME_PREVIEW_BRANCH:
        require(expected == HOME_PREVIEW_BASE and lane.get('head_branch') == HOME_PREVIEW_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Homepage preview requires its own manual parallel verification.')
    if expected == SHUKO_EMAIL_LIVE or lane.get('head_branch') == SHUKO_EMAIL_BRANCH:
        require(expected == SHUKO_EMAIL_LIVE and lane.get('head_branch') == SHUKO_EMAIL_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Shuko confirmations require their own manual parallel verification.')
    if expected == ROOM_DROP_BASE or lane.get('head_branch') == ROOM_DROP_BRANCH:
        require(expected == ROOM_DROP_BASE and lane.get('head_branch') == ROOM_DROP_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Room and Shuko requires its own manually dispatched parallel verification.')
    if expected == CALENDAR_BASE or lane.get('head_branch') == CALENDAR_BRANCH:
        require(expected == CALENDAR_BASE and lane.get('head_branch') == CALENDAR_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'Host calendar requires its own manually dispatched parallel verification.')
    if expected == DECEMBER_LIVE or lane.get('head_branch') == DECEMBER_BRANCH:
        require(expected == DECEMBER_LIVE and lane.get('head_branch') == DECEMBER_BRANCH
                and lane.get('event') == 'workflow_dispatch' and parallel,
                'December release requires its dedicated manual three-browser run.')


def verify_december_host(expected, proof, *, enable_crypto, enable_first_host, recover_prepared):
    lane = proof.get('candidateVerification') or {}
    verify_december_browser(expected, lane, parallel=(
        lane.get('schema') == 'tickets-parallel-candidate/v2'
        and lane.get('workflow_blob') == '9437b186644e1b44820fd7ae02bd4a129b97269a'))
    if expected == OPENING_RSVP_BASE or OPENING_RSVP_MIGRATIONS.keys() & set(proof.get('changedFiles', [])):
        require(expected == OPENING_RSVP_BASE and sorted(proof['changedFiles']) == sorted(OPENING_RSVP_PATHS)
                and proof.get('migrations') == migration_plan(OPENING_RSVP_MIGRATIONS)
                and not enable_crypto and not enable_first_host and not recover_prepared
                and proof.get('dependencyAudit', {}).get('status') == 'clean'
                and proof['dependencyAudit'].get('npmExitCode') == 0,
                'Opening RSVP requires exact source, migration, clean audit and unchanged configuration.')
        return
    if expected == STAFF_HOST_BASE or STAFF_HOST_MIGRATIONS.keys() & set(proof.get('changedFiles', [])):
        require(expected == STAFF_HOST_BASE and sorted(proof['changedFiles']) == sorted(STAFF_HOST_PATHS)
                and proof.get('migrations') == migration_plan(STAFF_HOST_MIGRATIONS)
                and not enable_crypto and not enable_first_host and not recover_prepared
                and proof.get('dependencyAudit', {}).get('status') == 'clean'
                and proof['dependencyAudit'].get('npmExitCode') == 0,
                'Staff and hosts require exact source, ordered migrations, clean audit and unchanged configuration.')
        return
    if expected == OWNER_HOST_LINK_BASE or OWNER_HOST_LINK_MIGRATIONS.keys() & set(proof.get('changedFiles', [])):
        require(expected == OWNER_HOST_LINK_BASE and sorted(proof['changedFiles']) == sorted(OWNER_HOST_LINK_PATHS)
                and proof.get('migrations') == migration_plan(OWNER_HOST_LINK_MIGRATIONS)
                and not enable_crypto and not enable_first_host and not recover_prepared
                and proof.get('dependencyAudit', {}).get('status') == 'clean'
                and proof['dependencyAudit'].get('npmExitCode') == 0,
                'Owner host link requires exact source, migration, clean audit and unchanged configuration.')
        return
    if expected == OYARA_LIVE and lane.get('head_branch') == OYARA_BRANCH:
        require(sorted(proof['changedFiles']) == sorted(OYARA_PATHS)
                and not migration_plan(proof['changedFiles']), 'Oyara file inventory differs.')
    elif expected == MOMO_FALLBACK_BASE:
        require(sorted(proof['changedFiles']) == sorted(MOMO_FALLBACK_PATHS)
                and not migration_plan(proof['changedFiles']), 'MoMo fallback file inventory differs.')
    elif expected == ROOM_READ_BASE:
        require(sorted(proof['changedFiles']) == sorted(ROOM_READ_PATHS)
                and not migration_plan(proof['changedFiles']), 'Room read file inventory differs.')
    elif expected == ROOM_MENTIONS_BASE:
        require(sorted(proof['changedFiles']) == sorted(ROOM_MENTIONS_PATHS)
                and not migration_plan(proof['changedFiles']), 'Room mentions file inventory differs.')
    elif expected == ROOM_KEYBOARD_BASE:
        require(sorted(proof['changedFiles']) == sorted(ROOM_KEYBOARD_PATHS)
                and not migration_plan(proof['changedFiles']), 'Room keyboard file inventory differs.')
    elif expected == VERIFIED_ROOM_HOST_BASE:
        require(sorted(proof['changedFiles']) == sorted(VERIFIED_ROOM_HOST_PATHS)
                and not migration_plan(proof['changedFiles']), 'Verified Room Host file inventory differs.')
    elif expected == ROOM_GESTURES_BASE:
        require(sorted(proof['changedFiles']) == sorted(ROOM_GESTURES_PATHS)
                and not migration_plan(proof['changedFiles']), 'Room gestures file inventory differs.')
    elif expected == REGISTRATION_REPEAT_BASE:
        require(sorted(proof['changedFiles']) == sorted(REGISTRATION_REPEAT_PATHS)
                and not migration_plan(proof['changedFiles']), 'Registration repeat file inventory differs.')
    elif expected == ROOM_OPTIN_BASE:
        require(sorted(proof['changedFiles']) == sorted(ROOM_OPTIN_PATHS)
                and not migration_plan(proof['changedFiles']), 'Room opt-in file inventory differs.')
    elif expected == SHUKO_CHAT_BASE:
        require(sorted(proof['changedFiles']) == sorted(SHUKO_CHAT_PATHS)
                and not migration_plan(proof['changedFiles']), 'Shuko chat file inventory differs.')
    elif expected == PROVIDER_DASHBOARD_BASE:
        require(sorted(proof['changedFiles']) == sorted(PROVIDER_DASHBOARD_PATHS)
                and not migration_plan(proof['changedFiles']), 'Provider dashboard file inventory differs.')
    elif expected == RSVP_ROSTER_BASE:
        require(sorted(proof['changedFiles']) == sorted(RSVP_ROSTER_PATHS)
                and not migration_plan(proof['changedFiles']), 'RSVP roster file inventory differs.')
    elif expected == HOST_SUITE_BASE:
        require(sorted(proof['changedFiles']) == sorted(HOST_SUITE_PATHS)
                and not migration_plan(proof['changedFiles']), 'Host workspace file inventory differs.')
    elif expected == HOME_PREVIEW_BASE:
        require(sorted(proof['changedFiles']) == sorted(HOME_PREVIEW_PATHS)
                and not migration_plan(proof['changedFiles']), 'Homepage preview file inventory differs.')
    elif expected == SHUKO_EMAIL_LIVE:
        require(sorted(proof['changedFiles']) == sorted(SHUKO_EMAIL_PATHS)
                and not migration_plan(proof['changedFiles']), 'Shuko confirmation file inventory differs.')
    elif expected == ROOM_DROP_BASE:
        require(sorted(proof['changedFiles']) == sorted(ROOM_DROP_PATHS)
                and not migration_plan(proof['changedFiles']), 'Room and Shuko file inventory differs.')
    elif expected == CALENDAR_BASE:
        require(sorted(proof['changedFiles']) == sorted(CALENDAR_PATHS)
                and not migration_plan(proof['changedFiles']), 'Host calendar file inventory differs.')
    elif expected == DECEMBER_LIVE:
        verify_december_paths(proof['changedFiles'])
    else:
        return
    require(proof.get('migrations') == [] and not enable_crypto and not enable_first_host and not recover_prepared
            and proof.get('dependencyAudit', {}).get('status') == 'clean'
            and proof['dependencyAudit'].get('npmExitCode') == 0,
            'December release requires a clean audit and unchanged data, configuration and recovery state.')


def vetted_changes(expected, source, *, guest_list=False):
    require(source != VIP_PRESENTATION_SOURCE, 'VIP presentation requires dedicated manual host admission.')
    require(expected != TABLE_PAYMENT_BASE and source != TABLE_PAYMENT_SOURCE,
            'Table payments require dedicated manual host admission.')
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", expected, source], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=git_environment(), timeout=60)
    verify_changed_modes(expected, source)
    changed = git("diff", "--name-only", expected, source).splitlines()
    require(not TABLE_PAYMENT_MIGRATIONS.keys() & set(changed),
            'Table payment migrations require dedicated manual host admission.')
    require(not {"drizzle/0068_room_host_first_posts.sql",
                 "drizzle/0069_event_host_pass_invitations.sql"}.intersection(changed)
            or expected == FIRST_HOST_RELEASE_BASELINE,
            "First host receipt migration requires its exact release family.")
    require("drizzle/0070_yorkeway_early_access.sql" not in changed
            or expected == YORKEWAY_RELEASE_BASELINE,
            "Yorkeway signup migration requires its exact release family.")
    require(OWNER_PUSH_SCHEMA_PATH not in changed or expected == OWNER_PUSH_RELEASE_BASELINE,
            "Owner push migration requires its exact release family.")
    require(not INSTALLMENT_MIGRATIONS.intersection(changed) or expected == INSTALLMENT_LIVE,
            "Installment migrations require their exact release family.")
    if expected == OWNER_HOST_LINK_BASE:
        verify_owner_host_link_source(source, changed)
        return changed
    require(not OWNER_HOST_LINK_MIGRATIONS.keys() & set(changed),
            'Owner host links require the exact reviewed release.')
    if expected == OYARA_LIVE and set(changed) == OYARA_PATHS:
        verify_oyara_source(source, changed)
        return changed
    if expected == MOMO_FALLBACK_BASE:
        verify_momo_fallback_source(source, changed)
        return changed
    if expected == ROOM_READ_BASE:
        verify_room_read_source(source, changed)
        return changed
    if expected == ROOM_MENTIONS_BASE:
        verify_room_mentions_source(source, changed)
        return changed
    if expected == ROOM_KEYBOARD_BASE:
        verify_room_keyboard_source(source, changed)
        return changed
    if expected == VERIFIED_ROOM_HOST_BASE:
        verify_verified_room_host_source(source, changed)
        return changed
    if expected == ROOM_GESTURES_BASE:
        verify_room_gestures_source(source, changed)
        return changed
    if expected == REGISTRATION_REPEAT_BASE:
        verify_registration_repeat_source(source, changed)
        return changed
    if expected == ROOM_OPTIN_BASE:
        verify_room_optin_source(source, changed)
        return changed
    if expected == SHUKO_CHAT_BASE:
        verify_shuko_chat_source(source, changed)
        return changed
    if expected == PROVIDER_DASHBOARD_BASE:
        verify_provider_dashboard_source(source, changed)
        return changed
    if expected == RSVP_ROSTER_BASE:
        verify_rsvp_roster_source(source, changed)
        return changed
    if expected == OPENING_RSVP_BASE:
        verify_opening_rsvp_source(source, changed)
        return changed
    require(not OPENING_RSVP_MIGRATIONS.keys() & set(changed),
            'Opening RSVP migration requires its exact release.')
    if expected == STAFF_HOST_BASE:
        verify_staff_host_source(source, changed)
        return changed
    require(not STAFF_HOST_MIGRATIONS.keys() & set(changed),
            'Staff and host migrations require their exact release.')
    if expected == HOST_SUITE_BASE:
        verify_host_suite_source(source, changed)
        return changed
    if expected == HOME_PREVIEW_BASE:
        verify_home_preview_source(source, changed)
        return changed
    if expected == SHUKO_EMAIL_LIVE:
        verify_shuko_email_source(source, changed)
        return changed
    if expected == ROOM_DROP_BASE:
        verify_room_drop_source(source, changed)
        return changed
    if expected == CALENDAR_BASE:
        verify_calendar_source(source, changed)
        return changed
    if expected == DECEMBER_LIVE:
        verify_december_source(source, changed)
        return changed
    if guest_list:
        verify_guest_list_release_source(expected, source, changed)
        return changed
    if expected == SEEV_RELEASE_LIVE:
        verify_seev_release_source(expected, source, changed)
        return changed
    application_pins = reviewed_application_blobs(expected, source)
    for name in changed:
        if name == "ops/vps/code-release.py":
            # verify_trusted_operator already bound these executing bytes to the
            # independently selected merged control commit. No self-hash or
            # generic allowlisted candidate operator may expand that authority.
            trusted = Path(__file__).read_bytes()
            blob = hashlib.sha1(b"blob " + str(len(trusted)).encode() + b"\0" + trusted).hexdigest()
            require(git("rev-parse", source + ":" + name) == blob,
                    "Candidate operator differs from independently trusted staged source.")
            continue
        if name in application_pins or name in REVIEWED_MIGRATIONS:
            reviewed = application_pins.get(name) or REVIEWED_MIGRATIONS[name]["blob"]
            require(git("rev-parse", source + ":" + name) == reviewed,
                    "Application or additive schema differs from reviewed source: " + name)
            continue
        require(name in APPLICATION_FILES or name.startswith(("docs/", "tests/"))
                or name == "worker/handover.ts", "Unvetted source path: " + name)
    if "worker/handover.ts" in changed and expected != FIRST_HOST_RELEASE_BASELINE:
        before = git("show", expected + ":worker/handover.ts")
        after = git("show", source + ":worker/handover.ts")
        original = "'SEEV_ENABLED', 'SEEV_ENVIRONMENT',"
        require(before.count(original) == 1 and after == before.replace(
            original, "'SEEV_ENABLED', 'SEEV_CRYPTO_ENABLED', 'SEEV_ENVIRONMENT',"),
            "Only the vetted crypto configuration-name addition is permitted.")
    if expected == SHUKO_FLYER_LIVE:
        require(not migration_plan(changed), 'The Shuko flyer cannot introduce migrations.')
        return changed
    if expected == SHUKO_VISUAL_LIVE:
        require(not migration_plan(changed), 'Shuko visual release cannot introduce migrations.')
        return changed
    if expected == SHUKO_LIVE:
        require(not migration_plan(changed), 'Shuko cannot introduce migrations.')
        return changed
    if expected in (DROP_ART_LIVE, DROP_HOME_LIVE):
        require(not migration_plan(changed), 'Drop artwork cannot introduce migrations.')
        return changed
    if expected == BOX_UNIFIED_LIVE:
        require(not migration_plan(changed), 'Unified Box Office cannot introduce migrations.')
        return changed
    if expected == BOX_IPHONE_LIVE:
        require(not migration_plan(changed), 'Box Office iPhone cannot introduce migrations.')
        return changed
    if expected == BOX_OFFICE_LIVE:
        require(not migration_plan(changed), 'Box Office cannot introduce migrations.')
        return changed
    # Security-response changes require their exact entry in the reviewed blob
    # manifest above; there is no broad header-policy or path-pattern exception.
    if expected == INSTALLMENT_LIVE:
        require(migration_plan(changed) == migration_plan(INSTALLMENT_MIGRATIONS),
                "Installments require both exact migrations.")
        return changed
    if expected == RSC_PATCH_LIVE:
        require(not migration_plan(changed), "RSC security patch cannot introduce migrations.")
        return changed
    if expected == SCANNER_DEPS_LIVE:
        require(not migration_plan(changed), 'Scanner dependency patch cannot introduce migrations.')
        return changed
    if expected == SCANNER_LIVE:
        # The scanner family pins the full package bytes and allows only test:repo.
        require({'package.json', 'package-lock.json'} & set(changed) == {'package.json'},
                'Scanner test command requires the unchanged dependency lock.')
        require(not migration_plan(changed), 'Scanner release cannot introduce migrations.')
        return changed
    if expected == OWNER_PUSH_RELEASE_BASELINE:
        require(migration_plan(changed) == owner_push_migration_plan(),
                "Owner push requires its sole exact migration.")
        return changed
    if expected == YORKEWAY_RELEASE_BASELINE:
        require(migration_plan(changed) == yorkeway_migration_plan(),
                "Yorkeway requires its sole exact migration.")
        return changed
    if expected == ROOM_MAIL_VPS_RELEASE_BASELINE:
        require(not migration_plan(changed), "Room VPS mail release cannot introduce migrations.")
        return changed
    if expected == ROOM_MAIL_FOCUS_RELEASE_BASELINE:
        require(not migration_plan(changed), "Room/mail focus release cannot introduce migrations.")
        return changed
    if expected == FIRST_HOST_RELEASE_BASELINE:
        return changed
    if expected == CAMERA_LOOKS_RELEASE_BASELINE:
        require(not migration_plan(changed), "Camera looks release cannot introduce migrations.")
        return changed
    if expected == INTEGRATED_EXPERIENCE_RELEASE_BASELINE:
        require(not migration_plan(changed), "Integrated experience release cannot introduce migrations.")
        return changed
    if expected == RECOVERY_AUDIT_RELEASE_BASELINE:
        require(not migration_plan(changed), "Recovery/audit release cannot introduce migrations.")
        return changed
    if expected == FILTERS_ROOM_RELEASE_BASELINE:
        require(not migration_plan(changed), "Filters/Room release cannot introduce migrations.")
        return changed
    if expected == NAVIGATION_RELEASE_BASELINE:
        require((set(NAVIGATION_PREREQUISITE_BLOBS) | set(NAVIGATION_DEPENDENCY_BLOBS))
                & set(changed) == {'package.json', 'package-lock.json'},
                "Navigation permits only the exact root security pair and test registrations.")
        for name, blob in NAVIGATION_DEPENDENCY_BLOBS.items():
            require(git("rev-parse", expected + ":" + name) == blob
                    and git("rev-parse", source + ":" + name) == blob,
                    "Navigation dependencies must remain unchanged: " + name)
        before = strict_json(git("show", expected + ":package.json"))
        control = strict_json(git("show", os.environ["BECORE_TRUSTED_BASE"] + ":package.json"))
        after = strict_json(git("show", source + ":package.json"))
        require(before["devDependencies"]["vitest"] == "4.1.11"
                and control["devDependencies"]["vitest"] == "4.1.12",
                "Navigation requires exactly Vitest 4.1.11 to 4.1.12.")
        before["devDependencies"]["vitest"] = "4.1.12"
        require(before == control, "Navigation prerequisite is not the exact Vitest security patch.")
        for name, append in NAVIGATION_TEST_SCRIPT_APPENDS.items():
            control["scripts"][name] += append
        require(control == after, "Navigation package change is not the exact test registration append.")
        require(not migration_plan(changed), "Navigation release cannot introduce migrations.")
        return changed
    if expected == FLASHES_RELEASE_BASELINE:
        require(set(FLASHES_SECURITY_BLOBS) <= set(changed),
                "Flashes requires the complete reviewed root/mobile Vite security patches.")
        for name, blob in FLASHES_PACKAGE_BASE_BLOBS.items():
            require(git("rev-parse", expected + ":" + name) == blob
                    and git("rev-parse", FLASHES_ADVISORY_BASE + ":" + name) == blob
                    and git("rev-parse", source + ":" + name) == FLASHES_SECURITY_BLOBS[name],
                    "Flashes package or dependency lock differs from reviewed source: " + name)
        for name in ("package.json", "mobile/package.json"):
            before = strict_json(git("show", expected + ":" + name))
            after = strict_json(git("show", source + ":" + name))
            require(before["devDependencies"]["vite"] == "8.2.1"
                    and after["devDependencies"]["vite"] == "8.2.4",
                    "Flashes requires exactly Vite 8.2.1 to 8.2.4: " + name)
            before["devDependencies"]["vite"] = "8.2.4"
            require(before == after, "Flashes package change is not the exact Vite security patch: " + name)
        require(not migration_plan(changed), "Flashes release cannot introduce migrations.")
        return changed
    if "mobile/package-lock.json" in changed:
        if expected == EMAIL_RELEASE_BASELINE:
            require(git("rev-parse", expected + ":mobile/package-lock.json")
                    == "49254a20c8b66fa1fd584e00b13b04e8539cab58"
                    and git("rev-parse", source + ":mobile/package-lock.json")
                    == "ebae7283d0906a9cb42b374b78a90986e7fcdcac",
                    "Mobile dependencies differ from the exact reviewed email release transition.")
        else:
            before = strict_json(git("show", expected + ":mobile/package-lock.json"))
            after = strict_json(git("show", source + ":mobile/package-lock.json"))
            package = before["packages"]["node_modules/brace-expansion"]
            require(package.get("version") == "5.0.9"
                    and package.get("resolved") == "https://registry.npmjs.org/brace-expansion/-/brace-expansion-5.0.9.tgz"
                    and package.get("integrity") == "sha512-ScQ4IuvIEF1TMlP7Zt+vjJ//9zlPb2SDcxWxM3bk8s6t6GGdJ7KO1dCcTidOPJKePW30LE/2cT7wCyPho9/Wxg==",
                    "Mobile security patch baseline changed.")
            package.update(version="5.0.12",
                           resolved="https://registry.npmjs.org/brace-expansion/-/brace-expansion-5.0.12.tgz",
                           integrity="sha512-YovQ3rzhaLMIrDjNDMkNS01tea93qhEhG5xy8f6+R0l+dw3Ki+5sCoIoI942iuLZTHWogWktgwVDhU09iNEimQ==")
            require(before == after, "Only the reviewed mobile brace-expansion lock update may change.")
    if expected == CINCO_RECOVERY_RELEASE_BASELINE:
        require({"package.json", "package-lock.json"} & set(changed) == {"package.json"},
                "CINCO recovery permits only the reviewed package test:ui append.")
        for revision, package in ((expected, CINCO_RECOVERY_PACKAGE_BASE_BLOB),
                                  (source, CINCO_RECOVERY_APPLICATION_BLOBS["package.json"])):
            require(git("rev-parse", revision + ":package.json") == package
                    and git("rev-parse", revision + ":package-lock.json") == CINCO_RECOVERY_LOCK_BLOB,
                    "CINCO recovery package or unchanged dependency lock differs from reviewed source.")
        before = strict_json(git("show", expected + ":package.json"))
        after = strict_json(git("show", source + ":package.json"))
        before["scripts"]["test:ui"] += " tests/my-nights-refresh.test.mjs"
        require(before == after, "CINCO recovery package change is not the exact test:ui append.")
        require(not migration_plan(changed), "CINCO recovery release cannot introduce migrations.")
        return changed
    if expected == WORKSPACE_RELEASE_BASELINE:
        # Only the exact test:ui script registration changes. A dependency or lock
        # edit cannot inherit this scripts-only approval or an old audit exception.
        require({"package.json", "package-lock.json"} & set(changed) == {"package.json"},
                "Workspace release permits only the reviewed package scripts change.")
        for revision, package in zip((expected, source), WORKSPACE_PACKAGE_BLOBS):
            require(git("rev-parse", revision + ":package.json") == package
                    and git("rev-parse", revision + ":package-lock.json")
                    == WORKSPACE_LOCK_BLOB,
                    "Workspace package scripts or unchanged dependency lock differ from reviewed source.")
        before = strict_json(git("show", expected + ":package.json"))
        after = strict_json(git("show", source + ":package.json"))
        before["scripts"] = after["scripts"]
        require(before == after, "Workspace package change is not scripts-only.")
        return changed
    if expected == YORKE_RELEASE_BASELINE:
        # Exact test:repo/test:ui registrations only, with the same dependency
        # lock. No dependency or historical audit-window exception is expanded.
        require({"package.json", "package-lock.json"} & set(changed) == {"package.json"},
                "Yorke release permits only the reviewed package scripts change.")
        for revision, package in zip((expected, source), YORKE_PACKAGE_BLOBS):
            require(git("rev-parse", revision + ":package.json") == package
                    and git("rev-parse", revision + ":package-lock.json") == YORKE_LOCK_BLOB,
                    "Yorke package scripts or unchanged dependency lock differ from reviewed source.")
        before = strict_json(git("show", expected + ":package.json"))
        after = strict_json(git("show", source + ":package.json"))
        before["scripts"] = after["scripts"]
        require(before == after, "Yorke package change is not scripts-only.")
        return changed
    if expected == RSVP_READINESS_LIVE_BASELINE:
        require({"package.json", "package-lock.json"} & set(changed) == {"package.json"},
                "Readiness release permits only the reviewed package test:ui change.")
        for revision, package in zip((expected, source), RSVP_READINESS_PACKAGE_BLOBS):
            require(git("rev-parse", revision + ":package.json") == package
                    and git("rev-parse", revision + ":package-lock.json") == RSVP_READINESS_LOCK_BLOB,
                    "Readiness package script or unchanged dependency lock differs from reviewed source.")
        before = strict_json(git("show", expected + ":package.json"))
        after = strict_json(git("show", source + ":package.json"))
        before["scripts"]["test:ui"] = after["scripts"]["test:ui"]
        require(before == after, "Readiness package change is not test:ui-only.")
        require(not migration_plan(changed), "Readiness release cannot introduce migrations.")
        return changed
    if expected == STAFF_LIVE_BASELINE:
        require({'package.json', 'package-lock.json'} & set(changed) == {'package.json'},
                'Staff release permits only the reviewed package test:tooling append.')
        for revision, package in zip((expected, source), STAFF_PACKAGE_BLOBS):
            require(git('rev-parse', revision + ':package.json') == package
                    and git('rev-parse', revision + ':package-lock.json') == STAFF_LOCK_BLOB,
                    'Staff package or unchanged dependency lock differs from reviewed source.')
        before = strict_json(git('show', expected + ':package.json'))
        after = strict_json(git('show', source + ':package.json'))
        before['scripts']['test:tooling'] += ' tests/browser-environment.test.mjs'
        require(before == after, 'Staff package change is not the exact test:tooling append.')
        require(not migration_plan(changed), 'Staff release cannot introduce migrations.')
        return changed
    # Next 16.3.6 security remediation, including npm's reviewed lock metadata.
    # Pin both complete inputs and outputs: scripts, other dependency versions,
    # and every unrelated byte must match this reviewed patch exactly.
    root_dependency_patch = {
        "package.json": ("f5b97ad99e9f3c5c74abfde84ed87b03577b1a24",
                         "dc6e4e1cfa53b05beb3b5f70c7a5d07dd5e07b23"),
        "package-lock.json": ("3916f840669463f8ac586dc25d715456a5d9d0b8",
                              "759d34af76287e214f03def74be98ddefb33780a"),
    }
    if expected == EMAIL_RELEASE_BASELINE:
        # Source registrations are separately byte-pinned above. This exact pair
        # additionally binds every root script, dependency and lock metadata byte.
        root_dependency_patch = {
            "package.json": ("dc6e4e1cfa53b05beb3b5f70c7a5d07dd5e07b23",
                             "83f5e03b9fbbdf10f050c8dd24d06ed1ff59260b"),
            "package-lock.json": ("759d34af76287e214f03def74be98ddefb33780a",
                                  "cc161d4ef33ca9affdf1c6649071cb4bf27b71dc"),
        }
    elif expected == RESOURCE_RELEASE_BASELINE:
        # Next 16.3.8 changes only this exact reviewed pair from the active release.
        root_dependency_patch = {
            "package.json": ("83f5e03b9fbbdf10f050c8dd24d06ed1ff59260b",
                             "91d44944a682f992880c44785d7b14eda9204c18"),
            "package-lock.json": ("cc161d4ef33ca9affdf1c6649071cb4bf27b71dc",
                                  "47a4eaca5743b768598462d8b66a2ef49a442b4e"),
        }
    if root_dependency_patch.keys() & set(changed):
        require(root_dependency_patch.keys() <= set(changed),
                "The reviewed root dependency patch requires both package files.")
        for name, (baseline, reviewed) in root_dependency_patch.items():
            require(git("rev-parse", expected + ":" + name) == baseline
                    and git("rev-parse", source + ":" + name) == reviewed,
                    "Root dependency files differ from the reviewed security patch: " + name)
    return changed


def verify_run(run, *, workflow, source=None, repository):
    require(run.get("status") == "completed" and run.get("conclusion") == "success",
            "Required workflow has not succeeded.")
    require(run.get("path") == ".github/workflows/" + workflow,
            "Unexpected workflow identity.")
    require(run.get("repository", {}).get("full_name") == repository
            and run.get("head_repository", {}).get("full_name") == repository,
            "Workflow repository identity mismatch.")
    require(SHA.fullmatch(run.get("head_sha", "")), "Workflow SHA missing.")
    require(type(run.get("id")) is int and run["id"] > 0
            and type(run.get("run_attempt")) is int and run["run_attempt"] > 0,
            "Exact workflow run and attempt identities required.")
    if source:
        require(run["head_sha"] == source and run.get("head_branch") == "main"
                and run.get("event") == "push", "Runtime must verify exact main source.")
    else:
        require(run.get("event") in ("pull_request", "workflow_dispatch"),
                "Unexpected browser workflow event.")


def require_steps(job, required):
    for name in required:
        matching = [step for step in job.get("steps", []) if step.get("name") == name]
        require(len(matching) == 1 and matching[0].get("conclusion") == "success"
                and matching[0].get("status") == "completed",
                "Required checks were skipped, failed or duplicated: " + name)


def verify_runtime_jobs(runtime_jobs):
    require(len(runtime_jobs) == 2
            and all(job.get("conclusion") == "success" for job in runtime_jobs),
            "Runtime contains a failed, skipped or unexpected job.")
    require({job.get("name") for job in runtime_jobs} == {"verify", "handoff"},
            "Runtime verification jobs missing.")
    require_steps(next(job for job in runtime_jobs if job["name"] == "verify"), RUNTIME_VERIFY_STEPS)
    require_steps(next(job for job in runtime_jobs if job["name"] == "handoff"), RUNTIME_HANDOFF_STEPS)
def verify_jobs(runtime_jobs, candidate_jobs):
    verify_runtime_jobs(runtime_jobs)
    # Build once, then restore those exact bytes before each isolated browser.
    # No inter-job artifact/cache is a substitute for this same-build contract.
    require(len(candidate_jobs) == 1 and candidate_jobs[0].get("name") == "verify"
            and candidate_jobs[0].get("conclusion") == "success",
            "Single-job candidate verification missing or incomplete.")
    required = CANDIDATE_CORE_STEPS | {
        name + " (" + browser + ")"
        for browser in BROWSERS for name in CANDIDATE_BROWSER_STEPS
    }
    require_steps(candidate_jobs[0], required)


def verify_job_identity(jobs, run):
    require(isinstance(jobs, list) and bool(jobs), "Workflow jobs are missing.")
    identifiers = []
    for job in jobs:
        require(type(job.get("id")) is int and job["id"] > 0
                and job.get("run_id") == run["id"]
                and type(job.get("run_attempt")) is int
                and job["run_attempt"] == run["run_attempt"]
                and job.get("head_sha") == run["head_sha"]
                and job.get("status") == "completed",
                "Job does not belong to the exact completed workflow attempt.")
        identifiers.append(job["id"])
    require(len(identifiers) == len(set(identifiers)), "Duplicate workflow job identity.")


def verify_runtime_transport(archive, source, source_tree, runtime):
    # Runner-only import: host apply remains a standalone reviewed transaction.
    from runtime_release import verify_local_receipt
    try:
        return verify_local_receipt(archive.parent, source=source, source_tree=source_tree,
                                    run_id=str(runtime["id"]), attempt=str(runtime["run_attempt"]))
    except Exception as exc:
        raise ReleaseError("Runtime release transport evidence mismatch.") from exc


def admitted_parallel_ref(event, branch):
    # Preserve historical admission; scoped release refs are manual only.
    return (branch in (GUEST_LIST_VISUAL_BRANCH, TABLE_PAYMENT_BRANCH, DECEMBER_BRANCH, CALENDAR_BRANCH, ROOM_DROP_BRANCH, SHUKO_EMAIL_BRANCH, HOME_PREVIEW_BRANCH, STAFF_HOST_BRANCH, HOST_SUITE_BRANCH, OPENING_RSVP_BRANCH, RSVP_ROSTER_BRANCH, PROVIDER_DASHBOARD_BRANCH, SHUKO_CHAT_BRANCH, ROOM_OPTIN_BRANCH, REGISTRATION_REPEAT_BRANCH, ROOM_GESTURES_BRANCH, VERIFIED_ROOM_HOST_BRANCH, ROOM_KEYBOARD_BRANCH, OWNER_HOST_LINK_BRANCH, ROOM_MENTIONS_BRANCH, ROOM_READ_BRANCH, MOMO_FALLBACK_BRANCH, OYARA_BRANCH) and event == "workflow_dispatch") or (
            branch == "improve/release-evidence-parallel-20261013"
            and event in ("push", "workflow_dispatch")) or (
                branch in (GUEST_LIST_BRANCH, SEEV_RELEASE_BRANCH, SHUKO_BRANCH, SHUKO_PAID_BRANCH, SHUKO_VISUAL_BRANCH, SHUKO_DISCOVERY_BRANCH, SHUKO_FLYER_BRANCH, DROP_ART_CANDIDATE_BRANCH, BOX_UNIFIED_CANDIDATE_BRANCH, BOX_IPHONE_CANDIDATE_BRANCH, BOX_OFFICE_CANDIDATE_BRANCH, COMBINED_CANDIDATE_BRANCH, CUSTOMER_CANDIDATE_BRANCH, ROOM_REFRESH_CANDIDATE_BRANCH, RSC_PATCH_CANDIDATE_BRANCH, INSTALLMENT_CANDIDATE_BRANCH) and event == "workflow_dispatch")


def verify_combined_parallel_scope(candidate, expected, source):
    if candidate.get("head_branch") == COMBINED_CANDIDATE_BRANCH:
        require(candidate.get("event") == "workflow_dispatch", "Combined candidate must be manually dispatched.")
        reviewed_combined_application_blobs(expected, source)


def verify_customer_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == CUSTOMER_LIVE or candidate.get("head_branch") == CUSTOMER_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1", "Customer release requires parallel-v1 candidate evidence.")
        require(candidate.get("head_branch") == CUSTOMER_CANDIDATE_BRANCH, "Customer candidate branch differs.")
        require(candidate.get("event") == "workflow_dispatch", "Customer candidate must be manually dispatched.")
        reviewed_customer_application_blobs(expected, source)


def verify_room_refresh_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == ROOM_REFRESH_LIVE or candidate.get("head_branch") == ROOM_REFRESH_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1", "Room refresh release requires parallel-v1 candidate evidence.")
        require(candidate.get("head_branch") == ROOM_REFRESH_CANDIDATE_BRANCH, "Room refresh candidate branch differs.")
        require(candidate.get("event") == "workflow_dispatch", "Room refresh candidate must be manually dispatched.")
        reviewed_room_refresh_application_blobs(expected, source)


def verify_rsc_patch_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == RSC_PATCH_LIVE or candidate.get("head_branch") == RSC_PATCH_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1", "RSC security patch release requires parallel-v1 candidate evidence.")
        require(candidate.get("head_branch") == RSC_PATCH_CANDIDATE_BRANCH, "RSC security patch candidate branch differs.")
        require(candidate.get("event") == "workflow_dispatch", "RSC security patch candidate must be manually dispatched.")
        reviewed_rsc_patch_application_blobs(expected, source)


def verify_box_office_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == BOX_OFFICE_LIVE or candidate.get("head_branch") == BOX_OFFICE_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1" and candidate.get("head_branch") == BOX_OFFICE_CANDIDATE_BRANCH
                and candidate.get("event") == "workflow_dispatch",
                "Box Office requires its exact parallel candidate.")
        reviewed_box_office_application_blobs(expected, source)


def verify_box_iphone_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == BOX_IPHONE_LIVE or candidate.get("head_branch") == BOX_IPHONE_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1" and candidate.get("head_branch") == BOX_IPHONE_CANDIDATE_BRANCH
                and candidate.get("event") == "workflow_dispatch",
                "Box Office iPhone requires its exact parallel candidate.")
        reviewed_box_iphone_application_blobs(expected, source)


def verify_box_unified_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == BOX_UNIFIED_LIVE or candidate.get("head_branch") == BOX_UNIFIED_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1" and candidate.get("head_branch") == BOX_UNIFIED_CANDIDATE_BRANCH
                and candidate.get("event") == "workflow_dispatch",
                "Unified Box Office requires its exact parallel candidate.")
        reviewed_box_unified_application_blobs(expected, source)


def verify_drop_art_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected in (DROP_ART_LIVE, DROP_HOME_LIVE) or candidate.get("head_branch") == DROP_ART_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1" and candidate.get("head_branch") == DROP_ART_CANDIDATE_BRANCH
                and candidate.get("event") == "workflow_dispatch",
                "Drop artwork requires its exact parallel candidate.")
        require(git('rev-parse', source + ':.github/workflows/candidate-parallel-checks.yml') == DROP_ART_WORKFLOW_BLOB,
                'Drop artwork requires its reviewed focused browser workflow.')
        reviewed_drop_art_application_blobs(expected, source)


def verify_installment_parallel_scope(candidate, expected, source, candidate_mode="parallel-v1"):
    if expected == INSTALLMENT_LIVE or candidate.get("head_branch") == INSTALLMENT_CANDIDATE_BRANCH:
        require(candidate_mode == "parallel-v1" and candidate.get("head_branch") == INSTALLMENT_CANDIDATE_BRANCH
                and candidate.get("event") == "workflow_dispatch", "Installments require their exact parallel candidate.")
        reviewed_installment_application_blobs(expected, source)


def verify_parallel_run(run, jobs, *, repository):
    require(type(run) is dict and run.get("status") == "completed" and run.get("conclusion") == "success"
            and run.get("path") == ".github/workflows/candidate-parallel-checks.yml"
            and admitted_parallel_ref(run.get("event"), run.get("head_branch"))
            and type(run.get("id")) is int and run["id"] > 0
            and type(run.get("run_attempt")) is int and run["run_attempt"] > 0
            and isinstance(run.get("head_sha"), str) and SHA.fullmatch(run["head_sha"])
            and run.get("repository", {}).get("full_name") == repository
            and run.get("head_repository", {}).get("full_name") == repository,
            "Parallel candidate run identity differs from the exact branch workflow.")
    require(run['head_branch'] != TABLE_PAYMENT_BRANCH or (run['head_sha'] == TABLE_PAYMENT_SOURCE
            and str(run.get('id')) == TABLE_PAYMENT_BROWSER_RUN and run.get('run_attempt') == 1),
            "Table payments browser run is not for the pinned candidate.")
    names = {"build", "desktop-chromium", "mobile-chromium", "mobile-webkit", "tickets-candidate-verified"}
    require(type(jobs) is list and len(jobs) == 5 and all(type(job) is dict for job in jobs),
            "Parallel candidate requires exactly five jobs.")
    identifiers = set()
    observed = set()
    for job in jobs:
        require(type(job.get("id")) is int and job["id"] > 0 and job["id"] not in identifiers
                and type(job.get("run_id")) is int and job["run_id"] == run["id"]
                and ("run_attempt" not in job or type(job["run_attempt"]) is int
                     and job["run_attempt"] == run["run_attempt"])
                and job.get("head_sha") == run["head_sha"] and job.get("status") == "completed"
                and job.get("conclusion") == "success" and job.get("name") in names
                and job["name"] not in observed,
                "Parallel job does not belong to the exact successful workflow attempt.")
        identifiers.add(job["id"])
        observed.add(job["name"])


def authenticated_parallel_modules(source, *, retry=False):
    """Compile only independently authenticated source, ignoring imports/pycache.

    Read/authenticate every module before executing any of them. The private
    import hook resolves their dependencies exclusively to fresh modules; even a
    same-path forged sys.modules entry or valid timestamp .pyc is irrelevant.
    """
    verify_trusted_operator(source)
    baseline = os.environ["BECORE_TRUSTED_BASE"]
    directory = Path(__file__).absolute().parent
    sources = {}
    module_names = RETRY_PARALLEL_MODULES if retry else PARALLEL_MODULES
    for name in module_names:
        path = directory / (name + ".py")
        relative = "ops/vps/" + path.name
        info = path.lstat()
        require(not any(parent.is_symlink() for parent in (path, *path.parents))
                and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o644,
                "Parallel verifier must be a regular trusted module: " + relative)
        entry = git("ls-tree", baseline, "--", relative)
        require(re.fullmatch(r"100644 blob [a-f0-9]{40}\t" + re.escape(relative), entry),
                "Parallel verifier trusted mode is invalid: " + relative)
        raw = path.read_bytes()
        expected = subprocess.check_output(["git", "--no-replace-objects", "show", baseline + ":" + relative],
                                           stderr=subprocess.DEVNULL, env=git_environment(), timeout=60)
        require(raw == expected, "Parallel verifier bytes differ from trusted baseline: " + relative)
        sources[name] = (path, raw)
    modules = {}
    ordinary_import = builtins.__import__

    def trusted_import(name, globals=None, locals=None, fromlist=(), level=0):
        if name in RETRY_PARALLEL_MODULES:
            require(level == 0 and name in modules, "Parallel module dependency order is invalid.")
            return modules[name]
        require(level == 0, "Relative parallel module imports are forbidden.")
        return ordinary_import(name, globals, locals, fromlist, level)

    for name, (path, raw) in sources.items():
        module = types.ModuleType(name)
        module.__file__ = str(path)
        module.__builtins__ = dict(vars(builtins), __import__=trusted_import)
        exec(compile(raw, str(path), "exec", dont_inherit=True), module.__dict__)
        modules[name] = module
    # Publish only after the entire authenticated dependency graph compiles.
    # The shared runtime transport guard then imports this fresh verified module,
    # never a preexisting sys.modules forgery or timestamp-valid bytecode cache.
    sys.modules.update(modules)
    return modules


def validate_retry_parallel_proof(proof, *, repository, candidate, tree, run_id, attempt, baseline=None):
    """Standalone v3 binding gate; only authenticated collection grants evidence."""
    keys = {"schema", "repository", "source_sha", "source_tree", "workflow", "workflow_sha",
            "workflow_blob", "audit_trusted_base", "run_id", "run_attempt", "event", "head_branch",
            "artifact", "jobs", "receipts", "metadata_sha256", "original_attempt", "retry_browser",
            "original_jobs", "aliases"}
    require(type(proof) is dict and set(proof) == keys
            and proof["schema"] == "tickets-parallel-candidate-retry/v3", "Exact retry proof schema required.")
    number = lambda value: type(value) is int and 1 <= value < 10 ** 20
    sha = lambda value: isinstance(value, str) and SHA.fullmatch(value)
    digest = lambda value: isinstance(value, str) and DIGEST.fullmatch(value)
    browsers = ("desktop-chromium", "mobile-chromium", "mobile-webkit")
    names = ("build", *browsers, "tickets-candidate-verified")
    require(repository == "bechirobob/tickets" and sha(candidate) and sha(tree)
            and isinstance(run_id, str) and re.fullmatch(r"[1-9][0-9]{0,19}", run_id)
            and type(attempt) is int and attempt == 2 and sha(proof["audit_trusted_base"])
            and proof["audit_trusted_base"] != candidate
            and (baseline is None or proof["audit_trusted_base"] == baseline),
            "Retry independent identity differs.")
    expected = {"repository": repository, "source_sha": candidate, "source_tree": tree,
                "workflow": ".github/workflows/candidate-parallel-checks.yml", "workflow_sha": candidate,
                "run_id": int(run_id), "run_attempt": 2, "original_attempt": 1}
    require(all(proof[key] == value for key, value in expected.items())
            and number(proof["run_id"]) and type(proof["run_attempt"]) is int
            and type(proof["original_attempt"]) is int and sha(proof["workflow_blob"])
            and proof["event"] in ("push", "workflow_dispatch")
            and proof["head_branch"] == "improve/release-evidence-parallel-20261013"
            and proof["retry_browser"] in browsers, "Retry proof identity differs.")
    artifact = proof["artifact"]
    require(type(artifact) is dict and set(artifact) == {"id", "name", "size_in_bytes", "digest",
            "archive_sha256", "manifest_sha256", "created_at", "expires_at"}
            and number(artifact["id"]) and type(artifact["size_in_bytes"]) is int
            and 1 <= artifact["size_in_bytes"] <= 272 * 1024 ** 2
            and artifact["name"] == "browser-build-" + run_id + "-1"
            and all(digest(artifact[key]) for key in ("digest", "archive_sha256", "manifest_sha256")),
            "Retry original artifact identity differs.")
    times = []
    for key in ("created_at", "expires_at"):
        value = artifact[key]
        require(isinstance(value, str) and re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z", value), "Retry artifact time invalid.")
        try:
            times.append(datetime.fromisoformat(value.replace("Z", "+00:00")))
        except ValueError as exc:
            raise ReleaseError("Retry artifact date invalid.") from exc
    require(times[0] < times[1], "Retry artifact lifetime invalid.")
    original, current, identifiers = {}, {}, set()
    for key, target in (("original_jobs", original), ("jobs", current)):
        records = proof[key]
        require(type(records) is list and len(records) == 5, "Retry requires complete original and current jobs.")
        for item, name in zip(records, names):
            fields = {"id", "name", "log_sha256", "steps_sha256"}
            if key == "original_jobs":
                fields |= {"run_attempt", "conclusion"}
            require(type(item) is dict and set(item) == fields and number(item["id"])
                    and item["id"] not in identifiers and item["name"] == name
                    and digest(item["log_sha256"]) and digest(item["steps_sha256"]),
                    "Retry job identity or evidence digest invalid.")
            if key == "original_jobs":
                require(type(item["run_attempt"]) is int and item["run_attempt"] == 1
                        and item["conclusion"] == ("failure" if name in
                            (proof["retry_browser"], "tickets-candidate-verified") else "success"),
                        "Original retry failure history differs.")
            identifiers.add(item["id"])
            target[name] = item
    retained = [name for name in names if name not in (proof["retry_browser"], "tickets-candidate-verified")]
    require(type(proof["aliases"]) is list and len(proof["aliases"]) == 3, "Retry alias inventory differs.")
    for alias, name in zip(proof["aliases"], retained):
        expected_alias = {"name": name, "original_job_id": original[name]["id"],
                          "alias_job_id": current[name]["id"], "original_attempt": 1, "api_attempt": 2}
        require(type(alias) is dict and alias == expected_alias
                and all(type(alias[k]) is int for k in ("original_job_id", "alias_job_id", "original_attempt", "api_attempt"))
                and all(original[name][key] == current[name][key] for key in ("log_sha256", "steps_sha256")),
                "Retry retained execution does not match original evidence.")
    require(type(proof["receipts"]) is list and len(proof["receipts"]) == 4, "Retry receipts incomplete.")
    for receipt, browser in zip(proof["receipts"], (None, *browsers)):
        retried = browser == proof["retry_browser"]
        expected_receipt = {"schema": "tickets-browser-build/v3" if retried else "tickets-browser-build/v2",
            "kind": "producer" if browser is None else "consumer", "browser": browser,
            "repository": repository, "source_sha": candidate, "source_tree": tree,
            "workflow_sha": candidate, "audit_trusted_base": proof["audit_trusted_base"],
            "run_id": run_id, "run_attempt": "2" if retried else "1", "artifact_id": str(artifact["id"]),
            "artifact_digest": artifact["digest"], "archive_sha256": artifact["archive_sha256"],
            "manifest_sha256": artifact["manifest_sha256"]}
        if retried:
            expected_receipt["producer_attempt"] = "1"
        require(type(receipt) is dict and receipt == expected_receipt, "Retry receipt identity differs.")
    hashes = proof["metadata_sha256"]
    require(type(hashes) is dict and set(hashes) == {"original_run", "original_jobs", "run", "jobs", "all_jobs", "artifact"}
            and all(digest(value) for value in hashes.values()), "Retry metadata digests invalid.")
    return proof


def validate_parallel_proof(proof, *, repository, candidate, tree, run_id, attempt, baseline=None,
                            seev_webhook=False):
    """Standalone host shape/binding gate, never a replacement for collection."""
    if type(proof) is dict and proof.get("schema") == "tickets-parallel-candidate-retry/v3":
        return validate_retry_parallel_proof(proof, repository=repository, candidate=candidate, tree=tree,
                                            run_id=run_id, attempt=attempt, baseline=baseline)
    keys = {"schema", "repository", "source_sha", "source_tree", "workflow", "workflow_sha",
            "workflow_blob", "audit_trusted_base", "run_id", "run_attempt", "event", "head_branch",
            "artifact", "jobs", "receipts", "metadata_sha256"}
    require(type(proof) is dict and set(proof) == keys
            and proof["schema"] == "tickets-parallel-candidate/v2", "Version 2 parallel proof required.")

    def sha(value):
        return isinstance(value, str) and SHA.fullmatch(value)

    def digest(value):
        return isinstance(value, str) and DIGEST.fullmatch(value)

    def number(value):
        return type(value) is int and 1 <= value < 10 ** 20

    require(repository == "bechirobob/tickets" and sha(candidate) and sha(tree)
            and isinstance(run_id, str) and re.fullmatch(r"[1-9][0-9]{0,19}", run_id)
            and number(attempt) and sha(proof["audit_trusted_base"])
            and proof["audit_trusted_base"] != candidate
            and (baseline is None or proof["audit_trusted_base"] == baseline),
            "Parallel proof independent identity is invalid.")
    expected = {"repository": repository, "source_sha": candidate, "source_tree": tree,
                "workflow": ".github/workflows/candidate-parallel-checks.yml", "workflow_sha": candidate,
                "run_id": int(run_id), "run_attempt": attempt}
    vip_presentation = (candidate, tree, run_id, attempt, proof['audit_trusted_base'], proof['workflow_blob'],
                        proof['event'], proof['head_branch']) == (
        VIP_PRESENTATION_SOURCE, VIP_PRESENTATION_TREE, VIP_PRESENTATION_BROWSER_RUN, 1, SEEV_RELEASE_LIVE,
        SEEV_RELEASE_BROWSER_WORKFLOW, 'workflow_dispatch', VIP_PRESENTATION_BRANCH)
    require(all(proof[key] == value for key, value in expected.items())
            and number(proof["run_id"]) and number(proof["run_attempt"]) and sha(proof["workflow_blob"])
            and (proof["event"] == "workflow_dispatch" and proof["head_branch"] == SEEV_WEBHOOK_BRANCH
                 if seev_webhook else (vip_presentation or admitted_parallel_ref(proof["event"], proof["head_branch"]))),
            "Parallel proof does not bind the exact candidate workflow.")
    if proof['head_branch'] == TABLE_PAYMENT_BRANCH:
        require(candidate == TABLE_PAYMENT_SOURCE and tree == TABLE_PAYMENT_TREE and attempt == 1
                and run_id == TABLE_PAYMENT_BROWSER_RUN
                and proof['workflow_blob'] == SEEV_RELEASE_BROWSER_WORKFLOW
                and proof['audit_trusted_base'] == SEEV_RELEASE_LIVE,
                'Table payments parallel proof differs from the exact first-attempt candidate.')
    artifact = proof["artifact"]
    require(type(artifact) is dict and set(artifact) == {"id", "name", "size_in_bytes", "digest",
            "archive_sha256", "manifest_sha256", "created_at", "expires_at"}
            and number(artifact["id"]) and type(artifact["size_in_bytes"]) is int
            and 1 <= artifact["size_in_bytes"] <= 272 * 1024 ** 2
            and artifact["name"] == "browser-build-" + run_id + "-" + str(attempt)
            and all(digest(artifact[key]) for key in ("digest", "archive_sha256", "manifest_sha256")),
            "Parallel proof artifact identity is invalid.")

    def timestamp(value):
        require(isinstance(value, str), "Parallel artifact timestamp is invalid.")
        match = re.fullmatch(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z", value)
        require(match is not None, "Parallel artifact timestamp is invalid.")
        try:
            date = datetime.strptime(match[1], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
            return (date, int((match[2] or "").ljust(9, "0")))
        except ValueError as exc:
            raise ReleaseError("Parallel artifact timestamp is invalid.") from exc

    require(timestamp(artifact["created_at"]) < timestamp(artifact["expires_at"]),
            "Parallel proof artifact lifetime is invalid.")
    jobs = proof["jobs"]
    require(type(jobs) is list and len(jobs) == 5, "Parallel proof requires five jobs.")
    identifiers = set()
    browsers = ("desktop-chromium", "mobile-chromium", "mobile-webkit")
    for job, name in zip(jobs, ("build", *browsers, "tickets-candidate-verified")):
        require(type(job) is dict and set(job) == {"id", "name", "log_sha256", "steps_sha256"}
                and number(job["id"]) and job["id"] not in identifiers and job["name"] == name
                and digest(job["log_sha256"]) and digest(job["steps_sha256"]),
                "Parallel proof job identity or evidence digest is invalid.")
        identifiers.add(job["id"])
    receipts = proof["receipts"]
    require(type(receipts) is list and len(receipts) == 4, "Parallel proof requires four receipts.")
    for receipt, browser in zip(receipts, (None, *browsers)):
        expected_receipt = {
            "schema": "tickets-browser-build/v2", "kind": "producer" if browser is None else "consumer",
            "browser": browser, "repository": repository, "source_sha": candidate, "source_tree": tree,
            "workflow_sha": candidate, "audit_trusted_base": proof["audit_trusted_base"],
            "run_id": run_id, "run_attempt": str(attempt), "artifact_id": str(artifact["id"]),
            "artifact_digest": artifact["digest"], "archive_sha256": artifact["archive_sha256"],
            "manifest_sha256": artifact["manifest_sha256"],
        }
        require(type(receipt) is dict and receipt == expected_receipt,
                "Parallel proof receipt differs from its exact shared artifact.")
    hashes = proof["metadata_sha256"]
    require(type(hashes) is dict and set(hashes) == {"run", "jobs", "artifact"}
            and all(digest(value) for value in hashes.values()), "Parallel proof metadata digests are invalid.")
    return proof


def verify_parallel_candidate(args, candidate, jobs, source_tree):
    """Authenticated online evidence is required; local receipts are not trust."""
    try:
        retry = getattr(args, "candidate_mode", "parallel-v1") == "parallel-retry-v3"
        modules = authenticated_parallel_modules(args.source, retry=True) if retry else authenticated_parallel_modules(args.source)
        schema = "tickets-parallel-candidate-retry/v3" if retry else "tickets-parallel-candidate/v2"
        verifier_name = "parallel_candidate_retry" if retry else "parallel_candidate"
        collector_name = "parallel_candidate_retry_control" if retry else "parallel_candidate_control"
        previous = None
        output = Path(args.output)
        if os.path.lexists(output):
            require(output.is_file() and not output.is_symlink(), "Previous parallel proof must be regular.")
            prior = strict_json(output.read_bytes())
            require(type(prior) is dict and "candidateVerification" in prior,
                    "Previous provenance has no selected parallel proof.")
            require(type(prior["candidateVerification"]) is dict
                    and prior["candidateVerification"].get("schema") == schema,
                    "Previous proof belongs to a different explicitly selected admission mode.")
            previous = validate_parallel_proof(prior["candidateVerification"], repository=args.repository,
                candidate=candidate["head_sha"], tree=source_tree, run_id=args.candidate_run,
                attempt=candidate["run_attempt"], baseline=os.environ["BECORE_TRUSTED_BASE"])
        proof = modules[collector_name].collect_or_verify(
            modules["runtime_release"].GitHub(), Path(args.metadata) / ("parallel-retry-evidence" if retry else "parallel-evidence"),
            root=Path.cwd(), source=args.source, candidate=candidate["head_sha"],
            trusted_baseline=os.environ["BECORE_TRUSTED_BASE"], run_id=args.candidate_run,
            attempt=str(candidate["run_attempt"]), verifier=modules[verifier_name], expected_proof=previous)
        require(type(proof) is dict and proof.get("schema") == schema,
                "Collector proof differs from explicitly selected admission mode.")
        validate_parallel_proof(proof, repository=args.repository, candidate=candidate["head_sha"],
                                tree=source_tree, run_id=args.candidate_run,
                                attempt=candidate["run_attempt"], baseline=os.environ["BECORE_TRUSTED_BASE"])
        require({job["name"]: job["id"] for job in jobs}
                == {job["name"]: job["id"] for job in proof["jobs"]},
                "Parallel collector job IDs differ from selected exact-attempt metadata.")
        return proof
    except ReleaseError:
        raise
    except Exception as exc:
        raise ReleaseError("Authenticated parallel candidate verification failed.") from exc


def verify_ci(args):
    require(SHA.fullmatch(args.source) and SHA.fullmatch(args.expected), "Exact SHAs required.")
    require(args.source != VIP_PRESENTATION_SOURCE, 'VIP presentation requires dedicated manual host admission.')
    require(os.environ.get("GITHUB_REF") == "refs/heads/main", "Dispatch must target main.")
    require(git("rev-parse", "HEAD") == args.source and not git("status", "--porcelain"),
            "Release checkout must be clean and exact.")
    verify_trusted_operator(args.source)
    subprocess.run(["git", "--no-replace-objects", "merge-base", "--is-ancestor", args.source, "origin/main"],
                   check=True, env=git_environment(), timeout=60)
    metadata = Path(args.metadata)
    runtime = strict_json((metadata / "runtime.json").read_bytes())
    candidate = strict_json((metadata / "candidate.json").read_bytes())
    require(candidate.get('head_branch') != VIP_PRESENTATION_BRANCH
            and candidate.get('head_sha') != VIP_PRESENTATION_SOURCE,
            'VIP presentation requires dedicated manual host admission.')
    require(candidate.get('head_branch') != TABLE_PAYMENT_BRANCH,
            'Table payments require dedicated manual host admission.')
    verify_run(runtime, workflow="vps-runtime.yml", source=args.source, repository=args.repository)
    candidate_mode = getattr(args, "candidate_mode", "legacy")
    require(candidate_mode in ("legacy", "parallel-v1", "parallel-retry-v3"), "Unknown candidate verification mode.")
    verify_december_browser(args.expected, candidate, parallel=candidate_mode == "parallel-v1")
    guest_list = candidate.get('head_branch') == GUEST_LIST_BRANCH
    if guest_list:
        verify_guest_list_browser_scope(args.expected, candidate, parallel_v1=candidate_mode == 'parallel-v1')
    else:
        verify_seev_browser_scope(args.expected, candidate, parallel_v1=candidate_mode == 'parallel-v1')
    verify_rsc_patch_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    verify_box_office_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    verify_box_iphone_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    verify_box_unified_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    verify_drop_art_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    if args.expected == SHUKO_FLYER_LIVE or candidate.get('head_branch') == SHUKO_FLYER_BRANCH:
        require(args.expected == SHUKO_FLYER_LIVE and candidate_mode == 'parallel-v1'
                and candidate.get('head_branch') == SHUKO_FLYER_BRANCH
                and candidate.get('event') == 'workflow_dispatch',
                'Flyer releases require the exact focused three-browser lane.')
        reviewed_shuko_flyer_blobs(args.expected, args.source)
    if args.expected == SHUKO_DISCOVERY_LIVE or candidate.get('head_branch') == SHUKO_DISCOVERY_BRANCH:
        require(args.expected == SHUKO_DISCOVERY_LIVE and candidate_mode == 'parallel-v1'
                and candidate.get('head_branch') == SHUKO_DISCOVERY_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and git('rev-parse', args.source + ':.github/workflows/candidate-parallel-checks.yml')
                == SHUKO_DISCOVERY_WORKFLOW_BLOB, 'Shuko discovery requires the exact standard browser workflow.')
    if args.expected == SHUKO_VISUAL_LIVE or candidate.get('head_branch') == SHUKO_VISUAL_BRANCH:
        require(candidate_mode == 'parallel-v1' and candidate.get('head_branch') == SHUKO_VISUAL_BRANCH
                and candidate.get('event') == 'workflow_dispatch'
                and git('rev-parse', args.source + ':.github/workflows/candidate-parallel-checks.yml')
                == SHUKO_VISUAL_WORKFLOW_BLOB, 'Shuko visual release requires the exact standard browser workflow.')
        reviewed_shuko_visual_blobs(args.expected, args.source)
    if args.expected == SHUKO_LIVE or candidate.get('head_branch') in (SHUKO_BRANCH, SHUKO_PAID_BRANCH):
        lane = SHUKO_PAID_BRANCH if git('ls-tree', args.source, '--', 'lib/shuko-launch.ts') else SHUKO_BRANCH
        require(candidate_mode == 'parallel-v1' and candidate.get('head_branch') == lane
                and candidate.get('event') == 'workflow_dispatch', 'Shuko requires exact manual candidate verification.')
        reviewed_application_blobs(args.expected, args.source)
    verify_installment_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    verify_room_refresh_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    verify_customer_parallel_scope(candidate, args.expected, args.source, candidate_mode)
    if candidate_mode == "parallel-retry-v3":
        require(getattr(args, "audit_directory", None), "Retry admission requires the final current dependency audit.")
    workflow = "candidate-checks.yml" if candidate_mode == "legacy" else "candidate-parallel-checks.yml"
    if candidate_mode == "legacy":
        verify_run(candidate, workflow=workflow, repository=args.repository)
    require(str(runtime.get("id")) == args.runtime_run and str(candidate.get("id")) == args.candidate_run,
            "Workflow run IDs do not match inputs.")
    runtime_jobs = strict_json((metadata / "runtime-jobs.json").read_bytes())
    candidate_jobs = strict_json((metadata / "candidate-jobs.json").read_bytes())
    verify_job_identity(runtime_jobs, runtime)
    if candidate_mode == "legacy":
        verify_job_identity(candidate_jobs, candidate)
        verify_jobs(runtime_jobs, candidate_jobs)
    else:
        verify_runtime_jobs(runtime_jobs)
        verify_parallel_run(candidate, candidate_jobs, repository=args.repository)
    source_tree = git("rev-parse", args.source + "^{tree}")
    require(source_tree == git("rev-parse", candidate["head_sha"] + "^{tree}"),
            "Candidate browser source tree differs from runtime source tree.")
    if candidate_mode == "parallel-v1":
        verify_combined_parallel_scope(candidate, args.expected, args.source)
    changes = (vetted_changes(args.expected, args.source, guest_list=True) if guest_list
               else vetted_changes(args.expected, args.source))
    candidate_verification = (verify_parallel_candidate(args, candidate, candidate_jobs, source_tree)
                              if candidate_mode in ("parallel-v1", "parallel-retry-v3") else None)
    archive = Path(args.archive)
    checksum = (archive.parent / (archive.name + ".sha256")).read_text().strip()
    require(re.fullmatch(r"[a-f0-9]{64}  tickets-vps-runtime\.tar\.gz", checksum),
            "Unexpected artifact checksum format.")
    digest = digest_file(archive)
    require(checksum.split()[0] == digest, "Runtime artifact checksum mismatch.")
    transport = verify_runtime_transport(archive, args.source, source_tree, runtime)
    provenance = {"version": 1, "source": args.source, "expectedActive": args.expected,
                  "sourceTree": source_tree, "candidateTree": source_tree,
                  "candidateSha": candidate["head_sha"], "runtimeRun": args.runtime_run,
                  "candidateRun": args.candidate_run, "archiveSha256": digest,
                  "runtimeAttempt": runtime["run_attempt"], "candidateAttempt": candidate["run_attempt"],
                  "releaseTransport": transport,
                  "repository": args.repository, "ancestryVerified": True,
                  "changedFiles": changes, "migrations": migration_plan(changes)}
    if candidate_verification is not None:
        provenance["candidateVerification"] = candidate_verification
    if getattr(args, "audit_directory", None):
        audit = verify_dependency_audit(args.audit_directory, args.source)
        provenance["dependencyAudit"] = audit
        if audit["status"] == "known-advisory-exception":
            approved = verify_approved_source(args.source)
            require(approved["tree"] == source_tree, "Approved source tree differs from CI provenance.")
            provenance["auditRelease"] = {
                "id": AuditReleaseApproval.ID, "approvedAt": AuditReleaseApproval.APPROVED_AT,
                "expiresAt": AuditReleaseApproval.EXPIRES_AT, "source": args.source,
                "sourceTree": source_tree, "expectedActive": AuditReleaseApproval.EXPECTED_ACTIVE}
    write_json(args.output, provenance)
    print("Exact runtime/browser CI, ancestry, source scope and artifact digest verified.")


def schema_rows(database):
    return database.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema "
                            "WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").fetchall()


def schema_digest(rows):
    return hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()


def additive_statements(raw, specification):
    """Accept new tables/indexes and the exact reviewed refund rollback guard."""
    require(hashlib.sha256(raw).hexdigest() == specification["sha256"],
            "Additive migration content differs from reviewed source.")
    # The reviewed migrations contain no comment markers in quoted literals.
    text = re.sub(r"--[^\n]*", "", raw.decode("utf-8"))
    statements, pending = [], ""
    for character in text:
        pending += character
        if character == ";" and sqlite3.complete_statement(pending):
            statements.append(pending.strip())
            pending = ""
    require(not pending.strip() and statements, "Incomplete additive migration.")
    tables, triggers = [], []
    reviewed_triggers = specification.get("triggers", {})
    require(isinstance(reviewed_triggers, dict)
            and all(table == "payment_refunds" for table in reviewed_triggers.values()),
            "Only the reviewed refund rollback guard may target an existing table.")
    with closing(sqlite3.connect(":memory:")) as temporary:
        if reviewed_triggers:
            # Schema-only stand-in for validating the exact new guard. This
            # existing table is never created or changed in the live database.
            temporary.execute("CREATE TABLE payment_refunds (order_id TEXT, status TEXT)")
        existing = schema_rows(temporary)
        for statement in statements:
            table = re.match(r"CREATE TABLE (`[a-z][a-z0-9_]*`|[a-z][a-z0-9_]*)\s*\(", statement)
            index = re.match(r"CREATE (?:UNIQUE )?INDEX (?:`[a-z][a-z0-9_]*`|[a-z][a-z0-9_]*) ON (`[a-z][a-z0-9_]*`|[a-z][a-z0-9_]*)\s*\(", statement)
            trigger = re.match(r"CREATE TRIGGER (`[a-z][a-z0-9_]*`|[a-z][a-z0-9_]*)\s+BEFORE INSERT ON (`[a-z][a-z0-9_]*`|[a-z][a-z0-9_]*)(?=\s|$)", statement)
            require(bool(table or index or trigger), "Only reviewed additive schema creation is permitted.")
            if trigger:
                name, target = (part.strip("`") for part in trigger.groups())
                require(reviewed_triggers.get(name) == target,
                        "Migration contains an unreviewed existing-table trigger.")
                triggers.append(name)
            else:
                name = (table or index).group(1).strip("`")
                require(name in specification["tables"], "Migration targets an unreviewed table.")
                if table:
                    tables.append(name)
            temporary.execute(statement)
        rows = [row for row in schema_rows(temporary) if row not in existing]
    require(sorted(tables) == sorted(specification["tables"])
            and sorted(triggers) == sorted(reviewed_triggers)
            and schema_digest(rows) == specification["schemaSha256"],
            "Migration schema differs from the reviewed additive schema.")
    return statements, rows


def migration_plan(changes):
    definitions = REVIEWED_MIGRATIONS | TABLE_PAYMENT_MIGRATIONS | STAFF_HOST_MIGRATIONS | OPENING_RSVP_MIGRATIONS | OWNER_HOST_LINK_MIGRATIONS
    return [dict(path=name, **copy.deepcopy(definitions[name]))
            for name in sorted(set(changes) & definitions.keys())]


def verify_table_payment_archive(archive, members):
    for specification in migration_plan(TABLE_PAYMENT_MIGRATIONS):
        item = members.get('migrations/' + PurePosixPath(specification['path']).name)
        require(item is not None and item.isfile() and item.mode == 0o644 and 0 < item.size <= 65536,
                'Runtime archive is missing a safe reviewed table payment migration.')
        with archive.extractfile(item) as stream:
            reviewed_migration(stream.read(), specification)


def reviewed_table_payment_migration(raw, specification):
    path = specification["path"]
    expected = dict(path=path, **TABLE_PAYMENT_MIGRATIONS[path])
    require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
            and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
            "Table payment migration differs from exact reviewed bytes.")
    # Split the pinned migration only. In particular, do not teach the generic
    # parser to accept these trigger operations or targets.
    statements, pending = [], ""
    for character in raw.decode("utf-8"):
        pending += character
        if character == ";" and sqlite3.complete_statement(pending):
            statements.append(pending)
            pending = ""
    inventory = {("table", name, name) for name in expected["tables"]}
    inventory.update(("index", name, target) for name, target in expected["indexes"].items())
    inventory.update(("trigger", name, target) for name, target in expected["triggers"].items())
    require(not pending.strip() and len(statements) == len(inventory),
            "Table payment migration has an unexpected statement inventory.")
    with closing(sqlite3.connect(":memory:")) as temporary:
        # Schema-only stand-ins. The actual existing tables are verified in the
        # database transaction before any DDL runs.
        temporary.execute("CREATE TABLE installment_charges (id TEXT PRIMARY KEY, state TEXT)")
        if "provider_operation_records" in expected["prerequisites"]:
            temporary.execute("CREATE TABLE provider_operation_records "
                              "(id TEXT PRIMARY KEY, provider TEXT, kind TEXT, case_reference TEXT)")
        before = schema_rows(temporary)
        for statement in statements:
            temporary.execute(statement)
        after = schema_rows(temporary)
        rows = [row for row in after if row not in before]
    require(all(row in after for row in before) and len(rows) == len(inventory)
            and {row[:3] for row in rows} == inventory and schema_digest(rows) == expected["schemaSha256"],
            "Table payment migration schema differs from the exact reviewed schema.")
    return statements, rows


def reviewed_migration(raw, specification):
    if specification.get("path") == OWNER_HOST_LINK_PATH:
        expected = dict(path=OWNER_HOST_LINK_PATH, **OWNER_HOST_LINK_MIGRATIONS[OWNER_HOST_LINK_PATH])
        require(specification == expected and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Owner host link migration differs from exact reviewed bytes.")
        statements, _ = additive_statements(raw, specification)
        # Only this new VPS table receives the canonical handover guards.
        for operation in ("insert", "update", "delete"):
            statements.append(f'''CREATE TRIGGER "_bct_guard_room_host_links_{operation}" BEFORE {operation.upper()} ON "room_host_links" WHEN (SELECT frozen FROM _bct_handover_state WHERE id=1)=1 BEGIN SELECT RAISE(ABORT,'Source writer is paused for verified handover'); END''')
        with closing(sqlite3.connect(":memory:")) as temporary:
            for statement in statements:
                temporary.execute(statement)
            rows = schema_rows(temporary)
        require(schema_digest(rows) == '76e505e8175af833c7cec03ae27c707f555a34044aee45d5bfc6e48d528568b9', "Unexpected guarded Room host link schema.")
        return statements, rows
    if specification.get("path") in TABLE_PAYMENT_MIGRATIONS:
        return reviewed_table_payment_migration(raw, specification)
    if specification.get("path") in INSTALLMENT_MIGRATIONS:
        expected = dict(path=specification["path"], **REVIEWED_MIGRATIONS[specification["path"]])
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Installment migration differs from exact reviewed bytes.")
        # Exact immutable additive SQL only; generic trigger grammar is unchanged.
        statements, pending = [], ""
        for character in raw.decode("utf-8"):
            pending += character
            if character == ";" and sqlite3.complete_statement(pending):
                statements.append(pending); pending = ""
        require(not pending.strip() and statements, "Incomplete installment migration.")
        with closing(sqlite3.connect(":memory:")) as temporary:
            for statement in statements:
                temporary.execute(statement)
            rows = schema_rows(temporary)
        require(schema_digest(rows) == expected["schemaSha256"]
                and sorted(row[1] for row in rows if row[0] == "table") == sorted(expected["tables"]),
                "Installment additive schema differs.")
        return statements, rows

    if specification.get("path") == HOST_BRAND_IDENTITY_PATH:
        # A single byte-pinned ALTER/UPDATE exception, not a new SQL grammar.
        expected = dict(path=HOST_BRAND_IDENTITY_PATH, **REVIEWED_MIGRATIONS[HOST_BRAND_IDENTITY_PATH])
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Host brand migration differs from the exact reviewed source.")
        statements, pending = [], ""
        for character in raw.decode("utf-8"):
            pending += character
            if character == ";" and sqlite3.complete_statement(pending):
                statements.append(pending)
                pending = ""
        require(not pending.strip() and len(statements) == 3,
                "Host brand migration has an unexpected statement inventory.")
        return statements, []
    if specification.get("path") in (*WORKSPACE_SCHEMA_PATHS, *STAFF_HOST_MIGRATIONS, *OPENING_RSVP_MIGRATIONS):
        # Only these immutable statements may alter an existing table or replace
        # triggers. This is not an extension of the additive SQL grammar.
        path = specification["path"]
        expected = dict(path=path, **(OPENING_RSVP_MIGRATIONS.get(path) or STAFF_HOST_MIGRATIONS.get(path) or REVIEWED_MIGRATIONS[path]))
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Workspace schema migration differs from the exact reviewed source.")
        statements, pending = [], ""
        for character in raw.decode("utf-8"):
            pending += character
            if character == ";" and sqlite3.complete_statement(pending):
                statements.append(pending)
                pending = ""
        require(not pending.strip() and len(statements) == expected.get("statementCount", 2 if path == RECOVERABLE_ARCHIVE_PATH else 4),
                "Workspace schema migration has an unexpected statement inventory.")
        return statements, []
    if specification.get("path") == HOST_RSVP_PUSH_PATH:
        # One byte-pinned additive migration only. Never broaden the generic
        # grammar to accept arbitrary triggers on existing registration tables.
        expected = dict(path=HOST_RSVP_PUSH_PATH, **REVIEWED_MIGRATIONS[HOST_RSVP_PUSH_PATH])
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Host RSVP push migration differs from the exact reviewed source.")
        statements, pending = [], ""
        for character in raw.decode("utf-8"):
            pending += character
            if character == ";" and sqlite3.complete_statement(pending):
                statements.append(pending)
                pending = ""
        require(not pending.strip() and len(statements) == 7,
                "Host RSVP push migration has an unexpected statement inventory.")
        with closing(sqlite3.connect(":memory:")) as temporary:
            # Schema-only stand-in; never created/changed in the live database.
            temporary.execute("CREATE TABLE event_registrations(id TEXT, event_slug TEXT, kind TEXT, status TEXT)")
            before = schema_rows(temporary)
            for statement in statements:
                temporary.execute(statement)
            rows = [row for row in schema_rows(temporary) if row not in before]
        require(len(rows) == 7 and schema_digest(rows) == expected["schemaSha256"]
                and {row[1] for row in rows if row[0] == "table"} == set(expected["tables"])
                and {row[1]: row[2] for row in rows if row[0] == "trigger"} == expected["triggers"],
                "Host RSVP push schema differs from the exact reviewed source.")
        return statements, rows
    if specification.get("kind") == "pink-edition-confirmed":
        expected = dict(path=PINK_EDITION_PATH, **REVIEWED_MIGRATIONS[PINK_EDITION_PATH])
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Pink Edition migration differs from the exact reviewed source.")
        return [], []
    if specification.get("path") == STAFF_OWNER_GUARD_PATH:
        # Only this exact additive UPDATE guard is permitted. Do not broaden the
        # general migration grammar or permit arbitrary existing-table triggers.
        expected = dict(path=STAFF_OWNER_GUARD_PATH, **REVIEWED_MIGRATIONS[STAFF_OWNER_GUARD_PATH])
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Staff owner guard differs from the exact reviewed source.")
        with closing(sqlite3.connect(":memory:")) as temporary:
            temporary.execute("CREATE TABLE staff_accounts (id TEXT PRIMARY KEY, role TEXT, status TEXT)")
            before = schema_rows(temporary)
            temporary.execute(raw.decode("utf-8"))
            rows = [row for row in schema_rows(temporary) if row not in before]
        require(len(rows) == 1 and rows[0][0] == "trigger"
                and rows[0][1] == "staff_last_active_owner_update_guard"
                and schema_digest(rows) == expected["schemaSha256"],
                "Staff owner guard schema differs from reviewed source.")
        return [raw.decode("utf-8")], rows
    if specification.get("kind") == "kofi-bills-public-verification":
        expected = dict(path=HOST_VERIFICATION_PATH, **REVIEWED_MIGRATIONS[HOST_VERIFICATION_PATH])
        require(specification == expected and hashlib.sha256(raw).hexdigest() == expected["sha256"]
                and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == expected["blob"],
                "Host verification migration differs from the exact reviewed source.")
        return [], []
    require("kind" not in specification, "Unreviewed data migration kind.")
    return additive_statements(raw, specification)


def host_writer_state(connection):
    """Recognize the exact preserved handover guards; reject drift or a freeze."""
    require(connection.in_transaction, "Host writer checks require the migration transaction.")
    guards = connection.execute("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='hosts'").fetchall()
    require(len(guards) == len(HOST_WRITER_GUARDS)
            and {name for name, _ in guards} == set(HOST_WRITER_GUARDS)
            and all(isinstance(sql, str) and hashlib.sha256(sql.encode()).hexdigest() == HOST_WRITER_GUARDS[name]
                    for name, sql in guards)
            and not connection.execute("SELECT 1 FROM sqlite_temp_schema WHERE type='trigger' AND tbl_name='hosts'").fetchall(),
            "Host correction refuses unknown, missing or altered hosts triggers.")
    control = connection.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='_bct_handover_state'").fetchall()
    require(len(control) == 1 and isinstance(control[0][0], str)
            and hashlib.sha256(control[0][0].encode()).hexdigest() == HOST_WRITER_CONTROL_SCHEMA,
            "Host correction requires the exact handover control schema.")
    state = connection.execute("SELECT id,frozen,transfer_id FROM _bct_handover_state ORDER BY id").fetchall()
    require(len(state) == 1 and state[0][0] == 1 and state[0][1] == 0 and isinstance(state[0][2], str),
            "Host correction requires one existing unfrozen handover control row.")
    return state


def correct_host_verification(connection, raw):
    """One display-only correction under BEGIN IMMEDIATE, never a general DML runner."""
    require(connection.in_transaction, "Host correction requires the migration transaction.")
    definition = connection.execute("SELECT type,sql FROM sqlite_schema WHERE name='hosts'").fetchall()
    require(len(definition) == 1 and definition[0][0] == "table"
            and re.match(r"CREATE TABLE\s", definition[0][1], re.I),
            "Host correction requires the existing ordinary hosts table.")
    writer_before = host_writer_state(connection)
    columns = connection.execute("PRAGMA table_xinfo(hosts)").fetchall()
    require(all(column[6] == 0 for column in columns), "Host correction refuses hidden or generated columns.")
    columns = [column[1] for column in columns]
    require({"id", "slug", "verification_status", "updated_at"} <= set(columns),
            "Host correction columns are missing.")
    before_schema = schema_rows(connection)
    before = connection.execute("SELECT * FROM hosts ORDER BY id").fetchall()
    identity, slug, status, updated = (columns.index(name) for name in
                                       ("id", "slug", "verification_status", "updated_at"))
    targets = [index for index, row in enumerate(before)
               if row[identity] == "host:kofi-bills" or row[slug] == "kofi-bills"]
    require(len(targets) == 1 and before[targets[0]][identity] == "host:kofi-bills"
            and before[targets[0]][slug] == "kofi-bills",
            "Exact existing Kofi Bills host identity is missing or ambiguous.")
    target = targets[0]
    previous = before[target][status]
    require(previous in ("reviewed", "verified"), "Unexpected Kofi Bills verification baseline.")
    expected = list(before)
    changed = previous == "reviewed"
    if changed:
        earliest = connection.execute("SELECT CURRENT_TIMESTAMP").fetchone()[0]
        changes = connection.total_changes
        def authorize(action, table, column, database, origin):
            if action == sqlite3.SQLITE_UPDATE:
                allowed = (database == "main" and table == "hosts"
                           and column in ("verification_status", "updated_at") and origin is None)
            else:
                allowed = action in (sqlite3.SQLITE_READ, sqlite3.SQLITE_SELECT) or (
                    action == sqlite3.SQLITE_FUNCTION and (
                        (column == "current_timestamp" and origin is None)
                        or (column == "raise" and origin == "_bct_guard_hosts_update")))
            return sqlite3.SQLITE_OK if allowed else sqlite3.SQLITE_DENY
        connection.set_authorizer(authorize)
        try:
            cursor = connection.execute(raw.decode("utf-8"))
        finally:
            connection.set_authorizer(None)
        require(cursor.rowcount == 1 and connection.total_changes - changes == 1,
                "Host correction did not change exactly one row.")
        latest = connection.execute("SELECT CURRENT_TIMESTAMP").fetchone()[0]
    after = connection.execute("SELECT * FROM hosts ORDER BY id").fetchall()
    if changed:
        require(len(after) == len(before), "Host correction changed the host row count.")
        timestamp = after[target][updated]
        require(isinstance(timestamp, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", timestamp)
                and earliest <= timestamp <= latest, "Host correction timestamp is unexpected.")
        row = list(expected[target])
        row[status], row[updated] = "verified", timestamp
        expected[target] = tuple(row)
    require(after == expected and schema_rows(connection) == before_schema,
            "Host correction changed unrelated host values or database schema.")
    require(host_writer_state(connection) == writer_before,
            "Host correction changed preserved handover control values.")
    return {"hostId": "host:kofi-bills", "changed": changed,
            "beforeStatus": previous, "afterStatus": "verified", "preservedOnCodeRollback": True}


PINK_EDITION_BUSINESS_TRIGGERS = {
    "curated_event_records": {
        "apple_wallet_event_refresh": "54e57e889240610c7e7bd466235cb92581a5c6551dc2f0b0b6dd709a16cd550f",
        "curated_events_verify_insert": "54aa368c97db09e17c5480c477cf23ef903e0dcf6bcc34bad5f0ba582d8892ad",
        "curated_events_verify_update": "211f00db14c4bb69da57d79a699cfca64e07b30adc8eb2e4e70ddfb6b4555eec",
        "operations_cancelled_event_guard": "af63b8b295ebc210a1355ca97cec102ecb40a38a311b34df74ce8f42d36346a9",
        "removed_event_stays_removed": "1ac7d479203de4aad271d6660201d30c9a37c8dfd08acb78dd47f1995d12b015",
    },
    "party_submissions": {
        "owner_event_draft_submitted": "4e39fb52c9075f383c44c056de69d50f28cd6a117109ff902607a48d66dfb31f",
        "owner_event_review_created": "e913c5bb74a74040995b7291c6c7960da3965e0b9083d3a693426efaaefddc1b",
    },
}


def confirm_pink_edition(connection, raw):
    """Apply only the owner's exact event update, preserving other rows and fields."""
    require(connection.in_transaction, "Event correction requires the migration transaction.")
    slug = "sun-chasers-labadi"
    allowed = {
        "curated_event_records": {"starts_at", "ends_at", "schedule_status", "schedule_label", "sales_open_at", "sales_close_at", "image_url", "venue", "area", "lineup", "curation_note", "updated_at"},
        "event_registration_settings": {"accepting", "allow_undated_rsvp", "updated_at"},
        "party_submissions": {"starts_at", "ends_at", "venue_name", "area", "lineup", "updated_at"},
        "event_updates": {"title", "body", "published_by"},
    }
    control = connection.execute("SELECT id,frozen,transfer_id FROM _bct_handover_state ORDER BY id").fetchall()
    require(len(control) == 1 and control[0][0:2] == (1, 0), "Event correction requires the active VPS writer.")
    control_schema = connection.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='_bct_handover_state'").fetchone()
    require(control_schema and hashlib.sha256(control_schema[0].encode()).hexdigest() == HOST_WRITER_CONTROL_SCHEMA,
            "Event correction requires the exact handover control schema.")
    before_schema = schema_rows(connection)
    snapshots = {}
    # Preserve the exact existing wallet refresh, including its writer guards.
    # Only target passes may receive a new tag/timestamp; other wallet data is
    # checked byte-for-value below. The clock advances once only when needed.
    wallet = {"apple_wallet_passes": "id", "apple_wallet_update_clock": "id"}
    for table in (*allowed, *wallet):
        columns = connection.execute('PRAGMA table_xinfo("' + table + '")').fetchall()
        require(columns and all(column[6] == 0 for column in columns), "Event correction requires ordinary existing tables.")
        columns = [column[1] for column in columns]
        key = "event_slug" if table == "event_registration_settings" else "id"
        rows = connection.execute('SELECT * FROM "' + table + '" ORDER BY "' + key + '"').fetchall()
        snapshots[table] = (columns, key, rows)
        guards = connection.execute("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=?", (table,)).fetchall()
        expected = dict(PINK_EDITION_BUSINESS_TRIGGERS.get(table, {}))
        for operation in ("insert", "update", "delete"):
            name = "_bct_guard_" + table + "_" + operation
            sql = ('CREATE TRIGGER "' + name + '" BEFORE ' + operation.upper() + ' ON "' + table
                   + '" WHEN (SELECT frozen FROM _bct_handover_state WHERE id=1)=1 BEGIN SELECT RAISE(ABORT,\'Source writer is paused for verified handover\'); END')
            expected[name] = hashlib.sha256(sql.encode()).hexdigest()
        observed = {name: hashlib.sha256(sql.encode()).hexdigest() for name, sql in guards}
        require(observed == expected, "Event correction refuses missing or unknown writer guards or business triggers.")
    wallet_columns, _, wallet_rows = snapshots["apple_wallet_passes"]
    target_passes = sum(row[wallet_columns.index("event_slug")] == slug for row in wallet_rows)
    clock_columns, _, clock_rows = snapshots["apple_wallet_update_clock"]
    require(len(clock_rows) == 1 and clock_rows[0][clock_columns.index("id")] == 1,
            "Event correction requires the single wallet update clock.")
    clock = clock_rows[0][clock_columns.index("value")]
    require(type(clock) is int and 1 <= clock < 9223372036854775807,
            "Event correction requires a valid wallet update clock.")
    expected_clock = clock + int(target_passes > 0)
    wallet_time_before = connection.execute("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')").fetchone()[0]
    columns, _, events = snapshots["curated_event_records"]
    targets = [dict(zip(columns, row)) for row in events if row[columns.index("slug")] == slug]
    require(len(targets) == 1 and targets[0]["status"] == "published" and targets[0]["removed_at"] is None,
            "Exact published Pink Edition event is missing or ambiguous.")
    require(connection.execute("SELECT mode FROM event_registration_settings WHERE event_slug=?", (slug,)).fetchall() == [("rsvp",)],
            "Event correction requires the existing RSVP mode.")
    identities = {"curated_event_records": targets[0]["id"], "event_registration_settings": slug,
                  "party_submissions": targets[0]["submission_id"], "event_updates": "update:" + slug + ":preview"}
    def authorize(action, table, column, database, origin):
        if action == sqlite3.SQLITE_UPDATE:
            permitted = database == "main" and (
                (table in allowed and column in allowed[table] and origin is None)
                or (origin == "apple_wallet_event_refresh" and (
                    (table == "apple_wallet_update_clock" and column == "value")
                    or (table == "apple_wallet_passes" and column in {"update_tag", "updated_at"}))))
        else:
            permitted = action in (sqlite3.SQLITE_READ, sqlite3.SQLITE_SELECT) or (
                action == sqlite3.SQLITE_FUNCTION and ((column == "current_timestamp" and origin is None)
                or (column == "strftime" and origin == "apple_wallet_event_refresh")
                or (column == "raise" and origin in (
                    {"_bct_guard_" + name + "_update" for name in (*allowed, *wallet)}
                    | {"removed_event_stays_removed"}))))
        return sqlite3.SQLITE_OK if permitted else sqlite3.SQLITE_DENY
    connection.set_authorizer(authorize)
    try:
        # execute each fixed statement without executescript's implicit COMMIT.
        for statement in raw.decode("utf-8").split("--> statement-breakpoint"):
            connection.execute(statement)
    finally:
        connection.set_authorizer(None)
    wallet_time_after = connection.execute("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')").fetchone()[0]
    for table, (columns, key, before) in snapshots.items():
        after = connection.execute('SELECT * FROM "' + table + '" ORDER BY "' + key + '"').fetchall()
        require(len(before) == len(after), "Event correction changed a row count.")
        for old, new in zip(before, after):
            if table in wallet:
                for index, column in enumerate(columns):
                    if table == "apple_wallet_update_clock" and column == "value":
                        valid = new[index] == expected_clock
                    elif table == "apple_wallet_passes" and old[columns.index("event_slug")] == slug and column == "update_tag":
                        valid = new[index] == expected_clock
                    elif table == "apple_wallet_passes" and old[columns.index("event_slug")] == slug and column == "updated_at":
                        valid = isinstance(new[index], str) and wallet_time_before <= new[index] <= wallet_time_after
                    else:
                        valid = old[index] == new[index]
                    require(valid, "Event correction changed wallet data outside its reviewed refresh.")
                continue
            target = old[columns.index(key)] == identities[table]
            for index, column in enumerate(columns):
                require(old[index] == new[index] or (target and column in allowed[table]),
                        "Event correction changed unrelated data.")
    require(schema_rows(connection) == before_schema
            and connection.execute("SELECT id,frozen,transfer_id FROM _bct_handover_state ORDER BY id").fetchall() == control,
            "Event correction changed schema or writer state.")
    return {"eventSlug": slug, "preservedOnCodeRollback": True}


def workspace_writer_state(connection, table):
    """Recognize the active original handover writer without editing its guards."""
    control = connection.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='_bct_handover_state'").fetchone()
    require(control and hashlib.sha256(control[0].encode()).hexdigest() == HOST_WRITER_CONTROL_SCHEMA,
            "Workspace schema migration requires the exact handover control schema.")
    state = connection.execute("SELECT id,frozen,transfer_id FROM _bct_handover_state ORDER BY id").fetchall()
    require(len(state) == 1 and state[0][:2] == (1, 0),
            "Workspace schema migration requires the active VPS writer.")
    expected = {}
    for operation in ("insert", "update", "delete"):
        name = "_bct_guard_" + table + "_" + operation
        expected[name] = ('CREATE TRIGGER "' + name + '" BEFORE ' + operation.upper() + ' ON "' + table
                          + '" WHEN (SELECT frozen FROM _bct_handover_state WHERE id=1)=1 BEGIN SELECT RAISE(ABORT,\'Source writer is paused for verified handover\'); END')
    guards = connection.execute("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=?", (table,)).fetchall()
    require({name: sql for name, sql in guards if name.startswith("_bct_guard_")} == expected
            and not connection.execute("SELECT 1 FROM sqlite_temp_schema WHERE type='trigger' AND tbl_name=?", (table,)).fetchall(),
            "Workspace schema migration refuses missing or drifted writer guards.")
    return state


def apply_workspace_schema(connection, specification, statements):
    """Perform one exact old-to-new schema transition, never a data correction."""
    require(connection.in_transaction, "Workspace schema changes require the migration transaction.")
    path = specification["path"]
    archive = path == RECOVERABLE_ARCHIVE_PATH
    table = "curated_event_records" if archive else "event_registrations"
    def writer_state():
        return [workspace_writer_state(connection, name) for name in specification.get("writers", [table])]
    writer = writer_state()
    before = schema_rows(connection)
    names = specification["objects"]
    if path == OWNER_NOTIFICATIONS_PATH:
        require(schema_digest([row for row in before if row[1] in OWNER_NOTIFICATION_PREREQUISITES])
                == OWNER_NOTIFICATION_PREREQUISITES_SHA256,
                "Owner notification prerequisites differ from the exact reviewed schema.")
    observed = schema_digest([row for row in before if row[1] in names])
    require(observed in (specification["beforeSchemaSha256"], specification["schemaSha256"]),
            "Workspace schema is partial or differs from the exact reviewed old/new state.")
    if observed == specification["schemaSha256"]:
        return False  # Preserve populated settings, archive fields, devices and deliveries.
    if path == OPENING_RSVP_PATH:
        return apply_opening_rsvp_schema(connection, specification, statements, before, writer)
    changes = connection.total_changes
    for statement in statements:
        connection.execute(statement)
    after = schema_rows(connection)
    require(schema_digest([row for row in after if row[1] in names]) == specification["schemaSha256"]
            and [row for row in after if row[1] not in names] == [row for row in before if row[1] not in names]
            and connection.total_changes == changes
            and writer_state() == writer,
            "Workspace schema migration changed unreviewed schema, rows or writer state.")
    if archive:
        require(connection.execute("SELECT 1 FROM curated_event_records WHERE archived_at IS NOT NULL LIMIT 1").fetchone() is None,
                "Archive migration must not backfill existing events.")
    return True


def apply_opening_rsvp_schema(connection, specification, statements, before_schema, writer):
    """Apply only the reviewed column addition and existing Shuko-equivalent default."""
    require(connection.in_transaction and len(statements) == 2,
            'Opening RSVP requires its exact two-statement transaction.')
    table = 'event_registration_settings'
    before = connection.execute('SELECT * FROM event_registration_settings ORDER BY event_slug').fetchall()
    changes = connection.total_changes
    connection.execute(statements[0])
    after_schema = schema_rows(connection)
    names = specification['objects']
    require(schema_digest([row for row in after_schema if row[1] in names]) == specification['schemaSha256']
            and [row for row in after_schema if row[1] not in names] ==
                [row for row in before_schema if row[1] not in names]
            and connection.total_changes == changes,
            'Opening RSVP altered unreviewed schema or data.')
    def authorize(action, target, column, database, origin):
        if action == sqlite3.SQLITE_UPDATE:
            allowed = database == 'main' and target == table and column == 'free_then_paid_limit' and origin is None
        else:
            allowed = action in (sqlite3.SQLITE_READ, sqlite3.SQLITE_SELECT) or (
                action == sqlite3.SQLITE_FUNCTION and column == 'raise' and origin == '_bct_guard_event_registration_settings_update')
        return sqlite3.SQLITE_OK if allowed else sqlite3.SQLITE_DENY
    connection.set_authorizer(authorize)
    try:
        cursor = connection.execute(statements[1])
    finally:
        connection.set_authorizer(None)
    count = sum(row[0] == 'shuko-clubhouse-2000s-night' for row in before)
    require(cursor.rowcount == count and connection.total_changes - changes == count
            and connection.execute('SELECT * FROM event_registration_settings ORDER BY event_slug').fetchall() ==
                [row + (50 if row[0] == 'shuko-clubhouse-2000s-night' else 0,) for row in before]
            and schema_rows(connection) == after_schema
            and [workspace_writer_state(connection, table)] == writer,
            'Opening RSVP changed unrelated values or writer state.')
    return True


def apply_host_brand_identity(connection, specification, statements):
    """Add only the reviewed nullable fields and brand the exact existing host."""
    require(connection.in_transaction, "Host brand changes require the migration transaction.")
    require(len(statements) == 3, "Host brand migration requires exactly three reviewed statements.")
    writer = host_writer_state(connection)
    before_schema = schema_rows(connection)
    observed = schema_digest([row for row in before_schema if row[1] == "hosts"])
    require(observed in (specification["beforeSchemaSha256"], specification["schemaSha256"]),
            "Host brand schema is partial or differs from the exact reviewed old/new state.")
    columns = [row[1] for row in connection.execute("PRAGMA table_xinfo(hosts)")]
    before = connection.execute("SELECT * FROM hosts ORDER BY id").fetchall()
    identity, slug, updated = (columns.index(name) for name in ("id", "slug", "updated_at"))
    targets = [index for index, row in enumerate(before)
               if row[identity] == "host:kofi-bills" or row[slug] == "kofi-bills"]
    require(len(targets) == 1 and before[targets[0]][identity] == "host:kofi-bills"
            and before[targets[0]][slug] == "kofi-bills",
            "Exact existing Kofi Bills host identity is missing or ambiguous.")
    target = targets[0]
    brand = ("The Yorke Way", "/hosts/the-yorke-way.svg")
    changed = observed == specification["beforeSchemaSha256"]
    if not changed:
        require(tuple(before[target][columns.index(name)] for name in ("brand_name", "brand_logo_url")) == brand,
                "Host brand values are partial or differ from the exact reviewed replay state.")
        return {"hostId": "host:kofi-bills", "changed": False, "preservedOnCodeRollback": True}
    changes = connection.total_changes
    for statement in statements[:2]:
        connection.execute(statement)
    after_schema = schema_rows(connection)
    require(schema_digest([row for row in after_schema if row[1] == "hosts"]) == specification["schemaSha256"]
            and [row for row in after_schema if row[1] != "hosts"]
                == [row for row in before_schema if row[1] != "hosts"]
            and connection.total_changes == changes,
            "Host brand schema change modified unreviewed schema or rows.")
    earliest = connection.execute("SELECT CURRENT_TIMESTAMP").fetchone()[0]
    def authorize(action, table, column, database, origin):
        if action == sqlite3.SQLITE_UPDATE:
            allowed = (database == "main" and table == "hosts" and origin is None
                       and column in ("brand_name", "brand_logo_url", "updated_at"))
        else:
            allowed = action in (sqlite3.SQLITE_READ, sqlite3.SQLITE_SELECT) or (
                action == sqlite3.SQLITE_FUNCTION and (
                    (column == "current_timestamp" and origin is None)
                    or (column == "raise" and origin == "_bct_guard_hosts_update")))
        return sqlite3.SQLITE_OK if allowed else sqlite3.SQLITE_DENY
    connection.set_authorizer(authorize)
    try:
        cursor = connection.execute(statements[2])
    finally:
        connection.set_authorizer(None)
    require(cursor.rowcount == 1 and connection.total_changes - changes == 1,
            "Host brand correction did not change exactly one row.")
    latest = connection.execute("SELECT CURRENT_TIMESTAMP").fetchone()[0]
    after = connection.execute("SELECT * FROM hosts ORDER BY id").fetchall()
    require(len(after) == len(before), "Host brand correction changed the host row count.")
    timestamp = after[target][updated]
    require(isinstance(timestamp, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", timestamp)
            and earliest <= timestamp <= latest, "Host brand correction timestamp is unexpected.")
    expected = [row + (None, None) for row in before]
    row = list(expected[target])
    row[updated], row[-2], row[-1] = timestamp, *brand
    expected[target] = tuple(row)
    require(after == expected and schema_rows(connection) == after_schema,
            "Host brand correction changed unrelated host values or database schema.")
    require(host_writer_state(connection) == writer,
            "Host brand correction changed preserved handover control values.")
    return {"hostId": "host:kofi-bills", "changed": True, "preservedOnCodeRollback": True}


def migrate_database(database, staging, migrations):
    """Service-user SQLite transaction. Never restore, replace or delete live data."""
    database, staging = Path(database), Path(staging)
    metadata = database.lstat()
    require(stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1
            and metadata.st_uid == os.geteuid() and stat.S_IMODE(metadata.st_mode) == 0o600,
            "Live database must remain a private service-owned regular file.")
    for suffix in ("-wal", "-shm", "-journal"):
        path = Path(str(database) + suffix)
        if os.path.lexists(path):
            info = path.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and info.st_uid == os.geteuid() and not stat.S_IMODE(info.st_mode) & 0o077,
                    "Unsafe live database sidecar.")
    owner_links = any(spec.get("path") == OWNER_HOST_LINK_PATH for spec, _ in migrations)
    require(not owner_links or len(migrations) == 1, "Owner host link migration must be isolated.")
    reviewed, additions, corrections, transitions = [], [], [], []
    host_brand = None
    table_payment_prerequisites = {}
    for specification, raw in migrations:
        statements, rows = reviewed_migration(raw, specification)
        if specification.get("path") in TABLE_PAYMENT_MIGRATIONS:
            table_payment_prerequisites.update(specification["prerequisites"])
        if specification.get("path") == HOST_BRAND_IDENTITY_PATH:
            require(len(migrations) == 1, "Host brand identity must be the only migration in its release.")
            host_brand = (specification, statements)
            continue
        if specification.get("path") in (*WORKSPACE_SCHEMA_PATHS, *STAFF_HOST_MIGRATIONS, *OPENING_RSVP_MIGRATIONS):
            transitions.append((specification, statements))
            continue
        reviewed.extend(statements)
        additions.extend(rows)
        if specification.get("kind"):
            corrections.append((specification["kind"], raw))
    require(not corrections or len(corrections) == len(migrations) == 1,
            "The exact host correction must be the only migration in its release.")
    paths = [specification["path"] for specification, _ in transitions]
    if OPENING_RSVP_MIGRATIONS.keys() & set(paths):
        require(paths == [OPENING_RSVP_PATH] and len(migrations) == 1,
                'Opening RSVP migration must be isolated.')
    if STAFF_HOST_MIGRATIONS.keys() & set(paths):
        require(paths == sorted(STAFF_HOST_MIGRATIONS),
                "Staff and host schema changes require the complete ordered pair.")
    require(not transitions or (len(transitions) == len(migrations) and paths == sorted(set(paths))),
            "Workspace schema transitions require an isolated, ordered, non-duplicate migration plan.")
    names = [row[1] for row in additions]
    require(len(names) == len(set(names)), "Additive migration objects overlap.")
    staging.mkdir(mode=0o700)
    backup = staging / "before.sqlite"
    fd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    started = time.monotonic()
    def progress(_status, _remaining, _total):
        require(time.monotonic() - started < 120, "Private database backup timed out.")
    with closing(sqlite3.connect(database.as_uri() + "?mode=rw", uri=True, timeout=30)) as connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA synchronous=FULL")
        needed = connection.execute("PRAGMA page_count").fetchone()[0] * connection.execute("PRAGMA page_size").fetchone()[0]
        require(shutil.disk_usage(database.parent).free > needed + 512 * 1024 * 1024,
                "Insufficient free space for a private migration backup.")
        with closing(sqlite3.connect(backup.as_uri() + "?mode=rw", uri=True)) as saved:
            connection.backup(saved, pages=256, progress=progress, sleep=0.1)
            require(saved.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
                    and saved.execute("PRAGMA foreign_key_check").fetchall() == [],
                    "Private migration backup failed integrity verification.")
        with backup.open("rb") as stream:
            os.fsync(stream.fileno())
        write_json(staging / "result.json", {"phase": "backed-up", "backupSha256": digest_file(backup)})
        connection.execute("BEGIN IMMEDIATE")
        before = schema_rows(connection)
        if owner_links:
            writer = workspace_writer_state(connection, "hosts")
            require(all(row[1] in names for row in before if row[2] == "room_host_links"),
                    "Unreviewed Room host link object.")
        if table_payment_prerequisites:
            tables = {name: sql for kind, name, _, sql in before if kind == "table"}
            for name, digest in table_payment_prerequisites.items():
                sql = tables.get(name)
                require(isinstance(sql, str) and hashlib.sha256(sql.encode()).hexdigest() == digest,
                        "Table payment migration prerequisite differs from reviewed schema: " + name)
        present = [row for row in before if row[1] in names]
        # Reapplication is a no-op only when every reviewed object matches exactly.
        require(not present or sorted(present) == sorted(additions),
                "Existing additive schema is partial or differs from reviewed source.")
        if not present:
            for statement in reviewed:
                connection.execute(statement)
        correction = None
        if corrections:
            kind, raw = corrections[0]
            correction = (confirm_pink_edition(connection, raw) if kind == "pink-edition-confirmed"
                          else correct_host_verification(connection, raw))
        transitioned = [apply_workspace_schema(connection, specification, statements)
                        for specification, statements in transitions]
        brand_result = apply_host_brand_identity(connection, *host_brand) if host_brand else None
        if owner_links:
            require(workspace_writer_state(connection, "room_host_links") == writer,
                    "Room host link handover state changed.")
        after = schema_rows(connection)
        transition_names = {name for specification, _ in transitions for name in specification["objects"]}
        if host_brand:
            transition_names.add("hosts")
        require(sorted(row for row in after if row[1] in names) == sorted(additions)
                and [row for row in after if row[1] not in names and row[1] not in transition_names]
                    == [row for row in before if row[1] not in names and row[1] not in transition_names],
                "An existing database schema changed during additive migration.")
        require(connection.execute("PRAGMA foreign_key_check").fetchall() == [],
                "Additive migration failed foreign-key verification.")
        connection.commit()
    result = {"phase": "verified", "backupSha256": digest_file(backup),
              "schemaSha256": schema_digest(sorted(additions + [row for row in after if row[1] in transition_names])),
              "created": any(transitioned) or bool(brand_result and brand_result["changed"])
                         or (bool(additions) and not bool(present)), "tablesPreservedOnRollback": True,
              "migrations": [specification for specification, _ in migrations]}
    if correction is not None:
        result["publicEventCorrection" if corrections[0][0] == "pink-edition-confirmed" else "publicHostCorrection"] = correction
    if brand_result is not None:
        result["publicHostBrand"] = brand_result
    write_json(staging / "result.json", result)
    return result


class NoRouteRedirect(urllib.request.HTTPRedirectHandler):
    """Health and the selected public/privacy probes must answer directly."""
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise ReleaseError("Unexpected health/route redirect.")


class System:
    """Small host boundary so rollback behavior can be tested without a host."""
    def run(self, *args):
        return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=90).strip()

    def property(self, name):
        return self.run("systemctl", "show", SERVICE, "--property=" + name, "--value")

    def retention_state(self):
        """Fixed loaded units only; no raw metadata escapes a rejected proof."""
        common = "Id,LoadState,FragmentPath,SourcePath,DropInPaths,NeedDaemonReload,Transient"
        service = "becore-tickets-retention.service"
        specifications = {
            service: common + ",Type,ExecStart,ExecStartPre,ExecStartPost,ExecCondition,ExecStop,ExecStopPost,ExecReload,KillMode,RemainAfterExit,ActiveState,SubState,MainPID,ControlPID",
            "becore-tickets-retention.timer": common + ",Unit",
        }
        result = {}
        for name, properties in specifications.items():
            raw = self.run("systemctl", "show", name, "--no-pager", "--all", "--property=" + properties)
            require(len(raw) <= 16384, "Oversized retention unit metadata.")
            pairs = [line.split("=", 1) for line in raw.splitlines()]
            require(all(len(pair) == 2 for pair in pairs), "Invalid retention unit metadata.")
            values = dict(pairs)
            expected_keys = set(properties.split(","))
            # systemd's special Exec formatter omits empty command arrays even
            # with --all. Only these six documented optional-empty fields may be
            # absent; ExecStart, state/identity fields and unknown keys stay strict.
            optional_empty = ({"ExecStartPre", "ExecStartPost", "ExecCondition", "ExecStop", "ExecStopPost", "ExecReload"}
                              if name == service else set())
            require(len(values) == len(pairs) and set(values) <= expected_keys
                    and expected_keys - set(values) <= optional_empty,
                    "Incomplete retention unit metadata.")
            for key in optional_empty:
                values.setdefault(key, "")
            require(all(values[key] == expected for key, expected in {
                "Id": name, "LoadState": "loaded", "FragmentPath": "/etc/systemd/system/" + name,
                "SourcePath": "", "DropInPaths": "", "NeedDaemonReload": "no", "Transient": "no"}.items()),
                "Retention unit identity is not the exact reviewed installation.")
            result[name] = values
        values = result[service]
        require(all(values[key] == expected for key, expected in {
            "Type": "oneshot", "KillMode": "control-group", "RemainAfterExit": "no",
            "ActiveState": "inactive", "SubState": "dead", "MainPID": "0", "ControlPID": "0"}.items()),
            "Retention cleaner must be inactive with no running process.")
        require(all(values[key] == "" for key in
                    ("ExecStartPre", "ExecStartPost", "ExecCondition", "ExecStop", "ExecStopPost", "ExecReload"))
                and re.fullmatch(r"\{ path=/usr/bin/python3 ; argv\[\]=/usr/bin/python3 /srv/becore-tickets/current/operations/retention\.py ; ignore_errors=no ; [^{}]* \}", values["ExecStart"]),
                "Retention execution differs from the reviewed unit.")
        require(result["becore-tickets-retention.timer"]["Unit"] == service,
                "Retention timer targets an unreviewed service.")
        return result

    def verify_credential_binding(self):
        # LoadCredential is D-Bus a(ss), which systemctl show's generic property
        # printer cannot represent. Inspect the typed value, not unit-file text.
        try:
            value = strict_json(self.run(
                "busctl", "--system", "--timeout=10", "--no-pager", "--json=short",
                "get-property", "org.freedesktop.systemd1",
                "/org/freedesktop/systemd1/unit/becore_2dtickets_2eservice",
                "org.freedesktop.systemd1.Service", "LoadCredential"))
        except (OSError, subprocess.SubprocessError, UnicodeError, ReleaseError) as exc:
            raise ReleaseError("Canonical credential bridge could not be verified.") from exc
        require(value == {"type": "a(ss)", "data": [
            ["runtime.json", "/etc/becore-tickets/runtime.json"]]},
            "Canonical credential bridge binding is unexpected.")

    def verify_database_binding(self):
        pid = self.property("MainPID")
        require(NUMBER.fullmatch(pid), "Tickets service PID missing.")
        entries = (Path("/proc") / pid / "environ").read_bytes().split(b"\0")
        values = [item.split(b"=", 1)[1] for item in entries if item.startswith(b"TICKETS_STATE=")]
        require(values == [b"/var/lib/becore-tickets"],
                "Service is not using the canonical Tickets database directory.")

    def application_gid(self):
        return pwd.getpwnam("becore-tickets").pw_gid

    def restart(self):
        self.run("systemctl", "daemon-reload")
        self.run("systemctl", "restart", SERVICE)

    def request(self, path, public=False):
        base = "https://" + HOST if public else "http://127.0.0.1:3119"
        request = urllib.request.Request(base + path, headers={
            "Host": HOST, "User-Agent": "Mozilla/5.0 (compatible; BeCoreTicketsHealth/1.0)",
            "Cache-Control": "no-cache"})
        try:
            opener = urllib.request.build_opener(NoRouteRedirect())
            response = opener.open(request, timeout=15)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            require(response.geturl() == base + path, "Unexpected health/route redirect.")
            return response.status, response.read(1024 * 1024)

    def verify_seev_webhook(self, secret):
        # The handler returns OK for this authenticated event before reading or
        # writing payments. Test header precedence on loopback without a charge.
        url = "http://127.0.0.1:3119/api/payments/seevplus/webhook"
        body = b'{"event":"release.verification","env":"production","data":{"transaction":{"env":"production"}}}'
        timestamp = str(int(time.time()))
        digest = hmac.new(secret.encode("ascii"), timestamp.encode("ascii") + b"." + body,
                          hashlib.sha256).hexdigest()
        valid = "v1=" + digest
        invalid = "v1=" + ("1" if digest[0] == "0" else "0") + digest[1:]
        headers = {"Host": HOST, "Content-Type": "application/json", "X-Seev-Timestamp": timestamp}
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRouteRedirect())
        for signatures, expected in (({"X-Seev-Signature-Current": invalid, "X-Seev-Signature": valid},
                                      (401, b"Invalid signature")),
                                     ({"X-Seev-Signature-Current": valid}, (200, b"OK")),
                                     ({"X-Seev-Signature": valid}, (200, b"OK"))):
            request = urllib.request.Request(url, data=body, headers={**headers, **signatures})
            try:
                response = opener.open(request, timeout=15)
            except urllib.error.HTTPError as exc:
                response = exc
            with response:
                require(response.geturl() == url and (response.status, response.read(64)) == expected,
                        "No-charge Seev webhook verification failed.")

    def application_uid(self):
        return pwd.getpwnam("becore-tickets").pw_uid

    def verify_effective_config(self, expected):
        pid = self.property("MainPID")
        require(NUMBER.fullmatch(pid), "Tickets service PID missing.")
        environ = Path("/proc") / pid / "environ"
        values = dict(item.split(b"=", 1) for item in environ.read_bytes().split(b"\0") if b"=" in item)
        require(values.get(b"TICKETS_CONFIG") == b"/run/becore-tickets-runtime/runtime.json",
                "Service is not using the preserved private credential bridge.")
        effective = Path("/run/becore-tickets-runtime/runtime.json")
        metadata = effective.lstat()
        require(stat.S_ISREG(metadata.st_mode) and stat.S_IMODE(metadata.st_mode) == 0o600
                and metadata.st_uid == self.application_uid()
                and metadata.st_nlink == 1, "Effective configuration is not private.")
        require(effective.read_bytes() == expected, "Effective configuration differs from canonical configuration.")

    def sleep(self):
        time.sleep(1)


def health(system, revision, public=False):
    status_code, body = system.request("/healthz", public)
    value = strict_json(body)
    require(status_code == 200 and value.get("service") == "becore-tickets"
            and value.get("runtime") == "vps" and value.get("active") is True
            and value.get("revision") == revision, "Unexpected live health identity.")


def ready(system, revision, *, candidate=False):
    for _ in range(30):
        try:
            health(system, revision)
            break
        except Exception:
            system.sleep()
    else:
        raise ReleaseError("Local release readiness failed.")
    health(system, revision, public=True)
    for public in (False, True):
        for route, expected in ROUTES:
            code, body = system.request(route, public)
            require(code == expected, "Route verification failed: " + route)
            if route == "/api/version":
                version = strict_json(body)
                require(version.get("service") == "becore-tickets" and version.get("revision") == revision,
                        "Version route does not identify the active release.")
        if candidate:
            # Deleted routes must answer directly with 404. This is candidate-only:
            # the previous release may still expose its preview during rollback.
            for route in ("/checkout-preview", "/api/payments/preview"):
                code, _ = system.request(route, public)
                require(code == 404, "Retired checkout preview route is still available: " + route)


class AuditReleaseApproval:
    """One durable reservation under the deployment lock, never reusable on retry."""
    ID = "tickets-scanner-session-20261004"
    APPROVED_AT = "2026-10-04T14:50:08Z"
    EXPIRES_AT = "2026-10-05T14:50:08Z"
    EXPECTED_ACTIVE = "d7b1fa5ff01bfb797946dbad3dd47c96cfc9dfd1"
    STATE_NAME = "scanner-session-release-20261004.json"

    def __init__(self, directory, proof, run_id, attempt):
        self.path = directory / self.STATE_NAME
        approval = {"id": self.ID, "approvedAt": self.APPROVED_AT, "expiresAt": self.EXPIRES_AT,
                    "source": proof.get("source"), "sourceTree": proof.get("sourceTree"),
                    "expectedActive": self.EXPECTED_ACTIVE}
        require(SHA.fullmatch(approval["source"] or "")
                and SHA.fullmatch(approval["sourceTree"] or "")
                and proof.get("expectedActive") == self.EXPECTED_ACTIVE
                and proof.get("auditRelease") == approval,
                "Release lacks the exact one-success audit approval.")
        self.binding = {"version": 1, **approval, "runId": run_id, "attempt": attempt}
        self.record = None
        self.persistence_uncertain = False

    @staticmethod
    def now():
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time()))

    def check_window(self):
        now = self.now()
        require(self.APPROVED_AT <= now < self.EXPIRES_AT,
                "The one-success audit approval is outside its UTC window.")
        return now

    def check_directory(self):
        info = self.path.parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
                and stat.S_IMODE(info.st_mode) & 0o022 == 0,
                "Audit approval state requires an owned protected directory.")

    def check_available(self):
        self.check_window()
        self.check_directory()
        # Any existing state, including failed, partial or unrecognized evidence,
        # blocks this approval. Recovery never deletes or resets this file.
        require(not os.path.lexists(self.path),
                "Audit approval already has state; inspect privately before any new approval.")

    def read(self):
        self.check_directory()
        fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600
                    and info.st_size <= 8192, "Unsafe private audit approval state.")
            return strict_json(stream.read(8193))

    def reserve(self):
        self.check_available()
        reserved = {**self.binding, "phase": "reserved", "reservedAt": self.check_window()}
        self.persistence_uncertain = True
        # Exclusive creation leaves blocking evidence even if interrupted mid-write.
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write((json.dumps(reserved, sort_keys=True) + "\n").encode())
            stream.flush()
            os.fsync(stream.fileno())
        directory = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        require(self.read() == reserved, "Audit approval reservation could not be verified.")
        self.record = reserved
        self.persistence_uncertain = False

    def transition(self, phase):
        require(not self.persistence_uncertain and self.record is not None
                and self.record["phase"] == "reserved" and self.read() == self.record,
                "Audit approval reservation drifted or persistence is uncertain.")
        completed = self.check_window() if phase == "consumed" else self.now()
        value = {**self.record, "phase": phase, "completedAt": completed}
        self.persistence_uncertain = True
        write_json(self.path, value)
        require(self.read() == value, "Audit approval completion could not be verified.")
        self.record = value
        self.persistence_uncertain = False

    def consume(self):
        self.transition("consumed")

    def failed(self):
        # A failed write may already have committed consumption. Preserve it as-is.
        if not self.persistence_uncertain and self.record is not None and self.record["phase"] == "reserved":
            self.transition("failed")


class Deployment:
    seev_webhook = False
    vip_presentation = False

    def __init__(self, *, source, expected, run_id, attempt, archive, provenance,
                 archive_digest, provenance_digest, enable_crypto=False, enable_first_host=False,
                 first_host_account_id=None, recover_prepared=None,
                 root=Path("/"), system=None, audit_report=None, seev_webhook=False, seev_webhook_secret=None,
                 vip_presentation=False):
        require(SHA.fullmatch(source) and SHA.fullmatch(expected) and source != expected,
                "Distinct exact release SHAs required.")
        require(NUMBER.fullmatch(run_id) and NUMBER.fullmatch(attempt), "Invalid deployment identity.")
        require(DIGEST.fullmatch(archive_digest) and DIGEST.fullmatch(provenance_digest),
                "Verified artifact and provenance digests required.")
        require(type(vip_presentation) is bool and (source == VIP_PRESENTATION_SOURCE) == vip_presentation,
                "VIP presentation requires its dedicated deployment command and exact source.")
        if vip_presentation:
            require(expected == VIP_PRESENTATION_BASE and run_id == VIP_PRESENTATION_BROWSER_RUN and attempt == '1'
                    and not (enable_crypto or enable_first_host or first_host_account_id or recover_prepared
                             or seev_webhook or seev_webhook_secret),
                    "VIP presentation prohibits configuration, payment, webhook and recovery flags.")
        self.vip_presentation = vip_presentation
        self.source, self.expected = source, expected
        self.identity = run_id + "-" + attempt
        self.run_id, self.attempt = run_id, attempt
        self.recover_prepared = recover_prepared or None
        require(self.recover_prepared is None or (
            re.fullmatch(r"[1-9][0-9]*-[1-9][0-9]*", self.recover_prepared)
            and self.recover_prepared != self.identity), "Invalid prepared recovery identity.")
        self.archive, self.provenance = Path(archive), Path(provenance)
        self.audit_report = Path(audit_report) if audit_report is not None else None
        self.archive_digest, self.provenance_digest = archive_digest, provenance_digest
        require(type(enable_first_host) is bool and not (enable_first_host and enable_crypto),
                "First host activation is explicit and cannot be combined with crypto activation.")
        require((not enable_first_host and first_host_account_id is None) or (enable_first_host
                and isinstance(first_host_account_id, str)
                and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", first_host_account_id)),
                "First host activation requires its private canonical account UUID only when enabled.")
        self.enable_first_host = enable_first_host
        self.first_host_account_id = first_host_account_id
        self.first_host_evidence = ({"firstHostEnabledRequested": True,
            "firstHostScopeSha256": hashlib.sha256(("puro-exceso-20261024\0" + first_host_account_id).encode()).hexdigest()}
            if enable_first_host else {})
        self.enable_crypto = enable_crypto
        require(not seev_webhook or not (enable_crypto or enable_first_host or recover_prepared),
                "Webhook cutover cannot be combined with another activation or recovery.")
        require(seev_webhook_secret is None or (seev_webhook and isinstance(seev_webhook_secret, str)
                and re.fullmatch(r"[A-Za-z0-9_-]{43}", seev_webhook_secret)),
                "Invalid private Seev signing key input.")
        self.seev_webhook = seev_webhook
        self.seev_webhook_secret = seev_webhook_secret
        self.webhook_evidence = {"seevWebhookOnly": True} if seev_webhook else {}
        self.root, self.system = Path(root), system or System()
        self.home = self.root / "srv/becore-tickets"
        self.releases = self.home / "releases"
        self.release = self.releases / source
        self.old_release = self.releases / expected
        self.journal = self.root / "var/lib/becore-tickets-handover/live-transfer.json"
        self.handoff = self.root / "var/lib/becore-tickets/handoff.json"
        self.config = self.root / "etc/becore-tickets/runtime.json"
        self.override = self.root / "etc/systemd/system/becore-tickets.service.d/scanner-release.conf"
        self.bridge = self.override.parent / "private-configuration.conf"
        self.snapshot = self.journal.parent / ("code-release-" + self.identity)
        self.lock = self.root / "run/lock/becore-tickets-deploy.lock"
        self.migrations = []
        self.migration_result = None
        self._deployment_lock_fd = None
        self._retention_proof = None
        self._candidate_unpacked = False

    def file(self, path, private=False, owner=None):
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == (os.geteuid() if owner is None else owner),
                "Expected owned regular file: " + str(path))
        require(not private or stat.S_IMODE(info.st_mode) == 0o600,
                "Private file must have mode 0600: " + str(path))
        return path.read_bytes()

    def verify_dependency_audit(self):
        require(self.audit_report is not None, "The final private dependency audit is required.")
        raw = self.file(self.audit_report, private=True)
        receipt = self.proof.get("dependencyAudit", {})
        require(type(receipt) is dict and set(receipt) == {"reportSha256", "status", "npmExitCode", "size"}
                and receipt["status"] in ("clean", "known-advisory-exception")
                and type(receipt["npmExitCode"]) is int and receipt["npmExitCode"] in (0, 1)
                and 0 < len(raw) <= 8 * 1024 ** 2 and receipt["size"] == len(raw)
                and receipt["reportSha256"] == hashlib.sha256(raw).hexdigest(),
                "Final private audit differs from verified provenance.")
        return raw

    def manifest(self, release, revision):
        require(release.is_dir() and not release.is_symlink(), "Expected real release directory.")
        value = strict_json(self.file(release / "release.json"))
        require(value.get("revision") == revision and value.get("dirty") is False,
                "Manifest does not identify a clean exact release.")

    def verify_vip_private_inputs(self):
        paths = (self.archive, self.provenance, self.audit_report)
        stage = self.archive.parent
        require(stage.is_absolute() and stage.resolve(strict=True) == stage
                and all(path is not None and path.parent == stage for path in paths)
                and len(set(paths)) == len(paths), "VIP inputs must share one canonical private staging directory.")
        info = stage.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
                "VIP staging directory must be owned and mode 0700.")
        for path in paths:
            info = path.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid()
                    and stat.S_IMODE(info.st_mode) == 0o600, "VIP inputs must be owned regular 0600 files.")

    def preflight(self):
        if self.vip_presentation:
            self.verify_vip_private_inputs()
        for directory in (self.home, self.releases, self.journal.parent, self.override.parent):
            require(directory.is_dir() and not directory.is_symlink(), "Unsafe deployment directory.")
        require((not os.path.lexists(self.release) or self.recover_prepared)
                and not os.path.lexists(self.snapshot),
                "Release or evidence already exists; inspect before retrying.")
        self.file(self.archive)
        require(digest_file(self.archive) == self.archive_digest
                and digest_file(self.provenance) == self.provenance_digest, "Transferred digest mismatch.")
        self.proof = strict_json(self.file(self.provenance))
        require(self.proof.get("version") == 1 and self.proof.get("source") == self.source
                and self.proof.get("expectedActive") == self.expected
                and self.proof.get("archiveSha256") == self.archive_digest
                and self.proof.get("ancestryVerified") is True
                and SHA.fullmatch(self.proof.get("sourceTree", ""))
                and self.proof.get("candidateTree") == self.proof["sourceTree"],
                "Release provenance does not match the transaction.")
        changes = self.proof.get("changedFiles", [])
        require(isinstance(changes, list) and all(isinstance(name, str) for name in changes),
                "Release changed-file manifest is invalid.")
        lane = self.proof.get('candidateVerification') or {}
        vip_evidence = (any(key.startswith('vipPresentation') for key in self.proof)
                        or self.proof.get('candidateSha') == VIP_PRESENTATION_SOURCE
                        or VIP_PRESENTATION_TREE in (self.proof.get('candidateTree'), self.proof.get('sourceTree'))
                        or lane.get('head_branch') == VIP_PRESENTATION_BRANCH)
        require(not vip_evidence or self.vip_presentation, "VIP evidence cannot authorize any other deployment lane.")
        if self.vip_presentation:
            verify_vip_presentation_host_scope(self.expected, self.source, self.proof,
                                               run_id=self.run_id, attempt=self.attempt)
        if self.seev_webhook:
            verify_seev_webhook_host_scope(self.expected, self.source, self.proof, changes)
        if "candidateVerification" in self.proof and not self.vip_presentation:
            validate_parallel_proof(self.proof["candidateVerification"], repository=self.proof.get("repository"),
                                    candidate=self.proof.get("candidateSha"), tree=self.proof["sourceTree"],
                                    run_id=self.proof.get("candidateRun"), attempt=self.proof.get("candidateAttempt"),
                                    seev_webhook=self.seev_webhook)
            require(self.proof["candidateVerification"]["audit_trusted_base"] != self.source,
                    "Parallel source cannot be its own trusted control baseline.")
        lane = self.proof.get('candidateVerification') or {}
        guest_list = lane.get('head_branch') == GUEST_LIST_BRANCH
        guest_list_visual = (self.expected == SEEV_WEBHOOK_SOURCE or self.source == GUEST_LIST_VISUAL_SOURCE
                             or lane.get('head_branch') == GUEST_LIST_VISUAL_BRANCH)
        if guest_list_visual:
            verify_guest_list_visual_host_scope(
                self.expected, self.source, self.proof, changes, enable_crypto=self.enable_crypto,
                enable_first_host=self.enable_first_host, recover_prepared=self.recover_prepared)
        table_payments = is_table_payment_host_release(self.expected, self.source, self.proof, changes)
        if table_payments:
            verify_table_payment_host_scope(
                self.expected, self.source, self.proof, changes, run_id=self.run_id, attempt=self.attempt,
                enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                recover_prepared=self.recover_prepared, seev_webhook=self.seev_webhook)
        if not (guest_list or self.seev_webhook):
            verify_seev_host_browser_scope(self.expected, self.proof)
        self.audit_raw = self.verify_dependency_audit()
        receipt = self.proof.get("dependencyAudit")
        require(type(receipt) is dict and receipt.get("status") in ("clean", "known-advisory-exception"),
                "Release dependency audit status is missing or unrecognized.")
        if self.seev_webhook or guest_list_visual or table_payments:
            require(receipt["status"] == "clean" and receipt.get("npmExitCode") == 0,
                    "This code release requires a clean dependency audit without exception.")
        if self.vip_presentation:
            report = strict_json(self.audit_raw)
            metadata = report.get('metadata') if type(report) is dict else None
            counts = metadata.get('vulnerabilities') if type(metadata) is dict else None
            require(receipt['status'] == 'clean' and receipt['npmExitCode'] == 0
                    and type(counts) is dict and set(counts) == {'info', 'low', 'moderate', 'high', 'critical', 'total'}
                    and all(type(value) is int and value == 0 for value in counts.values())
                    and type(report.get('auditReportVersion')) is int and report['auditReportVersion'] == 2
                    and report.get('vulnerabilities') == {}
                    and receipt['reportSha256'] == VIP_PRESENTATION_AUDIT_DIGEST,
                    'VIP presentation requires the pinned clean raw audit report.')
        if table_payments:
            report = strict_json(self.audit_raw)
            metadata = report.get('metadata') if type(report) is dict else None
            counts = metadata.get('vulnerabilities') if type(metadata) is dict else None
            require(type(counts) is dict and set(counts) == {'info', 'low', 'moderate', 'high', 'critical', 'total'}
                    and all(type(value) is int and value == 0 for value in counts.values())
                    and report.get('vulnerabilities') == {}, 'Table payments require a clean raw audit report.')
        self.approval = None
        if receipt["status"] == "known-advisory-exception":
            self.approval = AuditReleaseApproval(self.journal.parent, self.proof, self.run_id, self.attempt)
            self.approval.check_available()
        else:
            require("auditRelease" not in self.proof, "A clean release cannot carry an audit exception grant.")
        if guest_list:
            verify_guest_list_host_scope(
                self.expected, lane, changes, enable_crypto=self.enable_crypto,
                enable_first_host=self.enable_first_host, recover_prepared=self.recover_prepared)
        elif self.expected == SEEV_RELEASE_LIVE and not self.seev_webhook:
            require(len(changes) == len(set(changes))
                    and set(changes) == SEEV_RELEASE_DELTA | SEEV_RELEASE_CONTROLS
                    and not migration_plan(changes)
                    and not self.enable_crypto and not self.enable_first_host and not self.recover_prepared,
                    'Seev verifier must not change checkout routing, schema, or recovery state.')
        verify_december_host(self.expected, self.proof, enable_crypto=self.enable_crypto,
                             enable_first_host=self.enable_first_host, recover_prepared=self.recover_prepared)
        verify_box_office_host_scope(self.expected, changes, self.proof,
                                     enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                                     recover_prepared=self.recover_prepared)
        verify_box_iphone_host_scope(self.expected, changes, self.proof,
                                     enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                                     recover_prepared=self.recover_prepared)
        verify_box_unified_host_scope(self.expected, changes, self.proof,
                                     enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                                     recover_prepared=self.recover_prepared)
        verify_drop_art_host_scope(self.expected, changes, self.proof,
                                   enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                                   recover_prepared=self.recover_prepared)
        verify_shuko_host_scope(self.expected, changes, self.proof,
                               enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                               recover_prepared=self.recover_prepared)
        verify_shuko_flyer_host_scope(
            self.expected, changes, self.proof, enable_crypto=self.enable_crypto,
            enable_first_host=self.enable_first_host, recover_prepared=self.recover_prepared
        )
        verify_shuko_discovery_host_scope(
            self.expected, changes, self.proof, enable_crypto=self.enable_crypto,
            enable_first_host=self.enable_first_host, recover_prepared=self.recover_prepared
        )
        verify_shuko_visual_host_scope(self.expected, changes, self.proof,
                                      enable_crypto=self.enable_crypto, enable_first_host=self.enable_first_host,
                                      recover_prepared=self.recover_prepared)
        if self.expected == INSTALLMENT_LIVE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "Installments must preserve runtime configuration.")
            require(len(changes) == len(set(changes)) and set(changes) == INSTALLMENT_PATHS | INSTALLMENT_CONTROLS
                    and migration_plan(changes) == migration_plan(INSTALLMENT_MIGRATIONS),
                    "Installments require exact source/schema inventory.")
        if self.expected == RSC_PATCH_LIVE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "RSC security patch must preserve runtime configuration.")
            require(len(changes) == len(set(changes))
                    and set(changes) == RSC_PATCH_CONTROLS | RSC_PATCH_DEPENDENCIES
                    and not migration_plan(changes),
                    "RSC security patch requires exact dependency/control manifest and no migrations.")
        if self.expected == SECURITY_LIVE_BASELINE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "Yorke Way security release must preserve runtime configuration.")
            require(len(changes) == len(set(changes)) and set(changes) == security_release_paths()
                    and migration_plan(changes) == owner_push_migration_plan(),
                    "Yorke Way security host transaction requires its exact complete source and schema manifest.")
        elif self.expected == OWNER_PUSH_RELEASE_BASELINE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "Owner push must preserve the current runtime configuration.")
            require(len(changes) == len(set(changes))
                    and set(changes) == set(OWNER_PUSH_APPLICATION_BLOBS) | OWNER_PUSH_CONTROL_FILES | set(OWNER_PUSH_PREREQUISITE_BLOBS)
                    and migration_plan(changes) == owner_push_migration_plan(),
                    "Owner push host transaction requires its exact complete source and schema manifest.")
        if self.expected == YORKEWAY_RELEASE_BASELINE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "Yorkeway must preserve the current runtime configuration.")
            require(len(changes) == len(set(changes))
                    and set(changes) == (set(YORKEWAY_MAIN_BLOBS) | set(YORKEWAY_APPLICATION_BLOBS)
                                        | set(YORKEWAY_CONTROL_BLOBS) | YORKEWAY_CONTROL_FILES)
                    and migration_plan(changes) == yorkeway_migration_plan(),
                    "Yorkeway host transaction requires its exact complete source and schema manifest.")
        if self.expected == ROOM_MAIL_VPS_RELEASE_BASELINE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "Room VPS mail is code-only and must preserve the current runtime configuration.")
        if self.expected == ROOM_MAIL_FOCUS_RELEASE_BASELINE:
            require(not self.enable_crypto and not self.enable_first_host,
                    "Room/mail focus is code-only and must preserve the current runtime configuration.")
        self.migrations = migration_plan(changes)
        if any(item.get("kind") == "pink-edition-confirmed" for item in self.migrations):
            require(len(self.migrations) == 1,
                    "Pink Edition correction requires its isolated code-first migration boundary.")
        require(self.proof.get("migrations", []) == self.migrations,
                "Release migrations differ from the reviewed source manifest.")
        if self.migrations:
            self.system.verify_database_binding()
            state = self.root / "var/lib/becore-tickets"
            info = state.lstat()
            require(stat.S_ISDIR(info.st_mode) and info.st_uid == self.system.application_uid()
                    and stat.S_IMODE(info.st_mode) == 0o700,
                    "Canonical database directory is not private and service-owned.")
        self.before = {"journal": self.file(self.journal, private=True),
                       "handoff": self.file(self.handoff, private=True, owner=self.system.application_uid()),
                       "config": self.file(self.config, private=True),
                       "override": self.file(self.override), "bridge": self.file(self.bridge)}
        self.modes = {"override": stat.S_IMODE(self.override.stat().st_mode)}
        self.next_override = release_override(self.before["override"], self.old_release, self.release)
        self.record = strict_json(self.before["journal"])
        require(not self.record.get("lastCodeRelease", {}).get("pendingDataMigrations"),
                "A prior event correction is pending; inspect its private evidence before another release.")
        require(self.record.get("phase") == "active"
                and self.record.get("activeRevision") == self.expected
                and self.record.get("revision") == ORIGINAL_TRANSFER_REVISION
                and DIGEST.fullmatch(self.record.get("configurationHash", "")),
                "Handover journal is not the expected active transfer.")
        self.manifest(self.old_release, self.expected)
        self.links = {}
        self.rollback_releases = set()
        for name in ("current", "previous"):
            link = self.home / name
            require(link.is_symlink(), "Release pointers must already be symlinks.")
            target = link.resolve(strict=True)
            require(target.parent == self.releases and SHA.fullmatch(target.name),
                    "Release pointer escapes verified releases.")
            self.manifest(target, target.name)
            self.rollback_releases.add(target)
            self.links[name] = os.readlink(link)
            if name == "current":
                require(target == self.old_release, "Current pointer is not the active release.")
        self.retention_safe()
        require(self.system.property("WorkingDirectory") == str(self.old_release),
                "Service working directory drifted.")
        require(self.system.property("ActiveState") == "active", "Tickets service is not active.")
        require(self.system.property("NeedDaemonReload") == "no",
                "Tickets service has a pending or unknown daemon-reload state.")
        self.system.verify_credential_binding()
        config = configuration(self.before["config"])
        require(config.get("ENVIRONMENT") == "production", "Expected production configuration.")
        if self.enable_crypto:
            require(config.get("SEEV_ENABLED") == "true" and config.get("SEEV_ENVIRONMENT") == "production"
                    and bool(config.get("SEEV_CHECKOUT_API_KEY")) and bool(config.get("SEEV_WEBHOOK_SECRET")),
                    "Existing production Seev configuration is not ready.")
        self.system.verify_effective_config(self.before["config"])
        self.next_config = enable_crypto_bytes(self.before["config"]) if self.enable_crypto else self.before["config"]
        if self.seev_webhook:
            require(config.get("SEEV_ENVIRONMENT") == "production" and bool(config.get("SEEV_WEBHOOK_SECRET")),
                    "Existing production Seev webhook configuration is not ready.")
            if self.seev_webhook_secret is not None and self.seev_webhook_secret != config["SEEV_WEBHOOK_SECRET"]:
                self.next_config = replace_configuration_value(
                    self.before["config"], "SEEV_WEBHOOK_SECRET", self.seev_webhook_secret)
        if self.enable_first_host:
            require(self.expected == FIRST_HOST_RELEASE_BASELINE
                    and len(changes) == len(set(changes))
                    and set(changes) == set(FIRST_HOST_APPLICATION_BLOBS) | FIRST_HOST_CONTROL_FILES | set(FIRST_HOST_PREREQUISITE_BLOBS)
                    and self.migrations == migration_plan(FIRST_HOST_APPLICATION_BLOBS),
                    "First host activation requires the exact reviewed first-host release family.")
            self.next_config = enable_first_host_bytes(self.before["config"], self.first_host_account_id)
            self.system.verify_database_binding()
            verify_first_host_target(self.root / "var/lib/becore-tickets/tickets.sqlite", self.first_host_account_id,
                                     self.system.application_uid(), self.system.application_gid())
        health(self.system, self.expected)
        health(self.system, self.expected, public=True)
        if self.expected == OWNER_PUSH_RELEASE_BASELINE:
            verify_owner_push_mail_service()
        elif self.expected in (ROOM_MAIL_VPS_RELEASE_BASELINE, YORKEWAY_RELEASE_BASELINE):
            verify_room_mail_vps_service()
        if self.recover_prepared:
            self.check_prepared_recovery()

    def check_prepared_recovery(self):
        """Prove an explicitly selected failure never reached live activation."""
        failed = self.journal.parent / ("code-release-" + self.recover_prepared)
        for directory in (failed, self.release):
            info = directory.lstat()
            mode = stat.S_IMODE(info.st_mode)
            require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
                    and (mode == 0o700 if directory == failed else
                         mode & 0o700 == 0o700 and mode & ~0o755 == 0),
                    "Prepared recovery requires owned real directories with original modes.")
        require(not any(self.release.iterdir()), "Prepared recovery requires an empty candidate directory.")
        expected_files = {name + ".before" for name in self.before} | {
            "pointers.before.json", "modes.before.json", "provenance.json", "result.json"}
        require({path.name for path in failed.iterdir()} == expected_files,
                "Prepared recovery evidence contains missing or unexpected entries.")
        run_id, attempt = self.recover_prepared.split("-")
        require(strict_json(self.file(failed / "result.json", private=True)) == {
            "version": 1, "phase": "prepared", "runId": run_id, "attempt": attempt,
            "source": self.source, "previous": self.expected,
            "archiveSha256": self.archive_digest, "provenanceSha256": self.provenance_digest,
            "cryptoEnabledRequested": self.enable_crypto, "dataMigration": bool(self.migrations),
            **self.first_host_evidence},
            "Prepared recovery evidence does not match this exact failed transaction.")
        for name, raw in self.before.items():
            require(self.file(failed / (name + ".before"), private=True) == raw,
                    "Prepared recovery snapshot differs from live inputs.")
        require(strict_json(self.file(failed / "pointers.before.json", private=True)) == self.links
                and strict_json(self.file(failed / "modes.before.json", private=True)) == self.modes
                and self.file(failed / "provenance.json", private=True) == self.file(self.provenance),
                "Prepared recovery pointers, modes or provenance do not match.")
        self.preserved()
        for name, path in (("config", self.config), ("journal", self.journal), ("override", self.override)):
            require(self.file(path, private=(name != "override")) == self.before[name],
                    "Live input drifted during prepared recovery.")
        require(all(os.readlink(self.home / name) == target for name, target in self.links.items()),
                "Live pointers drifted during prepared recovery.")
        return failed

    def quarantine_prepared(self):
        # Validate the replacement archive before preserving the empty failed
        # candidate. Never delete/overwrite old evidence or a populated release.
        with tarfile.open(self.archive, "r:gz") as archive:
            self.archive_members(archive)
        failed = self.check_prepared_recovery()
        print(json.dumps({"preparedRecovery": self.recover_prepared, "phase": "prepared",
                          "emptyCandidateConfirmed": True, "originalStateHashesMatch": True}, sort_keys=True))
        self.release.rename(failed / "empty-release.quarantined")
        for directory in (self.releases, failed):
            fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

    def retention_file(self, path):
        """Bounded read through owned, non-symlink directory/file descriptors."""
        with ExitStack() as stack:
            directory = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            stack.callback(os.close, directory)
            checks = []
            for component in path.relative_to(self.root).parts[:-1]:
                child = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                stack.callback(os.close, child)
                info = os.fstat(child)
                require(info.st_uid == os.geteuid() and not stat.S_IMODE(info.st_mode) & 0o7022,
                        "Unsafe retention policy directory.")
                checks.append((directory, component, retention_identity(info, True)))
                directory = child
            fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            stack.callback(os.close, fd)
            before = os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid()
                    and before.st_nlink == 1 and not stat.S_IMODE(before.st_mode) & 0o7022
                    and 0 < before.st_size <= 16384, "Unsafe retention policy file.")
            raw = os.read(fd, 16385)
            require(len(raw) == before.st_size and retention_identity(os.fstat(fd)) == retention_identity(before)
                    and retention_identity(os.stat(path.name, dir_fd=directory, follow_symlinks=False)) == retention_identity(before),
                    "Retention policy changed during observation.")
            require(all(retention_identity(os.stat(name, dir_fd=parent, follow_symlinks=False), True) == expected
                        for parent, name, expected in checks), "Retention policy parent changed.")
            return hashlib.sha256(raw).hexdigest(), retention_identity(before)

    def retention_inventory(self):
        fd = os.open(self.releases, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(fd)
            require(info.st_uid == os.geteuid() and not stat.S_IMODE(info.st_mode) & 0o7022,
                    "Unsafe retention release directory.")
            inventory = {}
            with os.scandir(fd) as entries:
                for entry in entries:
                    require(len(inventory) < RETENTION_MAX_ENTRIES, "Retention inventory exceeds its reviewed bound.")
                    item = os.stat(entry.name, dir_fd=fd, follow_symlinks=False)
                    require(SHA.fullmatch(entry.name) and stat.S_ISDIR(item.st_mode)
                            and item.st_uid == os.geteuid() and not stat.S_IMODE(item.st_mode) & 0o7022,
                            "Unsafe or unexpected retention inventory entry.")
                    inventory[entry.name] = (retention_identity(item), item.st_mtime_ns)
        finally:
            os.close(fd)
        require(len({item[1] for item in inventory.values()}) == len(inventory),
                "Tied retention timestamps have no reviewed ordering.")
        pointers = {}
        for name in ("current", "previous"):
            pointer = self.home / name
            item = pointer.lstat()
            require(stat.S_ISLNK(item.st_mode) and item.st_uid == os.geteuid()
                    and os.readlink(pointer) == self.links[name], "Retention pointer identity drifted.")
            pointers[name] = (retention_identity(item), os.readlink(pointer))
        require(retention_identity(self.releases.lstat(), True) == retention_identity(info, True),
                "Retention release directory changed.")
        return inventory, pointers, retention_identity(info, True)

    def retention_candidate(self):
        # Before extraction, bind the policy to the already digest-verified archive.
        # Its root timestamp is preserved by tar; a new directory is not implicitly young.
        if not self._candidate_unpacked:
            require(not os.path.lexists(self.release), "Older rollback proof requires an absent prospective candidate.")
            require(digest_file(self.archive) == self.archive_digest, "Candidate archive changed during retention proof.")
            with tarfile.open(self.archive, "r:gz") as archive:
                members = {str(PurePosixPath(item.name)): item for item in self.archive_members(archive)}
                top = members.get(".")
                require(top is not None and top.isdir() and not top.mode & 0o7022
                        and 0 <= time.time() - top.mtime < RETENTION_SAFE_AGE,
                        "Candidate archive root is outside the safe retention grace.")
                for name, expected in RETENTION_HASHES.items():
                    item = members.get("operations/" + name)
                    require(item is not None and item.isfile() and 0 < item.size <= 16384
                            and not item.mode & 0o7022, "Candidate retention policy is missing or unsafe.")
                    require(hashlib.sha256(archive.extractfile(item).read(16385)).hexdigest() == expected,
                            "Candidate retention policy differs from reviewed bytes.")
            return None
        require(0 <= time.time() - self.release.lstat().st_mtime < RETENTION_SAFE_AGE,
                "Unpacked candidate is outside the safe retention grace.")
        identities = {}
        for name, expected in RETENTION_HASHES.items():
            digest, identity = self.retention_file(self.release / "operations" / name)
            require(digest == expected, "Unpacked candidate retention policy differs from reviewed bytes.")
            identities[name] = identity
        return identities

    def retention_safe(self):
        if self._retention_proof is None and all(target.is_dir() and not target.is_symlink()
                and time.time() - target.stat().st_mtime < RETENTION_SAFE_AGE for target in self.rollback_releases):
            return  # Preserve the original one-hour grace without a policy-dependent exception.
        require(self._deployment_lock_fd is not None,
                "Rollback release is outside the safe retention grace; exclusive proof lock required.")
        try:
            lock = os.fstat(self._deployment_lock_fd)
            named_lock = self.lock.lstat()
            # Existing installer/shell writers legitimately create this empty
            # advisory lock as 0644 and may truncate it before attempting flock.
            # Its protected inode and ownership matter, not readable bits or data timestamps.
            require(all(stat.S_ISREG(item.st_mode) and item.st_uid == os.geteuid() and item.st_nlink == 1
                        and stat.S_IMODE(item.st_mode) & 0o600 == 0o600
                        and not stat.S_IMODE(item.st_mode) & 0o7133 for item in (lock, named_lock))
                    and (lock.st_dev, lock.st_ino) == (named_lock.st_dev, named_lock.st_ino),
                    "Retention proof deployment lock changed.")
            fcntl.flock(self._deployment_lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            before = self.retention_inventory()
            inventory, pointers, directory = before
            actual = self._candidate_unpacked
            require((self.source in inventory) == actual, "Retention candidate inventory does not match extraction phase.")
            existing = {name: value for name, value in inventory.items() if name != self.source}
            proof = self._retention_proof
            if proof is not None:
                require(pointers == proof["pointers"] and directory == proof["directory"]
                        and set(existing) <= set(proof["inventory"])
                        and all(value == proof["inventory"][name] for name, value in existing.items()),
                        "Retention inventory, timestamps or identities drifted.")
            require(all(target.name in existing for target in self.rollback_releases), "Rollback release disappeared.")
            order = sorted(inventory, key=lambda name: inventory[name][1], reverse=True)
            if not actual:
                require(len(order) < RETENTION_MAX_ENTRIES, "No bounded slot for the prospective candidate.")
                order.insert(0, self.source)  # Worst-case single rank shift, regardless of archive ordering.
            newest = set(order[:3])
            current, previous = Path(self.links["current"]).name, Path(self.links["previous"]).name
            # The cleaner reads pointers separately. Include the mixed snapshot
            # (candidate, old previous) possible while a rollback restores them.
            states = tuple((left, right) for left in (current, self.source) for right in (previous, current))
            require(all(target.name in newest | set(state)
                        for target in self.rollback_releases for state in states),
                    "Rollback release is not protected through every pointer state.")
            candidate = self.retention_candidate()
            # A pre-existing cleaner may hold an older deletion list. Attest its
            # inactive/dead state after proving topology, then require an identical
            # rescan. A cleaner starting later sees only one of the protected states.
            units = self.system.retention_state()
            policy = {}
            for name, expected in RETENTION_HASHES.items():
                path = (self.old_release / "operations" / name if name == "retention.py"
                        else self.root / "etc/systemd/system" / name)
                digest, identity = self.retention_file(path)
                require(digest == expected, "Installed retention policy differs from reviewed bytes.")
                policy[name] = identity
            require(self.system.retention_state() == units and self.retention_inventory() == before,
                    "Retention state changed across its inactive baseline.")
            if proof is None:
                self._retention_proof = {"inventory": existing, "pointers": pointers, "directory": directory,
                                         "policy": policy, "candidate": None, "candidateFiles": None}
                proof = self._retention_proof
            require(policy == proof["policy"], "Installed retention policy identity changed.")
            if actual:
                if proof["candidate"] is None:
                    proof["candidate"], proof["candidateFiles"] = inventory[self.source], candidate
                require(inventory[self.source] == proof["candidate"] and candidate == proof["candidateFiles"],
                        "Unpacked candidate identity changed after retention proof.")
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, tarfile.TarError) as exc:
            raise ReleaseError("Rollback retention protection could not be verified.") from exc

    def archive_members(self, archive):
        """Validate the whole archive before creating any extraction directory."""
        members = archive.getmembers()
        seen = {}
        for item in members:
            name = PurePosixPath(item.name)
            require(not name.is_absolute() and ".." not in name.parts,
                    "Archive path escapes release.")
            require(str(name) not in seen and (str(name) != "." or item.isdir()),
                    "Archive has a duplicate or invalid root member.")
            require(item.isfile() or item.isdir() or item.issym() or item.islnk(),
                    "Unsafe archive member.")
            if item.islnk():
                target = PurePosixPath(item.linkname)
                require(not target.is_absolute() and ".." not in target.parts
                        and str(target) in seen and seen[str(target)].isfile()
                        and str(target) != "release.json" and item.size == 0,
                        "Archive hardlink must reference an earlier internal regular file.")
            # Preserve data_filter both here and at extraction time. GNU tar
            # deduplicates esbuild as a hardlink to its earlier packaged binary.
            tarfile.data_filter(item, str(self.release))
            seen[str(name)] = item
        for name in seen:
            require(all(str(parent) not in seen or seen[str(parent)].isdir()
                        for parent in PurePosixPath(name).parents),
                    "Archive member has a non-directory parent.")
        if self.vip_presentation:
            manifest = seen.get('release.json')
            node = seen.get('bin/node')
            server = seen.get('server.mjs')
            require(manifest is not None and manifest.isfile() and 0 < manifest.size <= 65536
                    and node is not None and node.isfile() and node.size > 0 and node.mode & 0o111
                    and server is not None and server.isfile() and server.size > 0,
                    "VIP archive must contain its regular manifest, Node binary and entry point.")
            with archive.extractfile(manifest) as stream:
                raw = stream.read()
            value = strict_json(raw)
            require(hashlib.sha256(raw).hexdigest() == self.proof['vipPresentationRuntime']['manifestSha256']
                    and value.get('revision') == self.source and value.get('dirty') is False
                    and value.get('node') == 'v24.22.1', "VIP runtime manifest does not match the reviewed receipt.")
        return members

    def unpack(self):
        with tarfile.open(self.archive, "r:gz") as archive:
            members = self.archive_members(archive)
            if self.source == TABLE_PAYMENT_SOURCE:
                verify_table_payment_archive(archive, {str(PurePosixPath(item.name)): item for item in members})
            needed = sum(item.size for item in members if item.isfile())
            require(shutil.disk_usage(self.releases).free > needed + 512 * 1024 * 1024,
                    "Insufficient free space for safe release extraction.")
            self.release.mkdir(mode=0o755)
            archive.extractall(self.release, filter="data")
        self.manifest(self.release, self.source)
        if self.expected in (YORKEWAY_RELEASE_BASELINE, OWNER_PUSH_RELEASE_BASELINE):
            require(strict_json(self.file(self.release / "release.json")).get("node") == "v24.22.1",
                    "Yorkeway packaged Node must be the exact approved v24.22.1.")
        require((self.release / "bin/node").is_file() and not (self.release / "bin/node").is_symlink()
                and (self.release / "server.mjs").is_file() and not (self.release / "server.mjs").is_symlink(),
                "Runtime executables missing or unsafe.")
        self.system.run(str(self.release / "bin/node"), "--check", str(self.release / "server.mjs"))
        self._candidate_unpacked = True

    def migrate(self):
        if not self.migrations:
            return
        self.system.verify_database_binding()
        migrations = []
        for specification in self.migrations:
            file = self.release / "migrations" / Path(specification["path"]).name
            raw = self.file(file)
            reviewed_migration(raw, specification)
            migrations.append((specification, raw))
        state = self.root / "var/lib/becore-tickets"
        staging = state / (".code-release-migration-" + self.identity)
        require(not os.path.lexists(staging), "Migration evidence already exists; inspect before retrying.")
        # SQLite must create WAL/SHM files as the existing application identity,
        # never as root. The private backup is moved into root-only evidence.
        child = os.fork()
        if child == 0:
            try:
                if os.geteuid() == 0:
                    os.setgroups([])
                os.setgid(self.system.application_gid())
                os.setuid(self.system.application_uid())
                migrate_database(state / "tickets.sqlite", staging, migrations)
                os._exit(0)
            except BaseException as failure:
                try:
                    if staging.is_dir() and not staging.is_symlink():
                        write_json(staging / "failure.json", {
                            "phase": "failed", "errorType": type(failure).__name__,
                            "reason": str(failure) if isinstance(failure, ReleaseError) else
                                      "SQLite or filesystem operation failed; inspect the preserved backup."})
                except BaseException:
                    pass  # A full disk must not erase the existing backup/evidence.
                os._exit(1)
        interrupted = None
        try:
            _, status = os.waitpid(child, 0)
        except BaseException as failure:
            interrupted = failure
            try:
                os.kill(child, signal.SIGTERM)
            except ProcessLookupError:
                pass
            _, status = os.waitpid(child, 0)
        if os.path.lexists(staging):
            info = staging.lstat()
            require(stat.S_ISDIR(info.st_mode) and info.st_uid == self.system.application_uid()
                    and stat.S_IMODE(info.st_mode) == 0o700,
                    "Unsafe private migration evidence directory.")
            staging.rename(self.snapshot / "database")
            for directory in (state, self.snapshot):
                fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
        if interrupted is not None:
            raise interrupted
        require(os.waitstatus_to_exitcode(status) == 0, "Additive migration failed; inspect private backup evidence.")
        self.migration_result = strict_json(self.file(
            self.snapshot / "database/result.json", private=True, owner=self.system.application_uid()))
        require(self.migration_result.get("phase") == "verified"
                and self.migration_result.get("migrations") == self.migrations,
                "Additive migration evidence does not match the reviewed source.")
        backup = self.snapshot / "database/before.sqlite"
        info = backup.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and info.st_uid == self.system.application_uid() and stat.S_IMODE(info.st_mode) == 0o600
                and digest_file(backup) == self.migration_result.get("backupSha256"),
                "Private migration backup evidence could not be verified.")

    def evidence(self, phase):
        write_json(self.snapshot / "result.json", {
            "version": 1, "phase": phase, "runId": self.run_id, "attempt": self.attempt,
            "source": self.source, "previous": self.expected,
            "archiveSha256": self.archive_digest, "provenanceSha256": self.provenance_digest,
            "cryptoEnabledRequested": self.enable_crypto, "dataMigration": bool(self.migrations),
            **self.first_host_evidence, **self.webhook_evidence})

    def preserved(self):
        require(self.file(self.handoff, private=True, owner=self.system.application_uid()) == self.before["handoff"], "Handoff state changed.")
        require(self.file(self.bridge) == self.before["bridge"], "Private credential bridge changed.")

    def transact(self):
        require(not self.seev_webhook or self.seev_webhook_secret is not None,
                "Webhook cutover cannot start without its private signing key.")
        self.preflight()
        # This data-only correction needs the new opening-time enforcement and
        # flyer asset. Commit the independently verified compatible runtime
        # first; never expose these fields to the old application on rollback.
        pink_after_code = bool(self.migrations) and all(
            item.get("kind") == "pink-edition-confirmed" for item in self.migrations)
        if self.recover_prepared:
            self.quarantine_prepared()
        self.snapshot.mkdir(mode=0o700)
        for name, raw in self.before.items():
            if name != "config" or not self.seev_webhook:
                atomic_write(self.snapshot / (name + ".before"), raw)
        write_json(self.snapshot / "pointers.before.json", self.links)
        write_json(self.snapshot / "modes.before.json", self.modes)
        atomic_write(self.snapshot / "provenance.json", self.provenance.read_bytes())
        atomic_write(self.snapshot / "npm-audit.json", self.audit_raw)
        require(self.file(self.snapshot / "npm-audit.json", private=True) == self.audit_raw,
                "Private raw audit retention failed.")
        self.evidence("prepared")
        self.unpack()  # no service/configuration changes before archive validation
        self.retention_safe()
        if not pink_after_code:
            try:
                self.migrate()
            except BaseException:
                self.evidence("migration-failed")
                raise
        if self.approval is not None:
            self.approval.reserve()
        journal_after = None
        try:
            self.evidence("activating")
            self.preserved()
            for name, path in (("config", self.config), ("journal", self.journal), ("override", self.override)):
                require(self.file(path, private=(name != "override")) == self.before[name],
                        "Deployment input drifted before activation.")
            require(all(os.readlink(self.home / name) == target for name, target in self.links.items()),
                    "Release pointers drifted before activation.")
            health(self.system, self.expected)
            health(self.system, self.expected, public=True)
            if self.approval is not None:
                self.approval.check_window()
            self.retention_safe()
            if self.expected == OWNER_PUSH_RELEASE_BASELINE:
                verify_owner_push_mail_service()
            elif self.expected in (ROOM_MAIL_VPS_RELEASE_BASELINE, YORKEWAY_RELEASE_BASELINE):
                verify_room_mail_vps_service()
            if self.enable_first_host:
                self.system.verify_database_binding()
                verify_first_host_target(self.root / "var/lib/becore-tickets/tickets.sqlite", self.first_host_account_id,
                                         self.system.application_uid(), self.system.application_gid())
            if self.next_config != self.before["config"]:
                atomic_write(self.config, self.next_config)
            atomic_write(self.override, self.next_override, self.modes["override"])
            self.system.restart()
            require(self.system.property("WorkingDirectory") == str(self.release), "Candidate unit did not load.")
            ready(self.system, self.source, candidate=True)
            if pink_after_code:
                for public in (False, True):
                    for path, expected_digest in PINK_EDITION_ASSETS.items():
                        status, body = self.system.request(path, public)
                        require(status == 200 and hashlib.sha256(body).hexdigest() == expected_digest,
                                "Compatible event flyer verification failed: " + path)
            self.system.verify_effective_config(self.next_config)
            if self.seev_webhook:
                self.system.verify_seev_webhook(self.seev_webhook_secret)
            self.preserved()
            require(self.file(self.config, private=True) == self.next_config, "Configuration drifted during release.")
            require(self.file(self.journal, private=True) == self.before["journal"], "Handover journal drifted.")
            # Keep old pointers pinned through health verification, then recheck
            # the original age grace or the attested retention protection proof.
            self.retention_safe()
            if self.approval is not None:
                self.approval.check_window()
            replace_link(self.home / "previous", str(self.old_release))
            replace_link(self.home / "current", str(self.release))
            record = copy.deepcopy(self.record)
            record["activeRevision"] = self.source
            record["lastCodeRelease"] = {
                "runId": self.run_id, "attempt": self.attempt, "previous": self.expected,
                "revision": self.source, "archiveSha256": self.archive_digest,
                "provenanceSha256": self.provenance_digest,
                "cryptoEnabledRequested": self.enable_crypto,
                **self.webhook_evidence,
                **({"firstHostEnabledRequested": True} if self.enable_first_host else {})}
            if self.migrations and not pink_after_code:
                key = "reviewedDataMigrations" if any(item.get("kind") for item in self.migrations) else "additiveMigrations"
                record["lastCodeRelease"][key] = self.migrations
                record["lastCodeRelease"]["databaseBackupSha256"] = self.migration_result["backupSha256"]
            if pink_after_code:
                record["lastCodeRelease"]["pendingDataMigrations"] = self.migrations
            require(self.file(self.journal, private=True) == self.before["journal"], "Handover journal drifted before commit.")
            journal_after = (json.dumps(record, sort_keys=True) + "\n").encode()
            atomic_write(self.journal, journal_after)
            self.evidence("code-verified-event-pending" if pink_after_code else "verified")
            if self.approval is not None:
                self.approval.consume()
        except BaseException as failure:
            try:
                # Restore only bytes/pointers owned by this transaction. An outside
                # update must survive even when it is what caused the release to fail.
                conflicts = []
                rollback_config = self.before["config"]
                for path, original, written, mode in (
                    (self.override, self.before["override"], self.next_override, self.modes["override"]),
                    (self.config, self.before["config"], self.next_config, 0o600),
                    (self.journal, self.before["journal"], journal_after, 0o600),
                ):
                    try:
                        present = self.file(path, private=(path != self.override))
                        if present != original:
                            require(written is not None and present == written, "External file drift preserved.")
                            if path == self.config and self.seev_webhook:
                                # The approved key remains in place even when the
                                # previous code must be restored after activation.
                                rollback_config = present
                                continue
                            atomic_write(path, original, mode)
                    except Exception:
                        conflicts.append(path.name)
                for name, written in (("current", str(self.release)), ("previous", str(self.old_release))):
                    try:
                        link = self.home / name
                        require(link.is_symlink(), "External pointer drift preserved.")
                        present = os.readlink(link)
                        if present != self.links[name]:
                            require(present == written, "External pointer drift preserved.")
                            replace_link(link, self.links[name])
                    except Exception:
                        conflicts.append(name)
                require(not conflicts, "External drift preserved; operator review required.")
                self.system.restart()
                require(self.system.property("WorkingDirectory") == str(self.old_release), "Rollback unit did not load.")
                ready(self.system, self.expected)
                self.system.verify_effective_config(rollback_config)
                self.preserved()
                self.evidence("rolled-back")
                if self.approval is not None:
                    self.approval.failed()
            except BaseException as rollback_failure:
                self.evidence("rollback-needs-attention")
                raise ReleaseError("Rollback verification failed; inspect private release evidence.") from rollback_failure
            if rollback_config != self.before["config"]:
                raise ReleaseError("Candidate failed; previous code restored and the approved signing key retained.") from failure
            raise ReleaseError("Candidate failed; previous release restored and verified.") from failure

        # The code transaction is committed. A failure from here must retain
        # this healthy compatible runtime, never roll back to old RSVP logic.
        # SQLite handles a failed data transaction; no live database is copied
        # over customer writes. Ambiguous completion requires operator review.
        if pink_after_code:
            try:
                require(self.system.property("WorkingDirectory") == str(self.release),
                        "Compatible event runtime changed before correction.")
                ready(self.system, self.source, candidate=True)
                require(self.file(self.journal, private=True) == journal_after,
                        "Release journal drifted before event correction.")
                self.migrate()
                require(self.file(self.journal, private=True) == journal_after,
                        "Release journal drifted during event correction.")
                del record["lastCodeRelease"]["pendingDataMigrations"]
                record["lastCodeRelease"]["reviewedDataMigrations"] = self.migrations
                record["lastCodeRelease"]["databaseBackupSha256"] = self.migration_result["backupSha256"]
                atomic_write(self.journal, (json.dumps(record, sort_keys=True) + "\n").encode())
                self.evidence("verified")
            except BaseException as failure:
                self.evidence("event-correction-needs-attention")
                raise ReleaseError("Compatible runtime retained; event correction needs review. No old-code rollback or database restore was performed.") from failure
        return {"released": self.source, "previous": self.expected, "active": True,
                "runtime": "vps", "publicVerified": True, "dataMigration": bool(self.migrations),
                "cryptoEnabledRequested": self.enable_crypto,
                **({"seevWebhookVerified": True} if self.seev_webhook else {}),
                **({"firstHostEnabledRequested": True} if self.enable_first_host else {})}

    def verify_exact_archive(self):
        require(os.geteuid() == 0, "Root access required.")
        with self.deployment_lock():
            self.preflight()
            with tarfile.open(self.archive, "r:gz") as archive:
                members = {str(PurePosixPath(item.name)): item for item in self.archive_members(archive)}
                if self.source == TABLE_PAYMENT_SOURCE:
                    verify_table_payment_archive(archive, members)
                require(all(name in members and members[name].isfile()
                            for name in ("release.json", "bin/node", "server.mjs")),
                        "Runtime manifest or executables missing or unsafe.")
                manifest = members["release.json"]
                require(0 < manifest.size <= 65536, "Runtime manifest size is invalid.")
                with archive.extractfile(manifest) as stream:
                    value = strict_json(stream.read())
                require(isinstance(value, dict) and value.get("revision") == self.source and value.get("dirty") is False,
                        "Manifest does not identify a clean exact release.")

    def verify_seev_webhook(self):
        require(self.seev_webhook and self.seev_webhook_secret is None,
                "Webhook preflight does not accept a signing key.")
        self.verify_exact_archive()
        return {"verified": self.source, "previous": self.expected, "seevWebhookOnly": True}

    def verify_guest_list_visual(self):
        require(self.source == GUEST_LIST_VISUAL_SOURCE, "Guest List visual preflight requires the pinned source.")
        self.verify_exact_archive()
        return {"verified": self.source, "previous": self.expected, "guestListVisualOnly": True}

    def verify_table_payments(self):
        require((self.expected, self.source) == (TABLE_PAYMENT_BASE, TABLE_PAYMENT_SOURCE),
                "Table payments preflight requires the pinned transition.")
        self.verify_exact_archive()
        return {"verified": self.source, "previous": self.expected, "tablePaymentsOnly": True}

    def verify_vip_presentation(self):
        require(self.vip_presentation, "VIP preflight requires its dedicated deployment command.")
        self.verify_exact_archive()
        return {"verified": self.source, "previous": self.expected, "vipPresentationOnly": True}

    def apply(self):
        require(os.geteuid() == 0, "Root access required.")
        with self.deployment_lock():
            return self.transact()

    @contextmanager
    def deployment_lock(self):
        fd = os.open(self.lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "a") as lock:
            require(stat.S_ISREG(os.fstat(lock.fileno()).st_mode), "Deployment lock must be regular.")
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ReleaseError("Another Tickets deployment holds the lock.") from exc
            self._deployment_lock_fd = lock.fileno()
            try:
                yield
            finally:
                self._deployment_lock_fd = None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    operator = commands.add_parser("verify-operator")
    operator.add_argument("--source", required=True)
    verify = commands.add_parser("verify-ci")
    for name in ("source", "expected", "repository", "metadata", "runtime-run", "candidate-run", "archive", "output"):
        verify.add_argument("--" + name, required=True)
    verify.add_argument("--audit-directory")
    verify.add_argument("--candidate-mode", choices=("legacy", "parallel-v1", "parallel-retry-v3"), default="legacy")
    apply = commands.add_parser("apply")
    webhook_apply = commands.add_parser("apply-seev-webhook")
    webhook_verify = commands.add_parser("verify-seev-webhook")
    visual_verify = commands.add_parser("verify-guest-list-visual")
    table_payment_verify = commands.add_parser("verify-table-payments")
    vip_apply = commands.add_parser("apply-vip-presentation", allow_abbrev=False)
    vip_verify = commands.add_parser("verify-vip-presentation", allow_abbrev=False)
    for deploy in (apply, webhook_apply, webhook_verify, visual_verify, table_payment_verify, vip_apply, vip_verify):
        for name in ("source", "expected", "run-id", "attempt", "archive", "provenance",
                     "archive-digest", "provenance-digest", "audit-report"):
            deploy.add_argument("--" + name, required=True)
    apply.add_argument("--enable-crypto", choices=("true", "false"), default="false")
    apply.add_argument("--enable-first-host", choices=("true", "false"), default="false")
    apply.add_argument("--recover-prepared", default="",
                       help="Exact failed run-attempt identity; only a proven prepared empty release is quarantined.")
    args = parser.parse_args()
    try:
        if args.command == "verify-operator":
            verify_trusted_operator(args.source)
        elif args.command == "verify-ci":
            verify_ci(args)
        else:
            values = vars(args)
            command = values.pop("command")
            if command in ("apply-vip-presentation", "verify-vip-presentation"):
                values["vip_presentation"] = True
            if command == "apply":
                values["enable_crypto"] = values["enable_crypto"] == "true"
                values["enable_first_host"] = values["enable_first_host"] == "true"
                if values["enable_first_host"]:
                    require(not values["enable_crypto"], "First host activation cannot be combined with crypto activation.")
                    values["first_host_account_id"] = first_host_account_from_stdin(sys.stdin.buffer)
            elif command in ("apply-seev-webhook", "verify-seev-webhook"):
                values["seev_webhook"] = True
                if command == "apply-seev-webhook":
                    values["seev_webhook_secret"] = seev_webhook_secret_from_stdin(sys.stdin.buffer)

            def interrupted(_number, _frame):
                raise ReleaseError("Release interrupted.")
            signal.signal(signal.SIGTERM, interrupted)
            signal.signal(signal.SIGINT, interrupted)
            deployment = Deployment(**values)
            if command == "verify-seev-webhook":
                result = deployment.verify_seev_webhook()
            elif command == "verify-guest-list-visual":
                result = deployment.verify_guest_list_visual()
            elif command == "verify-table-payments":
                result = deployment.verify_table_payments()
            elif command == "verify-vip-presentation":
                result = deployment.verify_vip_presentation()
            else:
                result = deployment.apply()
            print(json.dumps(result, sort_keys=True))
    except BaseException as exc:
        # Do not print exception chains, commands, systemctl output or config values.
        print(str(exc) if isinstance(exc, ReleaseError) else "Release failed; inspect private evidence.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
