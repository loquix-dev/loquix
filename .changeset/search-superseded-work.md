---
'@loquix/core': patch
---

`SearchController`: `setQuery()` with a different query now aborts the search still in flight for the previous query, as `SearchOptions.signal` documents, so its results or error never show under the new query. `state` returns to `complete` (earlier results stay shown) or `idle` until the new search starts. A listener that calls `abort()` while `search()` or `ask()` notifies no longer lets the provider be called. `ask()` hands the provider a copy of the results instead of the array the `results` getter returns.
