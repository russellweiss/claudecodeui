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
- checks installer safety contracts (root:root 0644 install, `--runtime` headroom, dry-run read-only)
- checks verifier/installer have no fixed `/tmp` write paths (write-free dry-run)

## Install (FORBIDDEN until independent review + human authority)

Authoring agents must **not** run the installer or restart the service.

After different-provider review PASS on the exact candidate SHA and explicit
install authority:

```bash
# dry-run (read-only: no backup dir, no /etc writes, no /tmp capture files, no daemon-reload)
sudo MUL6359_INSTALL_AUTHORIZED=yes \
  ./deploy/systemd/scripts/install-resource-policy.sh dry-run

# preferred: full unit replace + daemon-reload (does NOT restart)
# installs as root:root 0644 (never cp -a from multica-owned sources)
sudo MUL6359_INSTALL_AUTHORIZED=yes \
  ./deploy/systemd/scripts/install-resource-policy.sh full

# alternative: memory drop-in only (also root:root 0644)
sudo MUL6359_INSTALL_AUTHORIZED=yes \
  ./deploy/systemd/scripts/install-resource-policy.sh dropin
```

### Live headroom (runtime-only, no unversioned persist)

After the durable unit/drop-in is installed and `daemon-reload` has run, you may
align the **running** cgroup without a restart. Use **`--runtime`** so the
override lands only under `/run` and does **not** create a persistent
unversioned file under `/etc`:

```bash
sudo systemctl set-property --runtime \
  claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G
```

Do **not** omit `--runtime` for temporary headroom: bare `systemctl set-property`
persists overrides on disk for future boots (systemd 255+).

### Mode-specific cleanup (never blind `systemctl revert`)

| Goal | Safe action |
|------|-------------|
| Clear **runtime-only** temporary headroom | Remove only `/run/systemd/system.control/claudecodeui-multica.service.d/50-MemoryHigh.conf` and `50-MemoryMax.conf`, then `systemctl daemon-reload` |
| Remove **durable** drop-in install path | Remove only `/etc/systemd/system/claudecodeui-multica.service.d/50-resource-policy.conf`, then `daemon-reload` |
| Restore previous full unit | Copy backup from `/var/backups/claudecodeui-multica-mul-6359/` with `install -o root -g root -m 0644`, then `daemon-reload` |

**Do not** use `systemctl revert claudecodeui-multica.service` for routine
cleanup — it can remove both runtime and durable drop-ins, including the
version-controlled durable path under `/etc`.

Coordinated restart (kills sessions — schedule intentionally):

```bash
sudo systemctl restart claudecodeui-multica.service
```

Post-install verify:

```bash
systemctl show claudecodeui-multica.service -p MemoryHigh -p MemoryMax -p MemoryCurrent -p DropInPaths
stat -c '%U:%G %a %n' /etc/systemd/system/claudecodeui-multica.service
# if drop-in path:
stat -c '%U:%G %a %n' /etc/systemd/system/claudecodeui-multica.service.d/50-resource-policy.conf
```

## Rollback

See [ROLLBACK.md](./ROLLBACK.md) for the full procedure. Summary:

1. Restore backed-up unit from `/var/backups/claudecodeui-multica-mul-6359/`
   with `install -o root -g root -m 0644` (not `cp -a` from an untrusted tree).
2. Or remove only the durable drop-in path if that install mode was used.
3. `systemctl daemon-reload`
4. Re-apply **runtime-only** temporary headroom if needed:

   ```bash
   sudo systemctl set-property --runtime \
     claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G
   ```

## Forbidden during authoring

- Do not mutate live `/home/multica/claudecodeui` dirty checkout
- Do not restart `claudecodeui-multica.service` or other live services
- Do not stop legitimate CloudCLI / Agy sessions
- Do not persistently install without independent review + authority
- Do not embed or expose credentials (`EnvironmentFile` path only)
- Do not use bare `systemctl set-property` (without `--runtime`) for temporary headroom
- Do not use `systemctl revert` as cleanup for this service

## UI gate

Not applicable — systemd resource policy only; no user-visible surface change.
