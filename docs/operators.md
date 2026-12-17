# Operators

`picomatch` matches every pattern.
Two flags are in force.

- `dot` is on for all four operators.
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

## The file_tree operator

The `file_tree` operator is for a tool whose checked argument names a tree the call reads whole.
The three tools `grep`, `find`, and `ls` read every file under one path.
The operator does what `path` does, and it adds two things.

- A `deny` rule and an `ask` rule also match when the call path contains the files the pattern names.
  The contained set comes from the literal base of the pattern, which is the topmost path the pattern names.
  A brace stops that base, so `~/.{ssh,aws}/**` carries `~` as its base.
  So a deny on `~/.aws/**` denies a search at `~/.aws` and a search at `~`.
- A call that names no path is checked against the working directory, because the host searches there.
  Such a call raises no missing-argument warning, because you have no tool entry to correct.

Two limits keep the operator usable.

- The containment test is skipped when the pattern base is the working directory.
  Such a pattern names files inside the project, and a search of the project is the normal case.
  Without the limit, the shipped deny on `**/.env*` would deny every search at the project root.
- The `allow` group keeps the single test, which is the pattern alone.
  So an allow on `src/**` allows a search of `src`, and it allows no search of the project root.

A call that holds no string under the argument still yields no value.
So every rule with a pattern misses it, and the working directory is no stand-in there.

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
