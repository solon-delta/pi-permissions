# Operators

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
