// Phase 1 — Core Chat
export { MessageAvatar } from './components/MessageAvatar.js';
export { TypingIndicator } from './components/TypingIndicator.js';
export { DisclosureBadge } from './components/DisclosureBadge.js';
export { CaveatNotice } from './components/CaveatNotice.js';
export { ActionButton } from './components/ActionButton.js';
export { ActionCopy } from './components/ActionCopy.js';
export { ActionFeedback } from './components/ActionFeedback.js';
export { ActionEdit } from './components/ActionEdit.js';
export { MessageActions } from './components/MessageActions.js';
export { MessageContent } from './components/MessageContent.js';
export { GenerationControls } from './components/GenerationControls.js';
export { PromptInput } from './components/PromptInput.js';
export { ChatComposer } from './components/ChatComposer.js';
export { MessageItem } from './components/MessageItem.js';
export { MessageList } from './components/MessageList.js';
export { ScrollAnchor } from './components/ScrollAnchor.js';
export { ChatHeader } from './components/ChatHeader.js';
export { ChatContainer } from './components/ChatContainer.js';

// Phase 2 — Wayfinding
export { SuggestionChips } from './components/SuggestionChips.js';
export { WelcomeScreen } from './components/WelcomeScreen.js';
export { FollowUpSuggestions } from './components/FollowUpSuggestions.js';
export { NudgeBanner } from './components/NudgeBanner.js';
export { TemplateCard } from './components/TemplateCard.js';
export { TemplatePicker } from './components/TemplatePicker.js';
export { ExampleGallery } from './components/ExampleGallery.js';

// Phase 3 — Tuning & Shared
export { ComposerToolbar } from './components/ComposerToolbar.js';
export { DropdownSelect } from './components/DropdownSelect.js';
export { DropZone } from './components/DropZone.js';
export { AttachmentChip } from './components/AttachmentChip.js';
export { ModeSelector } from './components/ModeSelector.js';
export { ModelSelector } from './components/ModelSelector.js';
export { AttachmentPanel } from './components/AttachmentPanel.js';
export { ParameterPanel } from './components/ParameterPanel.js';
export { FilterBar } from './components/FilterBar.js';
export { MessageAttachments } from './components/MessageAttachments.js';

// Phase 4 PR #2 — Confidence & Uncertainty
export { ConfidenceIndicator } from './components/ConfidenceIndicator.js';
export { UncertaintyMarker } from './components/UncertaintyMarker.js';
export { DisagreementMarker } from './components/DisagreementMarker.js';
export { FeedbackForm } from './components/FeedbackForm.js';
export { CorrectionInput } from './components/CorrectionInput.js';

// Phase 4 PR #1 — Reasoning & Tool Use
export { ReasoningBlock } from './components/ReasoningBlock.js';
export { ToolCall } from './components/ToolCall.js';
export { ToolCallList } from './components/ToolCallList.js';
export { CitationPopover } from './components/CitationPopover.js';
export { SourceList } from './components/SourceList.js';

// Smart Search
export { SearchInput } from './components/SearchInput.js';
export { SearchFooter } from './components/SearchFooter.js';
export { SearchDialog } from './components/SearchDialog.js';
export { SearchPanel } from './components/SearchPanel.js';
export { SearchAnswer } from './components/SearchAnswer.js';
export { SearchSources } from './components/SearchSources.js';
export { SearchResult } from './components/SearchResult.js';
export { SearchResults } from './components/SearchResults.js';

// Hooks for the host-free controllers
export * from './hooks/index.js';
