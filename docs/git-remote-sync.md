# Optional Git Remote Sync (GitHub / Forgejo)

Distral Docs keeps all canonical Markdown pages and `_schema/` policies in a standard Git repository (`$DATA_DIR/repo`). Remote Git sync is **optional** and never required for local or single-node self-hosting.

## Behavior & Conflict Handling

`GitKnowledgeStore.syncRemote()` implements safe, non-destructive synchronization:

1. **Fetch remote branch:** Runs `git fetch <remote> <branch>`.
2. **Initial push:** If the remote branch does not exist yet, pushes `main` with `--set-upstream`.
3. **Fast-forward pull (`ahead == 0, behind > 0`):** Performs `git merge --ff-only` and immediately rebuilds the derived SQLite search index from the updated canonical files.
4. **Clean push (`ahead > 0, behind == 0`):** Pushes local atomic commits to the remote.
5. **Diverged histories (`ahead > 0, behind > 0`):** **Refuses to force-push or silently auto-merge.** Throws `REMOTE_DIVERGED` (`409`) with exact `ahead` / `behind` commit counts and commit SHAs so an operator or agent can inspect both sides and reconcile explicitly.

## Resolving a `REMOTE_DIVERGED` Conflict

1. Inspect remote changes without modifying local `main`:
   ```bash
   cd "$DATA_DIR/repo"
   git fetch origin
   git log --oneline --left-right --graph HEAD...origin/main
   ```
2. Reconcile overlapping Markdown changes cleanly (preserving `superseded_decisions` and `<!-- human:lock -->` blocks):
   ```bash
   git pull --rebase origin main
   ```
3. Resolve any conflict markers in `wiki/` manually, run `git rebase --continue`, and push:
   ```bash
   git push origin main
   ```
4. If the server is running, restart or trigger an index rebuild so derived SQLite search reflects the reconciled commits.
