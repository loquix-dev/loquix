---
'@loquix/core': patch
---

`UploadController` fixes:

- It now notifies `subscribe()` listeners (and the Lit host) on every change to `state`, `activeCount` and `queuedCount`. Before, queuing an upload while every slot was busy, a retry timer re-queuing one, and a failed attempt waiting to retry changed those getters without a notification.
- A failed upload waiting to retry no longer holds its concurrency slot: the next queued upload starts during `retryDelay`. When the timer fires, the retry still waits for a free slot.
- `cancel()` notifies exactly once, and not at all when the id matches nothing in flight, queued or waiting to retry. Before, it could notify two or three times for one cancel.
