# pi-permissions

This permission system decides whether a pi agent may run a tool call.
A human owns the rules, and the permission system applies them before the call runs.
The three decisions are allow, ask, and deny.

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

## The two files

The permission system reads two files.
Both carry the name `pi-permissions.json`.

- The user file sits in the pi agent directory.
  That directory is `$PI_CODING_AGENT_DIR` when the variable is set, and `~/.pi/agent` otherwise.
- The project file sits in `.pi/pi-permissions.json`, under the working directory of the session.

The permission system writes the user file on the first run, and only when that path is absent.
A later run reads what you left there.
So a rule you delete stays deleted, and no key is back-filled.
The permission system never writes the project file, because that path sits inside your repository.

The shipped user file allows the four read-only tools and read-only git.
It denies credential paths, privilege escalation, and a git call that writes a file.
Its `defaultDecision` is `ask`, and its `verbosity` is `normal`.

## The file format

The format is strict JSON. The standard JSON parser reads the file, so the file holds no comment and no trailing comma.
A file that does not parse blocks every call.

A file carries four optional top-level keys.

- `tools` declares a custom tool.
  It is an object, keyed by the tool name.
- `rules` holds the three decision groups, which are `deny`, `ask`, and `allow`.
- `defaultDecision` is `allow`, `deny`, or `ask`.
  The shipped word is `ask`.
- `verbosity` is `quiet`, `normal`, or `verbose`.
  The shipped word is `normal`.

The last two keys belong to the user file alone.
A project file that names `defaultDecision` or `verbosity` fails to load, and the error names the key.
So a repository can neither open every tool nor rewrite your transcript.

Every object in the file rejects an unknown key.
A misspelled key rejects the whole file, so a typo never disarms a tool in silence.

## A tool entry

A tool entry puts a tool in scope.
It holds two keys, and both are required.

- `arg` names the call argument the permission system checks.
- `operator` names the kind of match, which is `command`, `path`, or `glob`.

Seven tool entries live in code, so no file can take one out of scope.

| Tool                            | `arg`     | `operator` |
| ------------------------------- | --------- | ---------- |
| `bash`                          | `command` | `command`  |
| `read`, `edit`, `write`         | `path`    | `path`     |
| `grep`, `find`, `ls`            | `path`    | `path`     |

The `tools` section adds a custom tool only.
A key that names one of the seven built-in tools is a load error.
A built-in entry also wins over a file entry of the same name.

PowerShell carries no entry on purpose.
A bash parse of a PowerShell line is a silent bypass.
So every PowerShell call takes the default decision.

A tool with no entry takes the default decision.
A call that supplies no string under `arg` yields no value, so every rule with a pattern misses it.

A call that names no `arg` key at all warns once per tool per session, because only you can correct the tool entry.
A call that holds a number or an array there warns not, because the value is no missing argument.

## A rule

A rule holds three keys.
The decision group supplies the decision, and the tool entry supplies the operator.

- `tool` is a regex over the tool name.
  It is required.
- `pattern` is a glob over the checked value.
  It is optional.
- `message` is the text a denied call reports.
  It is optional.

The words `arg`, `operator`, and `decision` are not rule keys.

The `tool` regex is anchored at both ends.
So `read|grep` covers those two tools and nothing else.
A regex that does not compile blocks the call.

A rule with no `pattern` matches every call of the tool.
That is how you switch a whole tool on or off.
A regex that names no tool in scope warns at session start.

The operator of the matched tool matches the `pattern`.
So one rule cannot mix a path pattern and a command pattern.

## The decision walk

The three decision groups run in strictness order.
A match stops the walk, so the strictest group wins.
Order inside a group carries no meaning, and you reorder your rules freely.

1. `deny` blocks the call.
2. `ask` opens a dialog.
3. `allow` runs the call with no question.
4. The default decision answers a call that no rule matched.

The groups use two different quantifiers.

- `deny` and `ask` match when any value of the call matches one rule.
- `allow` matches only when every value of the call matches some rule of the group.

The allow quantifier closes the hole where an allowed command carries a second command.
A call that yields zero values satisfies nothing, so it falls through to the default decision.
A value that is not a string matches no operator.

## The pattern match

`picomatch` matches every pattern.
Two flags are in force.

- `dot` is on for all three operators.
  The standard glob skips a segment that starts with a dot, and a deny on the project must catch `.env`.
- `bash` is on for the `command` operator only.
  That flag demotes the slash to an ordinary character, which a command line needs.

A pattern stays anchored under both flags.
So `ls *` misses `lsof`.

## The path operator

The `path` operator normalizes the value of the call, and it normalizes the pattern of the rule once at load.
Both steps read no disk.

- A leading `~` or `~/` becomes your home directory.
- A relative value or a relative pattern gets the working directory in front.
  So a relative pattern means "inside the project".
- A `..` collapses.
  So `./.env` and `src/../.env` reach one rule.

A directory and its contents are two patterns.
The shipped file writes `~/.{ssh,aws,gnupg,kube,docker}` and `~/.{ssh,aws,gnupg,kube,docker}/**` as two rules for that reason.

## The command operator

The permission system parses a bash command before any rule runs.
The parse yields one snippet per command and one snippet per redirect.
A rule then matches one simple line.

- A compound command yields one snippet per command.
  `ls && rm -rf /` is denied on its second snippet.
- A nested command inside `$( )`, a backtick pair, or `<( )` is its own snippet.
- A redirect is its own snippet, written as the shell operator plus its target.
  A redirect is a sibling of its command, so no command pattern sees it.
- An environment prefix drops.
  So `FOO=1 rm -rf /` still hits a deny on `rm *`.
- The quoting drops.
  So `rm "-rf" /` cannot slip past a deny.

Three built-in denies run before any rule, and no file switches them off.

1. A program name that is not a literal word.
   An `$IFS` trick lands there.
2. The names `eval`, `source`, and `.`, because each one runs an unread string.
3. An unresolved expansion in an argument or in a redirect target.
   The message asks you to resend the call with the value written out.

A command that does not parse blocks the call too.
That is correctness, so no rule controls it.

## The two files together

The permission system merges the user file with the project file.

- Each decision group concatenates.
  So a project `allow` rule joins your allow group, and your `deny` group still runs first.
  So your deny rule blocks the call, whatever the project file allows.
- The `tools` sections take a union by key.
  Your entry wins a collision, and the collision warns at session start.
- The project file carries no `defaultDecision` and no `verbosity`.

The permission system reads the project file only when you trust the project.
Without project trust it reads your user file alone.
So a cloned repository cannot widen your rules.

## A worked example

```json
{
  "tools": {
    "fetch": { "arg": "url", "operator": "glob" }
  },
  "rules": {
    "deny": [
      {
        "tool": "read|edit|write|grep|find|ls",
        "pattern": "~/.ssh/**",
        "message": "a key path is out of scope"
      },
      {
        "tool": "bash",
        "pattern": "rm -rf *",
        "message": "a recursive remove is out of scope"
      }
    ],
    "ask": [
      { "tool": "fetch", "pattern": "https://**" }
    ],
    "allow": [
      { "tool": "read|grep|ls" },
      { "tool": "bash", "pattern": "npm {test,run build}*" },
      { "tool": "bash", "pattern": "> build/*" }
    ]
  },
  "defaultDecision": "ask",
  "verbosity": "normal"
}
```

The file reads as follows.

- The `fetch` entry puts a custom tool in scope, and the `glob` operator matches its `url` argument as plain text.
- The first deny rule covers the six path tools.
  It matches `~/.ssh/authorized_keys` through the normalized pattern.
- The ask rule asks about every `https` URL of the `fetch` tool.
- The first allow rule carries no pattern, so those three tools run with no question.
- The command `npm test > build/log` yields two snippets, which are `npm test` and `> build/log`.
  The last two allow rules cover one snippet each, so the call runs.
  Drop either rule and the call falls through to `ask`.

## The transcript

Every decision becomes a session entry, and a renderer prints a line for it.
The two entry types are `pi-permissions:decision` and `pi-permissions:error`.
No second log file lands on your disk.

A decision entry holds the tool call id, the tool name, the verdict, who decided, the source file of the rule, the matched rule verbatim, and the matched value.
The matched value is recorded for an allow too, because a too-wide allow is the case this record exists for.

The collapsed line holds the decision word, the tool name, and the `message` of the rule.
The expanded line adds the `tool` regex and the `pattern`, so you find the rule in your file.
A line never repeats the tool call above it.

The verbosity level filters the display only.
The record holds every decision at every level.

- `quiet` prints every deny and every error.
- `normal` adds every ask.
  An ask cost you a dialog, or it failed for want of one.
- `verbose` adds every allow that no dialog answered.

The command `/permissions-verbosity` sets the level for the running session.
Its three valid words are `quiet`, `normal`, and `verbose`.
The command with no argument reports the current level.

A level change reaches later lines only, because the host redraws no transcript.
A resumed session replays every stored decision at the level then in force.
That replay is the viewer for a past decision.

## A failure

The permission system fails closed.
Every error blocks the call, and you hear of every error.

- A file that does not parse blocks every call.
  The reason names the file and the parse error.
- One bad rule rejects the whole file.
  A bad decision word, a wrong type, a missing required field, an unknown key, and an uncompilable pattern all land there.
- A fault inside the permission system blocks the call and ends the agent loop.
  The reason states that the block is an error, not a refusal.
- A fault in a settings file blocks the call and leaves the loop running, so you can fix the file.

A matched ask rule with no dialog stops the walk and takes the default decision.
An ask default with no dialog resolves to deny.
So an unattended run neither hangs nor opens up.

Four cases warn and leave the permission system running.

1. A rule `tool` regex that matches no tool in scope.
2. A custom tool that both files declare.
3. A failed first-run write.
   The permission system then holds no rule, so every call in scope asks.
4. A call in scope that names no key for its declared `arg`.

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
