# pi-permissions

## Agent skills

### Issue tracker

Issues live as GitHub issues in `solon-delta/pi-permissions`, driven by the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Worktrees

A worktree sits inside the checkout, and an agent deletes only its own. See `docs/agents/worktrees.md`.

## Toolchain

Use the makefile targets to run the toolchain for actions such as tests, checks, or formatting.
