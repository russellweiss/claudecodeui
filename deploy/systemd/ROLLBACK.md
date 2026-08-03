# Rollback — MUL-6359 claudecodeui-multica resource policy

## Immediate (if install caused a regression)

```bash
# 1) Restore previous unit from installer backup
sudo cp -a /var/backups/claudecodeui-multica-mul-6359/claudecodeui-multica.service.<TIMESTAMP> \
  /etc/systemd/system/claudecodeui-multica.service

# 2) Or remove durable drop-in if that path was used
sudo rm -f /etc/systemd/system/claudecodeui-multica.service.d/50-resource-policy.conf

# 3) Reload
sudo systemctl daemon-reload

# 4) Restore temporary headroom (non-persistent) so control-plane stays healthy
sudo systemctl set-property claudecodeui-multica.service MemoryHigh=4G MemoryMax=6G

# 5) Verify
systemctl show claudecodeui-multica.service -p MemoryHigh -p MemoryMax -p MemoryCurrent -p DropInPaths
```

Do **not** restart unless a restart is already approved; `set-property` updates
live cgroup limits without killing the process.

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
