import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { SearchProvider } from '../providers/search-provider.js';
import type { SearchResult, Source } from '../types/index.js';
import { ChangeNotifier, isControllerHost } from '../utility/change-notifier.js';
import { sanitizeTimeoutMs } from './streaming.controller.js';

/** Lifecycle of the results for the current query. */
export type SearchState = 'idle' | 'searching' | 'complete' | 'error';

/**
 * Lifecycle of the AI answer. `loquix-search-answer` has no `idle` state:
 * map `idle` to `complete` (with empty content the answer region stays hidden).
 */
export type SearchAnswerControllerState = 'idle' | 'generating' | 'complete' | 'error';

export interface SearchControllerOptions {
  /**
   * Delay in ms between the last `setQuery()` call and the search it starts.
   * Default: 200. `0` searches on every change.
   */
  debounce?: number;
  /**
   * Abort a search that has not resolved within this many ms. Default:
   * 10_000. Set 0 or `±Infinity` to disable; `NaN` falls back to the default.
   */
  searchTimeout?: number;
  /**
   * Abort an ask whose provider has not returned the stream within this many
   * ms. Default: 60_000. Same sanitizing as `searchTimeout`.
   */
  askTimeout?: number;
  /**
   * Abort the answer stream if no chunk arrives within this many ms.
   * Default: 60_000. Same sanitizing as `searchTimeout`.
   */
  streamIdleTimeout?: number;

  /** Results arrived for `query`. */
  onResults?(results: SearchResult[], query: string): void;
  /** The answer for `query` started streaming. */
  onAnswerStart?(query: string): void;
  /** An answer chunk arrived. */
  onAnswerChunk?(chunk: string, accumulated: string): void;
  /** The answer finished. */
  onAnswerComplete?(answer: string, sources: Source[]): void;
  /** A search or an ask failed. Aborts are not errors. */
  onError?(error: Error, phase: 'search' | 'ask'): void;
}

/** Every value a getter exposes. Changed only through `_update()`. */
interface Snapshot {
  query: string;
  results: SearchResult[];
  state: SearchState;
  error: Error | null;
  answer: string;
  answerSources: Source[];
  answerState: SearchAnswerControllerState;
  answerError: Error | null;
  answerDuration: number | null;
}

function initialSnapshot(): Snapshot {
  return {
    query: '',
    results: [],
    state: 'idle',
    error: null,
    answer: '',
    answerSources: [],
    answerState: 'idle',
    answerError: null,
    answerDuration: null,
  };
}

/** One search call. Superseded or settled runs are ignored when they settle. */
interface SearchRun {
  query: string;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout> | undefined;
  done: boolean;
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * State and lifecycle for search with an optional AI answer.
 *
 * Wire the search components' events to its methods and its getters to their
 * properties: `loquix-change` → `setQuery()`, `loquix-search-submit` →
 * `search()`, `loquix-search-ask` and `loquix-regenerate` → `ask()`.
 *
 * The Lit host is optional. Without one, listen with `subscribe()` and clean
 * up with `dispose()`.
 *
 * @example
 * ```ts
 * const search = new SearchController(provider);
 * search.subscribe(() => {
 *   dialog.results = search.results;
 *   dialog.answerContent = search.answer;
 * });
 * input.addEventListener('loquix-change', e => search.setQuery(e.detail.value));
 * ```
 */
export class SearchController implements ReactiveController {
  private _host: ReactiveControllerHost | undefined;
  private readonly _notifier: ChangeNotifier;
  private readonly _provider: SearchProvider;
  private readonly _options: SearchControllerOptions;
  private readonly _debounce: number;
  private readonly _searchTimeout: number;

  private _s: Snapshot = initialSnapshot();
  /** The query `results` belong to, or `null` before any search completed. */
  private _resultsQuery: string | null = null;
  private _search: SearchRun | null = null;
  private _debounceTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  constructor(provider: SearchProvider, options?: SearchControllerOptions);
  constructor(
    host: ReactiveControllerHost,
    provider: SearchProvider,
    options?: SearchControllerOptions,
  );
  constructor(
    hostOrProvider: ReactiveControllerHost | SearchProvider,
    providerOrOptions?: SearchProvider | SearchControllerOptions,
    maybeOptions?: SearchControllerOptions,
  ) {
    const host = isControllerHost(hostOrProvider) ? hostOrProvider : undefined;
    const provider = host
      ? (providerOrOptions as SearchProvider)
      : (hostOrProvider as SearchProvider);
    const options = (host ? maybeOptions : (providerOrOptions as SearchControllerOptions)) ?? {};
    this._host = host;
    this._notifier = new ChangeNotifier(host);
    this._provider = provider;
    this._options = options;
    const debounce = options.debounce;
    this._debounce =
      typeof debounce === 'number' && Number.isFinite(debounce) ? Math.max(0, debounce) : 200;
    this._searchTimeout = sanitizeTimeoutMs(options.searchTimeout, 10_000);
    host?.addController(this);
  }

  /**
   * Listen for changes. The listener is called with no arguments, once per
   * change, not on subscribe. Returns an unsubscribe function. Bound to the
   * instance, so it can be passed on directly (e.g. to `useSyncExternalStore`).
   */
  readonly subscribe = (listener: () => void): (() => void) => this._notifier.subscribe(listener);

  /**
   * Abort all work, drop every listener and detach from the host, if any.
   * Safe to call more than once. Without a host the controller stays usable
   * (React StrictMode relies on it); with a host, treat it as final.
   */
  dispose(): void {
    this.abort();
    this._notifier.clear();
    this._host?.removeController(this);
    this._host = undefined;
  }

  hostConnected(): void {
    // No-op; searches start explicitly.
  }

  hostDisconnected(): void {
    this.abort();
  }

  // === Getters ===

  /** The current query, trimmed. */
  get query(): string {
    return this._s.query;
  }

  /** Results for the last completed search. A new array on every change. */
  get results(): SearchResult[] {
    return this._s.results;
  }

  get state(): SearchState {
    return this._s.state;
  }

  /** Why the last search failed, while `state` is `'error'`. */
  get error(): Error | null {
    return this._s.error;
  }

  /** The AI answer text streamed so far. */
  get answer(): string {
    return this._s.answer;
  }

  /** Sources the answer cites. */
  get answerSources(): Source[] {
    return this._s.answerSources;
  }

  get answerState(): SearchAnswerControllerState {
    return this._s.answerState;
  }

  /** Why the answer failed, while `answerState` is `'error'`. */
  get answerError(): Error | null {
    return this._s.answerError;
  }

  /** How long the last completed answer took, in ms. */
  get answerDuration(): number | null {
    return this._s.answerDuration;
  }

  // === Methods ===

  /**
   * Set the query as the user types, and search once typing pauses for
   * `debounce` ms. An empty query clears the results without a search.
   */
  setQuery(query: string): void {
    const trimmed = query.trim();
    this._cancelDebounce();
    if (!trimmed) {
      this._clearSearch();
      return;
    }
    this._update({ query: trimmed });
    if (this._debounce === 0) {
      void this._runSearch(trimmed);
      return;
    }
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = undefined;
      void this._runSearch(trimmed);
    }, this._debounce);
  }

  /**
   * Search now, for `query` or the current query, cancelling any pending
   * debounce and in-flight search. Resolves when the search settles; a failed
   * search sets `state` to `'error'` rather than rejecting.
   */
  search(query?: string): Promise<void> {
    const trimmed = (query ?? this._s.query).trim();
    this._cancelDebounce();
    if (!trimmed) {
      this._clearSearch();
      return Promise.resolve();
    }
    return this._runSearch(trimmed);
  }

  /** Answer the current query with AI. Implemented in the ask step. */
  ask(_query?: string): Promise<void> {
    throw new Error('not implemented');
  }

  /**
   * Cancel the pending debounce and abort the in-flight search. `state`
   * returns to `'complete'` if earlier results are still shown, else `'idle'`.
   */
  abort(): void {
    this._cancelDebounce();
    if (this._abortSearch()) {
      this._update({ state: this._resultsQuery === null ? 'idle' : 'complete' });
    }
  }

  /** Abort everything and return to the initial state. */
  reset(): void {
    this._cancelDebounce();
    this._abortSearch();
    this._resultsQuery = null;
    this._update(initialSnapshot());
  }

  // === Internals ===

  private async _runSearch(query: string): Promise<void> {
    this._abortSearch();
    const run: SearchRun = { query, abort: new AbortController(), timer: undefined, done: false };
    this._search = run;

    if (this._searchTimeout > 0) {
      run.timer = setTimeout(() => {
        if (!this._isCurrent(run)) return;
        this._finish(run);
        run.abort.abort(new DOMException('Search timed out', 'TimeoutError'));
        this._failSearch(new Error(`Search timed out after ${this._searchTimeout} ms`));
      }, this._searchTimeout);
    }

    this._update({ query, state: 'searching', error: null });

    let results: SearchResult[];
    try {
      results = await this._provider.search(query, { signal: run.abort.signal });
    } catch (error) {
      if (!this._isCurrent(run)) return;
      this._finish(run);
      this._failSearch(toError(error));
      return;
    }
    if (!this._isCurrent(run)) return;
    this._finish(run);
    const copy = Array.isArray(results) ? [...results] : [];
    this._resultsQuery = query;
    this._update({ results: copy, state: 'complete', error: null });
    this._options.onResults?.(copy, query);
  }

  private _failSearch(error: Error): void {
    this._resultsQuery = null;
    this._update({ results: [], state: 'error', error });
    this._options.onError?.(error, 'search');
  }

  /** Whether `run` is the latest search and has not settled. */
  private _isCurrent(run: SearchRun): boolean {
    return this._search === run && !run.done;
  }

  private _finish(run: SearchRun): void {
    run.done = true;
    clearTimeout(run.timer);
    if (this._search === run) this._search = null;
  }

  /** Abort the in-flight search, if any. Returns whether there was one. */
  private _abortSearch(): boolean {
    const run = this._search;
    if (!run) return false;
    this._finish(run);
    run.abort.abort();
    return true;
  }

  private _cancelDebounce(): void {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = undefined;
  }

  /** Empty query: no search, no results. */
  private _clearSearch(): void {
    this._abortSearch();
    this._resultsQuery = null;
    this._update({ query: '', results: [], state: 'idle', error: null });
  }

  /** Apply `patch`, notifying once if any value changed. */
  private _update(patch: Partial<Snapshot>): void {
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof Snapshot>) {
      const next = patch[key];
      const current = this._s[key];
      if (Object.is(next, current)) continue;
      // Two empty arrays are the same value to a reader.
      if (
        Array.isArray(next) &&
        Array.isArray(current) &&
        next.length === 0 &&
        current.length === 0
      ) {
        continue;
      }
      changed = true;
    }
    if (!changed) return;
    this._s = { ...this._s, ...patch };
    this._notifier.notify();
  }
}
