---
'@loquix/core': minor
---

`AgentController`, `UploadController` and `StreamingController` no longer need a Lit host. Construct them with the provider (or options) alone, listen with `subscribe()`, and clean up with `dispose()`. The host-first constructors keep working unchanged.
