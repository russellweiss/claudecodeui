#!/usr/bin/env bash
# OPTIONAL post-review installer for MUL-6359.
# DO NOT run from the authoring agent. Requires:
#   1) independent different-provider review PASS on exact candidate SHA
#   2) explicit human/conductor install authority
#   3) coordinated maintenance window (may daemon-reload; restart is SEPARATE)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
UNIT_SRC="${UNIT_DIR}/claudecodeui-multica.service"
UNIT_DST="/etc/systemd/system/claudecodeui-multica.service"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/claudecodeui-multica-mul-6359}"
MODE="${1:-full}" # full | dropin | dry-run

if [[ "${MUL6359_INSTALL_AUTHORIZED:-}" != "yes" ]]; then
  echo "Refusing install: set MUL6359_INSTALL_AUTHORIZED=yes after independent review + human authority." >&2
  echo "This script was intentionally not executed by the authoring run." >&2
  exit 78 # EX_CONFIG
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Must run as root." >&2
  exit 1
fi

"${SCRIPT_DIR}/verify-resource-policy.sh"

ts="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"
if [[ -f "$UNIT_DST" ]]; then
  cp -a "$UNIT_DST" "${BACKUP_DIR}/claudecodeui-multica.service.${ts}"
  echo "Backed up live unit to ${BACKUP_DIR}/claudecodeui-multica.service.${ts}"
fi

case "$MODE" in
  dry-run)
    echo "DRY-RUN would install:"
    echo "  $UNIT_SRC -> $UNIT_DST"
    diff -u "$UNIT_DST" "$UNIT_SRC" || true
    exit 0
    ;;
  dropin)
    dstdir="/etc/systemd/system/claudecodeui-multica.service.d"
    mkdir -p "$dstdir"
    cp -a "${UNIT_DIR}/claudecodeui-multica.service.d/50-resource-policy.conf" \
      "${dstdir}/50-resource-policy.conf"
    echo "Installed drop-in ${dstdir}/50-resource-policy.conf"
    ;;
  full)
    cp -a "$UNIT_SRC" "$UNIT_DST"
    echo "Installed full unit $UNIT_DST"
    ;;
  *)
    echo "Usage: $0 [full|dropin|dry-run]" >&2
    exit 2
    ;;
esac

systemctl daemon-reload
echo "daemon-reload complete."
echo "NOTE: service was NOT restarted. To apply without killing sessions prefer:"
echo "  systemctl set-property claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G"
echo "  # then later remove /run temporary overrides after persistent unit matches"
echo "Or coordinated: systemctl restart claudecodeui-multica.service"
echo "Verify: systemctl show claudecodeui-multica.service -p MemoryHigh -p MemoryMax -p MemoryCurrent"
