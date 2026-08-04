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
DROPIN_SRC="${UNIT_DIR}/claudecodeui-multica.service.d/50-resource-policy.conf"
UNIT_DST="/etc/systemd/system/claudecodeui-multica.service"
DROPIN_DSTDIR="/etc/systemd/system/claudecodeui-multica.service.d"
DROPIN_DST="${DROPIN_DSTDIR}/50-resource-policy.conf"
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

# Validate mode early. dry-run is fully write-free after authorization checks:
# verify-resource-policy.sh captures systemd-analyze in memory only (no /tmp files).
case "$MODE" in
  dry-run)
    "${SCRIPT_DIR}/verify-resource-policy.sh"
    echo "DRY-RUN (read-only) would install with root:root 0644:"
    echo "  full:   $UNIT_SRC -> $UNIT_DST"
    echo "  dropin: $DROPIN_SRC -> $DROPIN_DST"
    if [[ -f "$UNIT_DST" ]]; then
      diff -u "$UNIT_DST" "$UNIT_SRC" || true
    else
      echo "(no live unit at $UNIT_DST yet)"
    fi
    exit 0
    ;;
  full|dropin)
    "${SCRIPT_DIR}/verify-resource-policy.sh"
    ;;
  *)
    echo "Usage: $0 [full|dropin|dry-run]" >&2
    exit 2
    ;;
esac

# Mutating modes only: backup then install as root:root 0644.
ts="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"
if [[ -f "$UNIT_DST" ]]; then
  # Preserve exact live bytes for rollback; destination is under BACKUP_DIR (not systemd load path).
  install -o root -g root -m 0644 "$UNIT_DST" \
    "${BACKUP_DIR}/claudecodeui-multica.service.${ts}"
  echo "Backed up live unit to ${BACKUP_DIR}/claudecodeui-multica.service.${ts}"
fi
if [[ -f "$DROPIN_DST" ]]; then
  install -o root -g root -m 0644 "$DROPIN_DST" \
    "${BACKUP_DIR}/50-resource-policy.conf.${ts}"
  echo "Backed up live drop-in to ${BACKUP_DIR}/50-resource-policy.conf.${ts}"
fi

install_root_0644() {
  local src="$1" dst="$2"
  local dstdir tmp
  dstdir="$(dirname "$dst")"
  mkdir -p "$dstdir"
  # Atomic install: write temp in same directory then rename.
  tmp="${dst}.mul6359.tmp.$$"
  # install(1) sets owner/mode on the new file from src content (does not preserve src ownership).
  install -o root -g root -m 0644 "$src" "$tmp"
  mv -f "$tmp" "$dst"
  # Fail closed if destination is not privileged root:root 0644.
  local owner group mode
  owner="$(stat -c '%U' "$dst")"
  group="$(stat -c '%G' "$dst")"
  mode="$(stat -c '%a' "$dst")"
  if [[ "$owner" != "root" || "$group" != "root" || "$mode" != "644" ]]; then
    echo "Refusing daemon-reload: $dst is ${owner}:${group} mode ${mode}, expected root:root 644" >&2
    exit 1
  fi
  echo "Installed $dst (${owner}:${group} ${mode})"
}

case "$MODE" in
  dropin)
    install_root_0644 "$DROPIN_SRC" "$DROPIN_DST"
    ;;
  full)
    install_root_0644 "$UNIT_SRC" "$UNIT_DST"
    ;;
esac

systemctl daemon-reload
echo "daemon-reload complete."
echo "NOTE: service was NOT restarted."
echo
echo "Optional: apply live cgroup headroom WITHOUT persisting an unversioned override:"
echo "  systemctl set-property --runtime claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G"
echo
echo "Cleanup after durable unit/drop-in matches desired policy (mode-specific):"
echo "  # remove RUNTIME-ONLY temporary headroom (does not touch durable /etc drop-in):"
echo "  rm -f /run/systemd/system.control/claudecodeui-multica.service.d/50-MemoryHigh.conf"
echo "  rm -f /run/systemd/system.control/claudecodeui-multica.service.d/50-MemoryMax.conf"
echo "  systemctl daemon-reload"
echo "  # do NOT use 'systemctl revert' here — it can remove durable drop-ins under /etc too"
echo
echo "Or coordinated restart (kills sessions): systemctl restart claudecodeui-multica.service"
echo "Verify: systemctl show claudecodeui-multica.service -p MemoryHigh -p MemoryMax -p MemoryCurrent -p DropInPaths"
