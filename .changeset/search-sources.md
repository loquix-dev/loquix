---
'@loquix/core': minor
---

Search several sources at once. `SearchOptions` gets an optional `onProgress(update)` through which a provider reports the results found so far and the status of each source, and `SearchController` exposes those sources as a new `sources` getter, ready for the search dialog's `sources` property. The results the provider resolves with stay final; reports from a superseded or settled search are ignored, and an aborted search brings back the last completed one. Each search starts with no sources, so the statuses of the previous query never show under a new one. A provider that never reports behaves as before.

`combineSearchProviders(entries, options?)` runs several providers in parallel as one: each source shows as running, then done with a count and a duration, or as an error, while results arrive. A failing source, or one slower than `sourceTimeout`, does not fail the search. Results are tagged with their source and merged in entry order unless `merge` says otherwise; `askProvider` supplies `ask()`. The combined provider reports an empty result list as soon as a search starts, so the previous query's results clear at once instead of staying until the first source answers. A `merge` or `onProgress` that throws fails the search with that error.
