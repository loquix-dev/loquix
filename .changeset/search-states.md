---
'@loquix/core': minor
---

`<loquix-search-dialog>` and `<loquix-search-panel>` take `SearchController`'s states as they are, so wiring one to the other is plain assignment. `state` takes `'complete'` and `'error'`; a new `error` property carries the failure message, announced in the results region (`part="error"`, `role="alert"`; "Search failed." when empty); `answerState` takes `'idle'`, which hides the built-in answer. Once a search settles, the results region shows even with no results, with "No results found." or the error, so `emptyText` is no longer needed for that. `SearchState` moves to the shared types and `SearchAnswerState` gains `'idle'`; `SearchAnswerControllerState` is now an alias of it.

Existing values keep working. Two type-level changes: code that switches exhaustively over `SearchAnswerState` gets an `'idle'` case to handle, and a complete `LoquixTranslations` object needs the new `searchResults.error` term (`setLocale()` with a partial one is unaffected).

`combineSearchProviders()` throws on two entries with the same source id, starts no provider when a listener aborts on the first report, hands `merge` copies of each source's results, gives each tagged result its own source object, and labels a duration just under a second as "1.0s" instead of "1000ms".
