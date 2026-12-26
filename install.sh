#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=0
USER_DATA_ARG=()

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --user-data=*) USER_DATA_ARG=(--user-data "${arg#*=}") ;;
    -h|--help)
      echo "Usage: bash install.sh [--dry-run] [--user-data=<Huncrow userData dir>]"
      echo "Installs UTS/UVue language support into Huncrow without modifying the app binary."
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

echo "==> huncrow-uvue-uts installer"
echo "    plugin dir: $ROOT"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is required (>= 18). Install Node.js first." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "ERROR: Node.js >= 18 required, found $(node -v)" >&2
  exit 1
fi
echo "    node:       $(node -v)"

if [ ! -f "$ROOT/node_modules/typescript/lib/typescript.js" ] || [ ! -d "$ROOT/node_modules/prettier" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "    (dry-run) npm dependencies missing; would run npm install"
  else
    echo "==> Installing npm dependencies (typescript, prettier)..."
    (cd "$ROOT" && npm install --omit=dev --no-audit --no-fund)
  fi
fi

ARGS=(--install)
if [ "$DRY_RUN" -eq 1 ]; then ARGS+=(--dry-run); fi
if [ "${#USER_DATA_ARG[@]}" -gt 0 ]; then ARGS+=("${USER_DATA_ARG[@]}"); fi

echo "==> Configuring Huncrow settings and snippets..."
node "$ROOT/scripts/configure.js" "${ARGS[@]}"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "==> Dry-run complete; nothing was written."
else
  echo
  echo "==> Done. Please restart Huncrow to activate .uts / .uvue support."
  echo "    Optional: set HUNCROW_USER_DATA to override the userData directory."
fi
