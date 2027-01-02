# Errors

The permission system fails closed.
Every error blocks the call, and you hear of every error.
Every block reason starts with `Permission System: `, so the model names the source.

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
