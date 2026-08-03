# claudecodeui-multica.service resource policy (MUL-6359)

## Canonical version-controlled source

| Role | Path |
|------|------|
| **Canonical unit (new)** | `deploy/systemd/claudecodeui-multica.service` |
| Memory-only drop-in | `deploy/systemd/claudecodeui-multica.service.d/50-resource-policy.conf` |
| Static verifier | `deploy/systemd/scripts/verify-resource-policy.sh` |
| Post-review installer (gated) | `deploy/systemd/scripts/install-resource-policy.sh` |
| Fail-before fixture | `deploy/systemd/fixtures/legacy-claudecodeui-multica.service` |
| Fail-before host capture | `deploy/systemd/evidence/fail-before-20260803.txt` |

### Discovery result

Before this change, **no version-controlled definition existed**. The sole live
source was the unversioned host file:

`/etc/systemd/system/claudecodeui-multica.service` (mtime 2026-04-23)

Not present in the claudecodeui git tree, `/etc/wake`, or zen-config non-archive
manifests at discovery time. This package establishes the VC owner under the
Wake-managed `claudecodeui` tree (`russellweiss/claudecodeui` fork).

## Defect (fail-before)

| Field | Legacy (on-disk unit) | Observed impact |
|-------|----------------------|-----------------|
| `MemoryHigh` | `768M` | Soft reclaim → `mem_cgroup_handle_over_high` stalls |
| `MemoryMax` | `1G` | Hard ceiling below steady Multica load |
| `memory.current` (2026-08-03) | ~1.00–1.06 GiB | Already above legacy Max |
| Temporary runtime override | `MemoryHigh=4G`, `MemoryMax=6G` in `/run/systemd/system.control/...` | Restored API responsiveness; **non-persistent** |
| Sibling precedent | `claudecodeui.service.d/hardening.conf` uses 4G/6G | Same host, same product family |

## Durable resource contract

```
MemoryHigh=4G
MemoryMax=6G
```

Rationale (minimum durable, evidence-bound):

1. Steady `memory.current` already exceeds 1G; legacy High/Max are unsafe.
2. Soft reclaim at High caused control-plane stalls, not clean OOM kills — High
   must sit above Multica peak working set.
3. The only measured post-fault operating envelope on Wake is the temporary
   4G/6G override (issue text mentioned an earlier 2G/3G emergency; live
   observation 2026-08-03 shows 4G/6G).
4. Sibling `claudecodeui` hardening on the same host uses 4G/6G.
5. Host available memory ~67–68 GiB; Max=6G is &lt;10% of available.

Other hardening (`CPUQuota=50%`, `NoNewPrivileges`, etc.) is preserved.

## Static verification (author / CI — no live mutation)

```bash
./deploy/systemd/scripts/verify-resource-policy.sh
```

Expect exit 0. The script:

- asserts candidate High ≥ 4G and Max ≥ 6G with High &lt; Max
- bans legacy `768M` / `1G`
- runs fail-before oracle against the legacy fixture
- optionally runs `systemd-analyze verify` when present
- checks no embedded secrets

## Install (FORBIDDEN until independent review + human authority)

Authoring agents must **not** run the installer or restart the service.

After different-provider review PASS on the exact candidate SHA and explicit
install authority:

```bash
# dry-run
sudo MUL6359_INSTALL_AUTHORIZED=yes \
  ./deploy/systemd/scripts/install-resource-policy.sh dry-run

# preferred: full unit replace + daemon-reload (does NOT restart)
sudo MUL6359_INSTALL_AUTHORIZED=yes \
  ./deploy/systemd/scripts/install-resource-policy.sh full

# alternative: memory drop-in only
sudo MUL6359_INSTALL_AUTHORIZED=yes \
  ./deploy/systemd/scripts/install-resource-policy.sh dropin
```

To apply memory limits **without** restarting active sessions (if the
temporary `/run` override is still present, replace it carefully):

```bash
# after persistent unit/drop-in installed + daemon-reload:
sudo systemctl set-property claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G
# when persistent unit matches, clear temporary overrides on next reboot
# or: sudo systemctl revert claudecodeui-multica.service  # only if safe
```

Coordinated restart (kills sessions — schedule intentionally):

```bash
sudo systemctl restart claudecodeui-multica.service
```

Post-install verify:

```bash
systemctl show claudecodeui-multica.service -p MemoryHigh -p MemoryMax -p MemoryCurrent -p DropInPaths
```

## Rollback

1. Restore backed-up unit from `/var/backups/claudecodeui-multica-mul-6359/`
   (installer writes `claudecodeui-multica.service.<UTC>`).
2. Or re-copy the legacy fixture resource lines (not recommended long-term):

   ```ini
   MemoryMax=1G
   MemoryHigh=768M
   ```

3. `systemctl daemon-reload`
4. Re-apply temporary headroom if control-plane pressure returns:

   ```bash
   sudo systemctl set-property claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G
   ```

5. If drop-in path was used: remove
   `/etc/systemd/system/claudecodeui-multica.service.d/50-resource-policy.conf`
   then `daemon-reload`.

## Forbidden during authoring

- Do not mutate live `/home/multica/claudecodeui` dirty checkout
- Do not restart `claudecodeui-multica.service` or other live services
- Do not stop legitimate CloudCLI / Agy sessions
- Do not persistently install without independent review + authority
- Do not embed or expose credentials (`EnvironmentFile` path only)

## UI gate

Not applicable — systemd resource policy only; no user-visible surface change.
