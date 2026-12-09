# Parse a command with tree-sitter, do not split it on shell operators

The command operator must test what a shell runs, so the permission system needs the commands inside one command string.
A split on `;`, `&&`, `||`, `|`, and newline is the cheap route, and it has five full bypasses.
So the permission system parses the string with `web-tree-sitter` and a vendored `tree-sitter-bash.wasm` grammar file, and it collects one snippet per command node.

## Considered Options

A split on shell operators was measured against eleven inputs under `bash -x`.
Five of them let a command run that the permission system never tested.

| Input | The split produces | What bash runs |
| --- | --- | --- |
| `echo $(PAYLOAD)` | one chunk, which an `echo *` allow rule matches | `PAYLOAD`, then `echo` |
| `PAYLOAD & echo second` | one chunk, because `&` is not in the split set | two commands |
| `(cd /tmp && PAYLOAD)` | `['(cd /tmp', 'PAYLOAD)']` | `cd /tmp`, then `PAYLOAD` |
| `case $x in a) echo A ;; *) PAYLOAD ;; esac` | the arm pattern merges into the command text | `PAYLOAD` when `$x` is not `a` |
| `IFS=";"; cmd="echo;PAYLOAD"; $cmd` | five wrong chunks | `echo PAYLOAD` |

Six further inputs are false alarms, which cover quoting, escaping, heredocs, comments, line continuation, and `||` inside a quote.
A false alarm blocks safe work, so the human writes a wide allow rule, and a wide allow rule misses everything.

Three parser packages were rejected.
`shell-quote` returns a flat token list, which loses the nesting of `$( )`.
`bash-parser` last shipped in 2017, pulls 21 direct dependencies, and parses a heredoc body into live commands.
`mvdan-sh` answers every test case, and its maintainer deprecated it.

The native `tree-sitter-bash` package was rejected for its platform matrix.
It carries six platform prebuilds, and its Linux prebuilds link glibc, so a musl host falls back to a `node-gyp rebuild`.

## Consequences

The permission system pays 11 ms to 12 ms once on the first bash call, and 15 us per call after that, which sits below the host's hook dispatch cost.
The load is lazy, so a session that runs no bash call pays nothing.
The grammar is a 1.3 MB binary file in this repository, so a grammar update is a manual copy.
It sits at `src/vendor/tree-sitter-bash.wasm`, copied from the `tree-sitter-bash` 0.25.1 package.
That package and the tree-sitter runtime carry the MIT license, which asks that its notice travel with every copy, and a binary file carries no notice.
So `src/vendor/LICENSE` holds both notices and the sha256 of the copied file.
A parse error blocks the call, because a command the permission system cannot read must never run.

Three denies follow from the parse, and no rule switches them off.
The first denies a program name that is not a literal word.
The second denies `eval`, `source`, and `.`, because the parser never reads their argument.
The third denies an unresolved expansion in an argument or a redirect target.

`$IFS` indirection defeats every static parser, tree-sitter included.
Only the literal-name deny stops it.

The named fallback is `sh-syntax`, which is the active successor to `mvdan-sh`.
The measurements reproduce from `docs/research/tree-sitter-bash-vs-operator-split.md` on branch `research/tree-sitter-bash-cost`, commit `efb04a4`.
