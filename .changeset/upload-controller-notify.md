---
'@loquix/core': patch
---

`UploadController` now notifies `subscribe()` listeners (and the Lit host) on every change to `state`, `activeCount` and `queuedCount`. Before, queuing an upload while every slot was busy, a retry timer re-queuing one, and a failed attempt waiting to retry changed those getters without a notification.
