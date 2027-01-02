# Settings

The permission system reads two files.
Both carry the name `pi-permissions.json`.

- The user file sits in the pi agent directory.
  That directory is `$PI_CODING_AGENT_DIR` when the variable is set, and `~/.pi/agent` otherwise.
- The project file sits in `.pi/pi-permissions.json`, under the working directory of the session.

The permission system writes the user file on the first run, and only when that path is absent.
A later run reads what you left there.
So a rule you delete stays deleted, and no key is back-filled.
The permission system never writes the project file, because that path sits inside your repository.

The shipped user file allows the four read-only tools and local git.
It denies credential paths, privilege escalation, and a push that rewrites or removes a remote ref.
A plain push asks, and so does a local call that drops uncommitted work, which is `clean`, `reset`, and `restore`.
Its `defaultDecision` is `ask`.

## Global and Local Settings

The permission system merges the user file with the project file.

- Each decision group concatenates.
  So a project `allow` rule joins your allow group, and your `deny` group still runs first.
  So your deny rule blocks the call, whatever the project file allows.
- The `tools` sections take a union by key.
  Your entry wins a collision, and the collision warns at session start.
- The project file carries no `defaultDecision`.

The permission system reads the project file only when you trust the project.
Without project trust it reads your user file alone.
So a cloned repository cannot widen your rules.

## The file format

The format is strict JSON.
The standard JSON parser reads the file, so the file holds no comment and no trailing comma.
A file that does not parse blocks every call.

A file carries three optional top-level keys.

- `tools` declares a custom tool.
  It is an object, keyed by the tool name.
- `rules` holds the three decision groups, which are `deny`, `ask`, and `allow`.
- `defaultDecision` is `allow`, `deny`, or `ask`.
  The shipped word is `ask`.

`defaultDecision` belongs to the user file alone.
A project file that names it fails to load, and the error names the key.
So a repository cannot open every tool.

Every object in the file rejects an unknown key.
A misspelled key rejects the whole file, so a typo never disarms a tool in silence.
The one exception is the old `verbosity` key.
A file that still holds it loads, and the loader drops the key, so it changes nothing.

## A tool entry

A tool entry puts a tool in scope.
It holds two keys, and both are required.

- `arg` names the call argument the permission system checks.
- `operator` names the kind of match. See [operators](/docs/operators.md).

Seven tool entries live in code, so no file can take one out of scope.

| Tool                    | `arg`     | `operator`  |
| ----------------------- | --------- | ----------- |
| `bash`                  | `command` | `command`   |
| `read`, `edit`, `write` | `path`    | `path`      |
| `grep`, `find`, `ls`    | `path`    | `file_tree` |

The `tools` section adds a custom tool only.
A key that names one of the seven built-in tools is a load error.
A built-in entry also wins over a file entry of the same name.

PowerShell carries no entry on purpose.
A bash parse of a PowerShell line is a silent bypass.
So every PowerShell call takes the default decision.

A tool with no entry takes the default decision.
A call that supplies no string under `arg` yields no value, so every rule with a pattern misses it.

A call that names no `arg` key at all warns once per tool per session, because only you can correct the tool entry.
A `file_tree` call is the one exception, because such a call searches the working directory and your entry is right.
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
  The permission system puts `Permission System: ` in front of it, so the reason names its source.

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
  "defaultDecision": "ask"
}
```

The file reads as follows.

- The `fetch` entry puts a custom tool in scope, and the `glob` operator matches its `url` argument as plain text.
- The first deny rule covers the six file tools.
  It matches `~/.ssh/authorized_keys` through the normalized pattern.
  It also denies `grep` at `~`, because `grep` carries the `file_tree` operator.
- The ask rule asks about every `https` URL of the `fetch` tool.
- The first allow rule carries no pattern, so those three tools run with no question.
- The command `npm test > build/log` yields two snippets, which are `npm test` and `> build/log`.
  The last two allow rules cover one snippet each, so the call runs.
  Drop either rule and the call falls through to `ask`.
