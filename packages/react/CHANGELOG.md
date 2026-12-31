# @loquix/react

## 0.11.0

### Patch Changes

- Updated dependencies [8635b01]
  - @loquix/core@0.11.0

## 0.10.0

### Minor Changes

- 18c72b6: `useSearch` returns `sources`: the sources a provider that searches several of them reports, with their status.

### Patch Changes

- Updated dependencies [18c72b6]
  - @loquix/core@0.10.0

## 0.9.0

### Minor Changes

- 7a58d86: Add `useAgent`, `useSearch` and `useUploads`: React hooks that run the host-free `AgentController`, `SearchController` and `UploadController` for the lifetime of a component. Each returns the controller's state as render values, its methods and the controller itself; handles `dispose()` on unmount and React StrictMode; and always calls the callbacks from the latest render. `useAgent` applies the latest `model`, `params` and `systemPrompt` to the next send and keeps the conversation when the provider changes. `useUploads` also keeps the attachment list for an attachment panel. Import them from `@loquix/react` or, without registering any custom element, from `@loquix/react/hooks`.

### Patch Changes

- Updated dependencies [8942345]
- Updated dependencies [7aa3e41]
- Updated dependencies [b9d8664]
  - @loquix/core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [19ad4b2]
  - @loquix/core@0.8.0

## 0.7.1

### Patch Changes

- Updated dependencies [e20f994]
  - @loquix/core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [db847f7]
  - @loquix/core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [a4b5156]
  - @loquix/core@0.6.0

## 0.5.0

### Minor Changes

- b6cca1c: Add the missing `DropZone` and `ScrollAnchor` wrappers.

  They were the only two components without one, so `@loquix/react` covered 51 of
  the 53 elements `@loquix/core` exports while describing itself as covering all of
  them. Reaching either from React meant dropping to the custom element and wiring
  `ref` and `addEventListener` by hand.

  `DropZone` maps `loquix-drop` to `onDrop` and `ScrollAnchor` maps
  `loquix-scroll-anchor-click` to `onScrollAnchorClick`. Note that `onDrop` on this
  wrapper is the component's files event rather than React's native drag handler —
  the same shadowing the existing `ActionCopy` wrapper applies to `onCopy`.

### Patch Changes

- Updated dependencies [4d85316]
- Updated dependencies [22d0182]
- Updated dependencies [61eee81]
- Updated dependencies [f037b3f]
- Updated dependencies [a0f0121]
- Updated dependencies [a0f0121]
  - @loquix/core@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies [7b6b593]
  - @loquix/core@0.4.1

## 0.4.0

### Minor Changes

- Add smart search primitives for AI-powered knowledge search workflows.
  - Add search input, footer, dialog, anchored panel, generated answer, source filters, result row, and result list components.
  - Add smart search lifecycle states, source/result data types, keyboard footer metadata, and typed search events.
  - Add Storybook docs, recipe examples, accessibility coverage, and behavioral tests for the new search surfaces.
  - Add React wrappers for all smart search components.

### Patch Changes

- Updated dependencies
  - @loquix/core@0.4.0

## 0.3.0

### Minor Changes

- 58729e2: Add five new components for surfacing assistant reasoning and tool use:
  - `loquix-reasoning-block` — collapsible "thinking" panel; streams content
    live; shows formatted duration + token count when done. User toggles
    win over later `status` / `defaultOpen` changes so streaming → done
    doesn't re-open a panel the user collapsed mid-stream.
  - `loquix-tool-call` — single tool call with name, args summary, and an
    expandable body for full args (JSON, cyclic-safe) + result/error.
    Status pill (`Queued`/`Running`/`Done`/`Failed`) with appropriate
    default-open behaviour (running/error open, pending/success closed).
  - `loquix-tool-call-list` — group container for parallel tool calls with
    a localised "Used N tools" header. Counts only direct
    `loquix-tool-call` children, ignoring whitespace and stray wrappers.
  - `loquix-citation-popover` — inline numbered chip with hover/focus
    popover (title, host, snippet). Positioned with `@floating-ui/dom`
    and `autoUpdate()` (cleaned up on close + disconnect). 1-based index;
    Enter/Space activation; description-pattern aria so the chip number
    stays the accessible name.
  - `loquix-source-list` — anchored grid or list of sources under a
    message with 1-based numbering matching citation chips. Emits
    `loquix-source-click` as `cancelable: true` so consumers can intercept
    and override default anchor navigation.

  Adds shared scaffolding:
  - `safeHttpUrl()` helper at `@loquix/core/utility/safe-url` — `http(s):`
    allowlist used by citation-popover and source-list for both URLs and
    favicons. Sources with unsafe URLs render as `<span>` rows (visible
    but inert); favicon images with unsafe URLs fall back to a generic
    link icon. Fully unit-tested.
  - New types: `ReasoningStatus`, `ToolCallStatus`, `SourceListLayout`,
    `Source`.
  - New event detail interfaces and `HTMLElementEventMap` entries for all
    five components.
  - New i18n keys for reasoning / tool-call / tool-call-list /
    citation-popover / source-list (component-namespaced camelCase).
  - New tool-call colour tokens (`--loquix-tool-bg`,
    `--loquix-tool-success-bg`, `--loquix-tool-error-bg`,
    `--loquix-tool-result-bg`, `--loquix-tool-result-border`,
    `--loquix-tool-error-border`) with light + dark theme values.
  - React wrappers in `@loquix/react` for all five components, with typed
    custom-event mappings (`onReasoningToggle`, `onToolCallToggle`,
    `onToolGroupToggle`, `onCitationClick`, `onSourceClick`).

  Plan and code went through 2 rounds of `/codex-review` before
  implementation.

### Patch Changes

- Updated dependencies [58729e2]
  - @loquix/core@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [f1f5ee2]
  - @loquix/core@0.2.0

## 0.1.2

### Patch Changes

- Fix drop zone targeting, user message background, and attachment image previews
- Updated dependencies
  - @loquix/core@0.1.2
