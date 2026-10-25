#!/bin/sh
# Advisories at high severity or worse against the resolved lockfile.
#
# Reads pnpm-lock.yaml, so it needs pnpm but no install. Accepted advisories
# are listed in pnpm.auditConfig.ignoreGhsas, and the reason for each one is
# recorded in docs/decisions/dependency-history.md.
set -eu

corepack enable
pnpm audit --audit-level=high
