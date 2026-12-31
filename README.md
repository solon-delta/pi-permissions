# pi-permissions

This permission system decides whether a pi agent may run a tool call.
A human owns the rules, and the permission system applies them before the call runs.
The three decisions are allow, ask, and deny.
A base assumption to this system is that all ai agents should be viewed as untrusted contractors.
For this reason, the permission policy is based soley on deterministic rules.
No ai must be used to judge the authorization of tool calls.

Read the section "Ceilings" before you trust a rule.
A ceiling names a case the permission system does not cover.

## Install

The pi loader reads an extension folder as it finds it.
It installs no dependency for you.
So a folder you copy in by hand needs one install run.

1. Copy the `pi-permissions` folder to the directory pi loads extensions from.
2. Run one install in the copied folder, for example `npm install`.

The install brings `picomatch`, `web-tree-sitter`, and `typebox`.
All three are runtime dependencies, because the pi installer omits the development set.
The bash grammar is a vendored WASM file in the folder, so the install downloads no grammar.

## The ask in RPC mode

An agent that runs pi in RPC mode gets the ask on the wire.
The permission system sends the same ask it sends in process, so the title and the wording never change with the client.
pi carries it as an `extension_ui_request` record of method `confirm` on stdout, and it waits for an `extension_ui_response` with the matching id on stdin.
See [pi's RPC extension UI docs](https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/rpc.md#extension-ui-protocol) for the protocol itself.

```json
{"type":"extension_ui_request","id":"ui-1","method":"confirm","title":"Permission","message":"Allow the read call on /project/.env?"}
{"type":"extension_ui_response","id":"ui-1","confirmed":true}
```

- `confirmed: true` runs the call.
- `confirmed: false` blocks it.
- `cancelled: true` blocks it, so a dismissed dialog is a deny.

Every ask sends two records, because the human hears of the ask before the dialog opens.
The first is an `extension_ui_request` of method `notify`, which expects no answer.
The second is the `confirm` record above.
So a client answers the record of method `confirm` and shows the other one.

A client that never answers hangs the tool call.
That is the same wait an unanswered dialog gives in process, and it is intended.
The permission system sets no timeout, because a timeout would answer for the absent human.

## Documentation

- [Settings](/docs/settings.md)
- [Operators](/docs/operators.md)
- [Logs](/docs/logs.md)
- [Errors](/docs/errors.md)

## Ceilings

A ceiling is a case the permission system does not cover.
A rule you trust beyond its ceiling protects nothing.

- A glob inside a command misses a text deny, because the shell expands that glob after the permission system runs.
- A search tool reaches a denied file through a pattern whose base is the project.
  `grep`, `find`, and `ls` carry the `file_tree` operator, and that operator skips its containment test for such a pattern.
  So the shipped deny on `**/.env*` denies no search at the project root, and that search reads `.env`.
- A path deny never protects a file from bash.
  Keep a shell away from a file with a narrow allow list, not with a deny list.
- A symlink inside the project defeats a path deny.
  The path operator reads no disk, so it walks no symlink.
- An allowed interpreter reopens arbitrary execution.
  So an allow list must name no interpreter.
- A program named by its full path is a different string.
  So write both forms in a rule.
- A trusted project widens your allow group for anything you did not deny.
- A file written for a later schema version blocks every call.
  So read the release note of a schema change.
- `$IFS` indirection is stopped by the literal-name deny alone.
