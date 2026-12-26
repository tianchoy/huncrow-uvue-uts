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
      echo "Usage: bash uninstall.sh [--dry-run] [--user-data=<Huncrow userData dir>]"
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

ARGS=(--uninstall)
if [ "$DRY_RUN" -eq 1 ]; then ARGS+=(--dry-run); fi
if [ "${#USER_DATA_ARG[@]}" -gt 0 ]; then ARGS+=("${USER_DATA_ARG[@]}"); fi

echo "==> Uninstalling huncrow-uvue-uts from Huncrow..."
node "$ROOT/scripts/configure.js" "${ARGS[@]}"
echo "==> Done. Restart Huncrow to apply."
