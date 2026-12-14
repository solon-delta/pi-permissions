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

## Documentation

- [Settings](/docs/settings.md)
- [Operators](/docs/operators.md)
- [Logs](/docs/logs.md)
- [Errors](/docs/errors.md)

## Ceilings

A ceiling is a case the permission system does not cover.
A rule you trust beyond its ceiling protects nothing.

- A glob inside a command misses a text deny, because the shell expands that glob after the permission system runs.
- A bulk read misses a credential deny, because such a call names no credential path.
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

## Upgrade paths

These parts are out of scope today.
The list holds the order they would arrive in.

1. An operand-aware command operator.
2. An `except` key on a deny rule.
3. An `args` list in a tool entry.
4. A `regex` operator.
5. A PowerShell operator with its own grammar.
6. A JSONC dependency, for a human note inside the file.
