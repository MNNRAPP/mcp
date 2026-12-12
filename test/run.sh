#!/usr/bin/env bash
# Installs the dependency versions this package declares and runs the bridge listen tests.
# The repository package.json uses workspace: devDependencies, so npm install in the
# repo root cannot resolve them. Dependencies are installed in a side directory and linked.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPS="${BROWSERMCP_TEST_DEPS:-/tmp/browsermcp-test-deps}"
mkdir -p "$DEPS"
if [[ ! -d "$DEPS/node_modules/ws" || ! -d "$DEPS/node_modules/tsx" ]]; then
  npm init -y --prefix "$DEPS" >/dev/null
  npm install --ignore-scripts --prefix "$DEPS" \
    ws@8.18.1 \
    zod@3.24.2 \
    zod-to-json-schema@3.24.3 \
    @modelcontextprotocol/sdk@1.8.0 \
    commander@13.1.0 \
    tsx@4.20.6
fi
ln -sfn "$DEPS/node_modules" "$ROOT/node_modules"
cd "$ROOT"
export TSX_TSCONFIG_PATH="$ROOT/test/tsconfig.json"
exec node --import tsx --test --test-concurrency=1 test/bridge-listen.test.ts
