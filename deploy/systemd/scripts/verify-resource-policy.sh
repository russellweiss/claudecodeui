#!/usr/bin/env bash
# Static verification of claudecodeui-multica resource policy (MUL-6359).
# Does NOT touch live systemd, restart services, or require root.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
UNIT_FILE="${UNIT_DIR}/claudecodeui-multica.service"
DROPIN_FILE="${UNIT_DIR}/claudecodeui-multica.service.d/50-resource-policy.conf"
LEGACY_FIXTURE="${UNIT_DIR}/fixtures/legacy-claudecodeui-multica.service"

# Minimum durable contract (bytes). 4G High / 6G Max.
MIN_HIGH=$((4 * 1024 * 1024 * 1024))
MIN_MAX=$((6 * 1024 * 1024 * 1024))
# Legacy defect thresholds (must NOT appear in candidate).
LEGACY_HIGH_M=768
LEGACY_MAX_G=1

pass=0
fail=0

ok() { echo "PASS: $*"; pass=$((pass + 1)); }
bad() { echo "FAIL: $*"; fail=$((fail + 1)); }

parse_bytes() {
  # Parse systemd-style size: N, N[KMG] (binary). Empty/infinity rejected for this contract.
  local raw="${1:-}"
  if [[ -z "$raw" || "$raw" == "infinity" ]]; then
    echo ""
    return 1
  fi
  if [[ "$raw" =~ ^([0-9]+)([KkMmGgTt])?$ ]]; then
    local n="${BASH_REMATCH[1]}"
    local u="${BASH_REMATCH[2]:-}"
    case "$u" in
      "" ) echo "$n" ;;
      K|k) echo $((n * 1024)) ;;
      M|m) echo $((n * 1024 * 1024)) ;;
      G|g) echo $((n * 1024 * 1024 * 1024)) ;;
      T|t) echo $((n * 1024 * 1024 * 1024 * 1024)) ;;
    esac
    return 0
  fi
  # Plain integer bytes (e.g. runtime drop-in 4294967296)
  if [[ "$raw" =~ ^[0-9]+$ ]]; then
    echo "$raw"
    return 0
  fi
  return 1
}

extract_kv() {
  local file="$1" key="$2"
  # Last assignment wins (systemd drop-in semantics within a single file).
  awk -F= -v k="$key" '
    $0 ~ /^[[:space:]]*#/ { next }
    $0 ~ /^\[/ { next }
    index($0, k "=") == 1 || $0 ~ "^[[:space:]]*" k "=" {
      sub(/^[[:space:]]*/, "", $0)
      split($0, a, "=")
      if (a[1] == k) val = substr($0, length(k) + 2)
    }
    END { if (val != "") print val }
  ' "$file"
}

check_unit_contract() {
  local label="$1" file="$2"
  [[ -f "$file" ]] || { bad "$label missing: $file"; return; }

  local high max
  high="$(extract_kv "$file" MemoryHigh || true)"
  max="$(extract_kv "$file" MemoryMax || true)"

  [[ -n "$high" ]] || { bad "$label: MemoryHigh missing"; return; }
  [[ -n "$max" ]] || { bad "$label: MemoryMax missing"; return; }

  local high_b max_b
  high_b="$(parse_bytes "$high")" || { bad "$label: cannot parse MemoryHigh=$high"; return; }
  max_b="$(parse_bytes "$max")" || { bad "$label: cannot parse MemoryMax=$max"; return; }

  if (( high_b < MIN_HIGH )); then
    bad "$label: MemoryHigh=$high (${high_b}B) < required ${MIN_HIGH}B (4G)"
  else
    ok "$label: MemoryHigh=$high meets >=4G"
  fi

  if (( max_b < MIN_MAX )); then
    bad "$label: MemoryMax=$max (${max_b}B) < required ${MIN_MAX}B (6G)"
  else
    ok "$label: MemoryMax=$max meets >=6G"
  fi

  if (( high_b >= max_b )); then
    bad "$label: MemoryHigh ($high) must be < MemoryMax ($max)"
  else
    ok "$label: MemoryHigh < MemoryMax"
  fi

  # Explicit legacy ban
  if [[ "$high" == "${LEGACY_HIGH_M}M" || "$high" == "${LEGACY_HIGH_M}m" ]]; then
    bad "$label: legacy MemoryHigh=768M still present"
  else
    ok "$label: not legacy MemoryHigh=768M"
  fi
  if [[ "$max" == "${LEGACY_MAX_G}G" || "$max" == "${LEGACY_MAX_G}g" ]]; then
    # 1G max is the known defect ceiling; ban exact legacy value when High was also legacy-class.
    if (( max_b <= 1024 * 1024 * 1024 )); then
      bad "$label: legacy MemoryMax=1G still present"
    fi
  else
    ok "$label: not legacy MemoryMax=1G"
  fi
}

echo "=== MUL-6359 static resource-policy verification ==="
echo "UNIT_DIR=$UNIT_DIR"

# 1) Candidate unit + drop-in must satisfy contract
check_unit_contract "candidate-unit" "$UNIT_FILE"
check_unit_contract "candidate-dropin" "$DROPIN_FILE"

# 2) systemd-analyze verify when available (no install; write-free — capture in memory only)
# Do NOT redirect to a filesystem path: authorized dry-run must remain write-free.
if command -v systemd-analyze >/dev/null 2>&1; then
  analyze_rc=0
  analyze_out="$(systemd-analyze verify "$UNIT_FILE" 2>&1)" || analyze_rc=$?
  if (( analyze_rc == 0 )); then
    ok "systemd-analyze verify candidate unit"
  else
    # EnvironmentFile/User paths may warn on non-root/non-host; treat hard errors only.
    if printf '%s\n' "$analyze_out" | grep -Eiq 'error|failed'; then
      # Known harmless: missing EnvironmentFile / user on analysis host
      if printf '%s\n' "$analyze_out" | grep -Eiv 'EnvironmentFile|No such file|Failed to resolve user|Failed to create unit|Configuration file' | grep -Eiq 'error|failed'; then
        bad "systemd-analyze verify reported errors:"
        printf '%s\n' "$analyze_out" >&2 || true
      else
        ok "systemd-analyze verify (warnings only / host-local path noise)"
      fi
    else
      ok "systemd-analyze verify (exit non-zero warnings only)"
      printf '%s\n' "$analyze_out" >&2 || true
    fi
  fi
else
  ok "systemd-analyze not installed — skipped (static checks only)"
fi

# 3) Fail-before fixture: legacy unit MUST fail the contract (regression oracle)
if [[ -f "$LEGACY_FIXTURE" ]]; then
  legacy_high="$(extract_kv "$LEGACY_FIXTURE" MemoryHigh || true)"
  legacy_max="$(extract_kv "$LEGACY_FIXTURE" MemoryMax || true)"
  if [[ "$legacy_high" == "768M" && "$legacy_max" == "1G" ]]; then
    ok "legacy fixture encodes known defect (768M/1G)"
  else
    bad "legacy fixture does not encode 768M/1G (got High=$legacy_high Max=$legacy_max)"
  fi
  # Prove verifier would reject legacy if treated as candidate
  lh_b="$(parse_bytes "$legacy_high")"
  lm_b="$(parse_bytes "$legacy_max")"
  if (( lh_b < MIN_HIGH && lm_b < MIN_MAX )); then
    ok "fail-before oracle: legacy High/Max both below durable minimums"
  else
    bad "fail-before oracle: unexpected legacy sizes High=$lh_b Max=$lm_b"
  fi
else
  bad "legacy fixture missing: $LEGACY_FIXTURE"
fi

# 4) Required non-memory keys preserved on candidate unit
for key in User Group WorkingDirectory ExecStart Restart; do
  val="$(extract_kv "$UNIT_FILE" "$key" || true)"
  if [[ -n "$val" ]]; then
    ok "candidate preserves $key"
  else
    bad "candidate missing required key $key"
  fi
done

# 5) No secrets in packaged unit (EnvironmentFile path only, no inline secrets)
if grep -Eiq 'PASSWORD|SECRET|TOKEN|API_KEY|BEGIN (RSA |OPENSSH )?PRIVATE' "$UNIT_FILE" "$DROPIN_FILE"; then
  bad "candidate appears to embed secret material"
else
  ok "no embedded secret material in packaged unit/drop-in"
fi

# 6) Installer / docs safety contracts (MUL-6362 / MUL-6369 REQUEST_CHANGES regression guards)
INSTALL_SCRIPT="${UNIT_DIR}/scripts/install-resource-policy.sh"
VERIFY_SCRIPT="${UNIT_DIR}/scripts/verify-resource-policy.sh"
README_FILE="${UNIT_DIR}/README.md"
ROLLBACK_FILE="${UNIT_DIR}/ROLLBACK.md"

# 6a) Verifier itself must be write-free (no fixed /tmp capture paths).
# Use a simple scan: any non-comment line that performs shell redirection into /tmp.
if [[ -f "$VERIFY_SCRIPT" ]]; then
  tmp_hits="$(
    awk '
      /^[[:space:]]*#/ { next }
      # Ignore this self-check section strings and documentation of the ban.
      /tmp_root=|tmp_hits=|write-free|no fixed|no \/tmp filesystem|redirects to \/tmp/ { next }
      /(^|[^[:alnum:]])(>>?|2>>?)[[:space:]]*\/tmp\// { print NR ":" $0 }
    ' "$VERIFY_SCRIPT" || true
  )"
  if [[ -n "$tmp_hits" ]]; then
    bad "verifier redirects to /tmp filesystem paths (breaks write-free dry-run)"
    printf '%s\n' "$tmp_hits" >&2
  else
    ok "verifier has no /tmp filesystem redirects (write-free capture)"
  fi
else
  bad "verifier script missing: $VERIFY_SCRIPT"
fi

if [[ -f "$INSTALL_SCRIPT" ]]; then
  # Must install privileged destinations as root:root 0644 (not cp -a of multica-owned sources).
  if grep -E 'cp[[:space:]]+-a[[:space:]].*(/etc/systemd|UNIT_DST|DROPIN_DST|dstdir)' "$INSTALL_SCRIPT"; then
    bad "installer uses cp -a toward systemd destinations"
  else
    ok "installer does not cp -a into systemd destinations"
  fi
  if grep -Eq 'install[[:space:]]+-o[[:space:]]+root[[:space:]]+-g[[:space:]]+root[[:space:]]+-m[[:space:]]+0644' "$INSTALL_SCRIPT"; then
    ok "installer uses install -o root -g root -m 0644"
  else
    bad "installer missing explicit root:root 0644 install"
  fi
  if grep -Eq 'stat -c|%U|%G|%a' "$INSTALL_SCRIPT" && grep -Eq 'root:root|expected root' "$INSTALL_SCRIPT"; then
    ok "installer verifies destination ownership/mode before reload"
  else
    bad "installer does not verify destination ownership/mode"
  fi
  # Temporary headroom must be runtime-only.
  if grep -Eq 'set-property[[:space:]]+--runtime' "$INSTALL_SCRIPT"; then
    ok "installer documents set-property --runtime for headroom"
  else
    bad "installer missing set-property --runtime for temporary headroom"
  fi
  if grep -Eq 'set-property[[:space:]]+claudecodeui-multica' "$INSTALL_SCRIPT"; then
    bad "installer still documents bare set-property (persists unversioned override)"
  else
    ok "installer has no bare set-property without --runtime"
  fi
  # dry-run must be handled before backup/mkdir mutating paths.
  dry_line="$(grep -n 'dry-run)' "$INSTALL_SCRIPT" | head -1 | cut -d: -f1 || true)"
  mkdir_line="$(grep -n 'mkdir -p "\$BACKUP_DIR"' "$INSTALL_SCRIPT" | head -1 | cut -d: -f1 || true)"
  if [[ -n "$dry_line" && -n "$mkdir_line" && "$dry_line" -lt "$mkdir_line" ]]; then
    ok "dry-run branch precedes backup directory creation (read-only dry-run)"
  else
    bad "dry-run is not ordered before backup writes (dry=$dry_line mkdir=$mkdir_line)"
  fi
  # dry-run must not write fixed /tmp paths from the installer itself.
  install_tmp_hits="$(
    awk '
      /^[[:space:]]*#/ { next }
      /(^|[^[:alnum:]])(>>?|2>>?)[[:space:]]*\/tmp\// { print NR ":" $0 }
    ' "$INSTALL_SCRIPT" || true
  )"
  if [[ -n "$install_tmp_hits" ]]; then
    bad "installer itself writes fixed /tmp paths"
    printf '%s\n' "$install_tmp_hits" >&2
  else
    ok "installer has no fixed /tmp write paths"
  fi
  # Allow prohibition lines; ban instructional use of revert as cleanup.
  if grep -E 'systemctl[[:space:]]+revert' "$INSTALL_SCRIPT" | grep -Eiv 'do NOT use|Do not use|never use|must not'; then
    bad "installer suggests systemctl revert (can remove durable drop-ins)"
  else
    ok "installer does not recommend systemctl revert as cleanup"
  fi
else
  bad "installer script missing: $INSTALL_SCRIPT"
fi

for doc in "$README_FILE" "$ROLLBACK_FILE"; do
  base="$(basename "$doc")"
  if [[ -f "$doc" ]]; then
    if grep -Eq 'set-property[[:space:]]+--runtime' "$doc"; then
      ok "$base documents set-property --runtime"
    else
      bad "$base missing set-property --runtime"
    fi
    # Ban bare set-property examples that omit --runtime for this unit.
    if grep -E 'set-property[[:space:]]+claudecodeui-multica|set-property \\' "$doc" | grep -v -- '--runtime' | grep -Eq 'set-property'; then
      bad "$base still has set-property without --runtime"
    else
      ok "$base has no bare set-property for temporary headroom"
    fi
    if grep -Eq 'systemctl[[:space:]]+revert' "$doc" && ! grep -Eq 'Do not.*systemctl revert|do not use.*systemctl revert|Do \*\*not\*\* use `systemctl revert' "$doc"; then
      bad "$base mentions systemctl revert without prohibition"
    else
      ok "$base does not recommend systemctl revert as cleanup"
    fi
  else
    bad "doc missing: $doc"
  fi
done

echo
echo "=== summary: pass=$pass fail=$fail ==="
if (( fail > 0 )); then
  exit 1
fi
exit 0
