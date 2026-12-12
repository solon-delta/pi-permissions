# Worktrees

How an agent runs a git worktree in this repository, when several agents build in parallel.

## The worktree sits inside the checkout

Podman mounts the repository path only, because the Makefile passes `-v "$(PWD)":/work`.
So a worktree outside the checkout fails every make target.
The error is `statfs <path>: no such file or directory`.
A path under `/tmp` fails, and a sibling directory of the checkout fails too.

## Use this exact path

```sh
git worktree add .wt-issue_<N> -b feat/issue_<N> <integration-branch>
cp -al node_modules .wt-issue_<N>/node_modules
mkdir -p .wt-issue_<N>/.cache
```

The name carries your ticket number, and the path is flat.
A flat path has no parent directory that two agents share.
Confirm your tip matches the integration branch before you start, and reset onto it if it does not.

`cp -al` hardlinks, so the copy costs nothing and needs no install run.
It works because the worktree and the checkout sit on one filesystem.

`.cache` must exist, because podman refuses a bind mount whose source is missing.
The Makefile creates it for the main checkout only.

## Delete only your own path

```sh
git worktree remove .wt-issue_<N>
```

Never run `rm -rf` on a path you did not create.
Never delete a parent directory that holds another agent's worktree.
One agent removed a shared parent and destroyed another agent's uncommitted work.

Run `git worktree prune` when an agent dies and leaves a registered worktree behind.

## Keep `.wt*/` in `.gitignore`

That one line does three jobs.

- It keeps a worktree out of `git status`, so no agent stages another agent's files.
- It keeps oxlint from reading the nested `oxlint.config.ts`.
  Without it, `make lint` aborts with `Plugin name 'anti-slop' is already registered`.
- It keeps the worktree's own copies out of the lint file set.

The lint target needs no `--disable-nested-config` flag.
The ignore entry alone fixes the duplicate plugin name.
