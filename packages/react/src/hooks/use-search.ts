import { useMemo } from 'react';
import {
  SearchController,
  type SearchAnswerControllerState,
  type SearchControllerOptions,
  type SearchState,
} from '@loquix/core/controllers/search.controller';
import type { SearchProvider } from '@loquix/core/providers/search-provider';
import type { SearchResult, SearchSource, Source } from '@loquix/core';
import {
  latestCallbacks,
  useControllerSnapshot,
  useDisposeOnUnmount,
  useLatest,
} from './internal.js';

const CALLBACKS = [
  'onResults',
  'onAnswerStart',
  'onAnswerChunk',
  'onAnswerComplete',
  'onError',
] as const satisfies readonly (keyof SearchControllerOptions)[];

export interface UseSearchResult {
  /** The current query, trimmed. */
  query: string;
  /** Results for the current query. */
  results: SearchResult[];
  /** The sources a provider that searches several of them reports, with their status. */
  sources: SearchSource[];
  /** Lifecycle of the results. */
  state: SearchState;
  /** Why the last search failed, if it did. */
  error: Error | null;
  /** The AI answer streamed so far. */
  answer: string;
  /** Sources cited by the answer. */
  answerSources: Source[];
  /** Lifecycle of the answer. */
  answerState: SearchAnswerControllerState;
  /** Why the last answer failed, if it did. */
  answerError: Error | null;
  /** How long the last answer took, in ms. */
  answerDuration: number | null;
  setQuery(query: string): void;
  search(query?: string): Promise<void>;
  ask(query?: string): Promise<void>;
  abort(): void;
  reset(): void;
  /** The controller itself, for anything the hook does not expose. */
  controller: SearchController;
}

function read(controller: SearchController) {
  return {
    query: controller.query,
    results: controller.results,
    sources: controller.sources,
    state: controller.state,
    error: controller.error,
    answer: controller.answer,
    answerSources: controller.answerSources,
    answerState: controller.answerState,
    answerError: controller.answerError,
    answerDuration: controller.answerDuration,
  };
}

/**
 * Search, and answer with AI, through a `SearchController` that lives as long
 * as the component. Re-renders on every change.
 *
 * - Callbacks: the latest render's are called; changing them recreates nothing.
 * - Other options (`debounce`, timeouts): read when the controller is created.
 * - Provider: a new one starts over with a new controller and empty state.
 *   Create it outside the component or memoize it.
 * - Unmount aborts the search and the answer in flight.
 */
export function useSearch(
  provider: SearchProvider,
  options?: SearchControllerOptions,
): UseSearchResult {
  const optionsRef = useLatest(options);
  const controller = useMemo(
    () => new SearchController(provider, { ...options, ...latestCallbacks(optionsRef, CALLBACKS) }),
    // Options are read once per provider; callbacks come from optionsRef.
    [provider],
  );
  useDisposeOnUnmount(controller);

  const snapshot = useControllerSnapshot(controller, read);
  const methods = useMemo(
    () => ({
      setQuery: (query: string) => controller.setQuery(query),
      search: (query?: string) => controller.search(query),
      ask: (query?: string) => controller.ask(query),
      abort: () => controller.abort(),
      reset: () => controller.reset(),
    }),
    [controller],
  );
  return { ...snapshot, ...methods, controller };
}
