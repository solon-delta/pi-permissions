# Logs

Every decision becomes a session entry.
The two entry types are `pi-permissions:decision` and `pi-permissions:error`.
No second log file lands on your disk.

A decision entry holds the tool call id, the tool name, the verdict, who decided, the source file of the rule, the matched rule verbatim, and the matched value.
The matched value is recorded for an allow too, because a too-wide allow is the case this record exists for.

The permission system prints no transcript line for a call.
The only display of a decided call is the confirm dialog of an ask, because an
ask waits on a person.
A warning that names a fault in your file still appears, and a crash still
reaches you, so those words keep the name `pi-permissions`.
The tool call itself shows success or failure by its color.
Debug with the session record, which holds one entry per decision and per error.
That record is the viewer for a past decision.

Every blocked call hands the model a reason that starts with `Permission System: `.
The prefix names the source once, so the model can tell a policy block from any other refusal.
