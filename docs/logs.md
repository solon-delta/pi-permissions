# Logs

Every decision becomes a session entry, and a renderer prints a line for it.
The two entry types are `pi-permissions:decision` and `pi-permissions:error`.
No second log file lands on your disk.

A decision entry holds the tool call id, the tool name, the verdict, who decided, the source file of the rule, the matched rule verbatim, and the matched value.
The matched value is recorded for an allow too, because a too-wide allow is the case this record exists for.

The collapsed line holds the verdict word, the tool name, and the `message` of the rule.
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
