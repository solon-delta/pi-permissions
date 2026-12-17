# Permissions

This context decides whether a pi agent may run a tool call.
A human owns the policy, and the permission system applies it before the call runs.

## Language

**Permission system**:
The part that reads the policy and reaches a verdict for one tool call.
_Avoid_: gate, guard, checker, the extension

**Policy**:
Every rule of one session, together with the default decision the human set.
The human owns it, and the permission system reads it once per session.
The policy itself answers every tool call of that session with a decision walk.
_Avoid_: settings, config, ruleset, the file

**Rule**:
One entry in a decision group.
A rule names the tools it covers, and it names the pattern a value must match.
_Avoid_: policy, entry, matcher, filter

**Decision group**:
One of the three named groups deny, ask, and allow.
The group supplies the decision for every rule inside it, and order inside a group carries no meaning.
_Avoid_: block, section, list, tier, bucket

**Tool entry**:
The declaration that puts a tool in scope.
It names the call argument to check, and it names the operator that checks the argument.
_Avoid_: tool definition, tool config, registration

**Operator**:
The kind of match a tool entry asks for, which is command, path, file_tree, or glob.
A shell symbol such as `&&` is a shell operator, which is a different thing.
_Avoid_: matcher, comparator, test, mode

**Snippet**:
One unit of a shell command that a rule can match, after the permission system decomposes that command.
A redirect and a nested command are each a snippet of their own.
_Avoid_: fragment, segment, part, token, chunk

**Decision**:
One of the three words allow, ask, and deny.
A decision group carries one, and the human sets the default decision for a call that no rule matched.
_Avoid_: verdict, outcome, result, action

**Decision walk**:
The pass over the three **decision groups** for one tool call, together with what that pass found.
It carries a **decision**, the **rule** that supplied it, and the value that **rule** matched.
_Avoid_: verdict, outcome, result, decision match, resolution

**Verdict**:
The resolved outcome for one tool call, which is allow or deny.
An ask becomes a verdict only after the human answers the dialog.
_Avoid_: decision, outcome, result, judgement

**Block**:
To stop a tool call before it runs.
A deny verdict blocks the call, and every permission error blocks the call too.
_Avoid_: cancel, abort, interrupt, veto
