#!/bin/sh
# Installs the workspace exactly as the lockfile describes it.
#
# pnpm comes from Corepack, which reads the `packageManager` pin in the root
# package.json, so CI cannot drift from the version developers use. The
# store lives inside the checkout (PNPM_STORE_DIR), where the CI cache saves
# and restores it.
# The root postinstall runs `pnpm build:deps`, so packages/shared is built
# before any job step needs it.
set -eu

corepack enable
echo "node $(node --version), pnpm $(pnpm --version)"
pnpm config set store-dir "${PNPM_STORE_DIR:?PNPM_STORE_DIR must be set}"
pnpm install --frozen-lockfile --prefer-offline
