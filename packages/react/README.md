# @loquix/react

React wrappers for [@loquix/core](https://www.npmjs.com/package/@loquix/core) Web Components, and hooks for its controllers.

Built with [@lit/react](https://www.npmjs.com/package/@lit/react) — provides proper React integration with full prop and event binding for all 53 Loquix components.

## Installation

```bash
npm install @loquix/react @loquix/core lit react
```

## Usage

```tsx
import { ChatContainer, ChatHeader, MessageList, MessageItem, ChatComposer } from '@loquix/react';

function App() {
  return (
    <ChatContainer>
      <ChatHeader slot="header" heading="Chat" />
      <MessageList slot="messages">
        <MessageItem role="user" content="Hello!" />
        <MessageItem role="assistant" content="Hi there!" />
      </MessageList>
      <ChatComposer slot="composer" />
    </ChatContainer>
  );
}
```

## Available Components

### Core Chat

`MessageAvatar` · `TypingIndicator` · `DisclosureBadge` · `CaveatNotice` · `ActionButton` · `ActionCopy` · `ActionFeedback` · `ActionEdit` · `MessageActions` · `MessageContent` · `GenerationControls` · `PromptInput` · `ChatComposer` · `MessageItem` · `MessageList` · `ScrollAnchor` · `ChatHeader` · `ChatContainer`

### Wayfinding

`SuggestionChips` · `WelcomeScreen` · `FollowUpSuggestions` · `NudgeBanner` · `TemplateCard` · `TemplatePicker` · `ExampleGallery`

### Tuning & Configuration

`ComposerToolbar` · `DropdownSelect` · `AttachmentChip` · `AttachmentPanel` · `DropZone` · `ModeSelector` · `ModelSelector` · `ParameterPanel` · `FilterBar` · `MessageAttachments`

### Reasoning & Tool Use

`ReasoningBlock` · `ToolCall` · `ToolCallList` · `CitationPopover` · `SourceList` · `ConfidenceIndicator` · `UncertaintyMarker` · `DisagreementMarker`

### Feedback

`FeedbackForm` · `CorrectionInput`

### Smart Search

`SearchInput` · `SearchFooter` · `SearchDialog` · `SearchPanel` · `SearchAnswer` · `SearchSources` · `SearchResult` · `SearchResults`

## Hooks

`useAgent`, `useSearch` and `useUploads` run an `AgentController`, `SearchController` or `UploadController` for as long as the component is mounted. Each returns the controller's state as render values, its methods, and the controller itself.

```tsx
import { useAgent } from '@loquix/react/hooks';
import { MyAgentProvider } from './my-agent-provider';

const provider = new MyAgentProvider();

function Chat() {
  const { messages, currentResponseText, isStreaming, send, abort } = useAgent(provider, {
    model: 'my-model',
  });
  // render messages, call send(text) from the composer, abort() to stop
}
```

The hooks are also exported from `@loquix/react`. Import them from `@loquix/react/hooks` to load the hooks without registering any custom element.

| Hook                             | Returns                                                                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useAgent(provider, options?)`   | `state`, `messages`, `currentResponseText`, `isStreaming`, `send`, `pause`, `resume`, `abort`, `reset`, `setMessages`, `controller`                                                     |
| `useSearch(provider, options?)`  | `query`, `results`, `sources`, `state`, `error`, `answer`, `answerSources`, `answerState`, `answerError`, `answerDuration`, `setQuery`, `search`, `ask`, `abort`, `reset`, `controller` |
| `useUploads(provider, options?)` | `attachments`, `results`, `state`, `activeCount`, `queuedCount`, `add`, `remove`, `retry`, `abortAll`, `reset`, `controller`                                                            |

- **Callbacks** in `options` (`onResponseComplete`, `onResults`, `onUploadComplete`…) are always the ones from the latest render.
- **Other options**: `useAgent` applies the latest render's `model`, `params`, `systemPrompt`, limits and timeouts to the next `send()`. `useSearch` and `useUploads` read theirs when the controller is created.
- **Provider**: create it outside the component or memoize it. `useAgent` swaps a new provider in and keeps the conversation; `useUploads` swaps it in and keeps the finished attachments. Either aborts what is in flight. `useSearch` starts over with a new controller and empty state.
- **Unmount** aborts whatever is in flight.
- **`useUploads`** keeps the attachment list for an `AttachmentPanel`: `add()` lists and uploads, `remove()` stops the upload and forgets its result or error, `abortAll()` unlists what had not finished, `reset()` empties the list. `results` is a new `Map` whenever it changes.

## How It Works

Each wrapper is a thin `createComponent()` call from `@lit/react` that maps the underlying Web Component to a React component. Props, events, and slots work as expected in React — no manual `ref` wiring needed.

## Peer Dependencies

- `react` ^18.0.0 or ^19.0.0

## License

MIT
