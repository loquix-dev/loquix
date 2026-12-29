---
'@loquix/core': minor
'@loquix/adapter-http': minor
---

**Search seam.** `@loquix/core` adds `SearchProvider`, the contract between the search components and a search backend (`search()` for results, optional `ask()` for a streamed AI answer with cited sources), and `SearchController`, which owns the query, results and answer: it debounces typing, cancels stale searches and answers, and streams the answer. Like the other controllers it works without a Lit host (`subscribe()`, `dispose()`). `loquix-search-answer` gains an `error` state with an `error` message and a Try again action; `loquix-search-dialog` and `loquix-search-panel` gain `answer-error`, `show-copy` and `show-regenerate`.

`@loquix/adapter-http` adds `createHttpSearchProvider`: a JSON search endpoint (`GET ?q=` by default) and an optional streaming Ask AI endpoint (`POST { query }`, SSE or NDJSON), whose cited sources arrive as an `event: sources` frame or an NDJSON line with a `sources` array. A search response that is not a result list rejects with the new `invalid_body` error code.

`@loquix/adapter-http` now requires `@loquix/core` 0.8.0 or later (peer dependency `>=0.8.0`, was `>=0.6.0`): it uses the `SearchProvider`, `SearchOptions`, `AskOptions` and `AskResponse` types that first ship in 0.8.0.
