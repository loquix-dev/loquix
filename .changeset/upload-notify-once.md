---
'@loquix/core': patch
---

`UploadController` notifies once per change in three more places: `abortAll()` and `reset()` no longer notify twice when the state changes, and an upload that finishes (or fails for good) notifies once together with the state change it causes. `abortAll()` with nothing running no longer notifies.
