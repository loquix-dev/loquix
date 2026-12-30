---
'@loquix/core': minor
---

Add `UploadController.remove(attachmentId)`: stop the attachment's upload if it is queued, active or waiting on a retry, and forget its result and its error, so `results` and `state` no longer count it. Use it when the user takes an attachment out of the list; `cancel()` still leaves a completed or errored attachment in place.

A cancelled or removed upload that settles late no longer drops a newer upload of the same attachment from `activeCount`.
