---
'@loquix/adapter-http': patch
---

`createHttpSearchProvider`: an abort while the search response body is still being read now rejects with the abort error instead of an `HttpAgentError` with code `invalid_body`.
