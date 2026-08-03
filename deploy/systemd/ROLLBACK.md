# Rollback — MUL-6359 claudecodeui-multica resource policy

## Immediate (if install caused a regression)

```bash
# 1) Restore previous unit from installer backup (explicit root:root 0644)
sudo install -o root -g root -m 0644 \
  /var/backups/claudecodeui-multica-mul-6359/claudecodeui-multica.service.<TIMESTAMP> \
  /etc/systemd/system/claudecodeui-multica.service
sudo stat -c '%U:%G %a %n' /etc/systemd/system/claudecodeui-multica.service

# 2) Or remove ONLY the durable drop-in if that path was used
#    (does not touch runtime /run overrides)
sudo rm -f /etc/systemd/system/claudecodeui-multica.service.d/50-resource-policy.conf

# 3) Reload unit configuration
sudo systemctl daemon-reload

# 4) Restore temporary headroom as RUNTIME-ONLY (non-persistent across reboot)
#    Bare set-property WITHOUT --runtime would write an unversioned persistent override.
sudo systemctl set-property --runtime \
  claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G

# 5) Verify
systemctl show claudecodeui-multica.service -p MemoryHigh -p MemoryMax -p MemoryCurrent -p DropInPaths
```

### Runtime-only cleanup (optional)

To clear temporary headroom without removing a durable `/etc` drop-in:

```bash
sudo rm -f /run/systemd/system.control/claudecodeui-multica.service.d/50-MemoryHigh.conf
sudo rm -f /run/systemd/system.control/claudecodeui-multica.service.d/50-MemoryMax.conf
sudo systemctl daemon-reload
```

**Do not** use `systemctl revert claudecodeui-multica.service` for cleanup —
it can remove durable drop-ins under `/etc` as well as runtime ones.

Do **not** restart unless a restart is already approved; `set-property --runtime`
updates live cgroup limits without killing the process.

## Git rollback (candidate branch)

```bash
git revert <candidate-sha>
# or reset the mul-6359 branch if not yet merged
```

## Known-bad legacy values (do not reintroduce long-term)

```
MemoryHigh=768M
MemoryMax=1G
```

These values caused Multica control-plane stalls under load.
