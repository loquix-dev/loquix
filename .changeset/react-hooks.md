---
'@loquix/react': minor
---

Add `useAgent`, `useSearch` and `useUploads`: React hooks that run the host-free `AgentController`, `SearchController` and `UploadController` for the lifetime of a component. Each returns the controller's state as render values, its methods and the controller itself; handles `dispose()` on unmount and React StrictMode; and always calls the callbacks from the latest render. `useAgent` applies the latest `model`, `params` and `systemPrompt` to the next send and keeps the conversation when the provider changes. `useUploads` also keeps the attachment list for an attachment panel. Import them from `@loquix/react` or, without registering any custom element, from `@loquix/react/hooks`.
