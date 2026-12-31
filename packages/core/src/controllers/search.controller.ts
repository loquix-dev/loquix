import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { AskResponse, SearchProgress, SearchProvider } from '../providers/search-provider.js';
import type { SearchResult, SearchSource, Source } from '../types/index.js';
import { ChangeNotifier, isControllerHost } from '../utility/change-notifier.js';
import { StreamingController, sanitizeTimeoutMs } from './streaming.controller.js';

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
  /**
   * The answer finished. `sources` holds the sources known at that moment;
   * sources that arrive later update `answerSources` only.
   */
  onAnswerComplete?(answer: string, sources: Source[]): void;
  /** A search or an ask failed. Aborts are not errors. */
  onError?(error: Error, phase: 'search' | 'ask'): void;
}

/** Every value a getter exposes. Changed only through `_update()`. */
interface Snapshot {
  query: string;
  results: SearchResult[];
  sources: SearchSource[];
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
    sources: [],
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
  /** The provider reported sources for this run through `onProgress`. */
  reportedSources: boolean;
}

/** One ask call. */
interface AskRun {
  query: string;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout> | undefined;
  startedAt: number;
  done: boolean;
  /** Aborted, reset or disposed: nothing from this run may land any more. */
  cancelled: boolean;
}

/** Release a response nobody will read: cancel its stream, swallow its sources. */
function discardResponse(response: AskResponse | undefined): void {
  if (!response || typeof response !== 'object') return;
  const { stream, sources } = response;
  if (stream && typeof stream.cancel === 'function') {
    stream.cancel().catch(() => {});
  }
  if (sources && typeof (sources as Promise<Source[]>).then === 'function') {
    (sources as Promise<Source[]>).then(
      () => {},
      () => {},
    );
  }
}

/** Sources of a run that ended: any source still running gets `status`. */
function settleSources(sources: SearchSource[], status: 'done' | 'error'): SearchSource[] {
  return sources.map(source => (source.status === 'running' ? { ...source, status } : source));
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
  private readonly _askTimeout: number;
  private readonly _streamIdleTimeout: number;
  private readonly _streaming: StreamingController;

  private _s: Snapshot = initialSnapshot();
  /** The query `results` belong to, or `null` before any search completed. */
  private _resultsQuery: string | null = null;
  /** Sources of the last search that completed; shown again when a later one is aborted. */
  private _settledSources: SearchSource[] = [];
  /** Results of the last search that completed (`_resultsQuery`). */
  private _settledResults: SearchResult[] = [];
  private _search: SearchRun | null = null;
  private _debounceTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  private _ask: AskRun | null = null;
  /** The query the current answer belongs to, or `null` with no answer. */
  private _answerQuery: string | null = null;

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
    this._askTimeout = sanitizeTimeoutMs(options.askTimeout, 60_000);
    this._streamIdleTimeout = sanitizeTimeoutMs(options.streamIdleTimeout, 60_000);
    // Built host-free and not subscribed to: every answer change reaches
    // listeners through this controller's own `_update()`, exactly once.
    this._streaming = new StreamingController({
      onChunk: (chunk, accumulated) => {
        const run = this._ask;
        if (!run || run.done) return;
        this._update({ answer: accumulated });
        this._options.onAnswerChunk?.(chunk, accumulated);
      },
      onComplete: fullText => {
        const run = this._ask;
        if (!run || run.done) return;
        this._finishAsk(run);
        this._update({
          answer: fullText,
          answerState: 'complete',
          answerDuration: Math.max(0, performance.now() - run.startedAt),
        });
        this._options.onAnswerComplete?.(fullText, this._s.answerSources);
      },
      onError: error => {
        const run = this._ask;
        if (!run || run.done) return;
        this._finishAsk(run);
        // Idle timeout or a broken stream: tell a signal-aware provider to stop.
        run.abort.abort();
        this._failAsk(error);
      },
    });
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
    this._dropAskRun();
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

  /**
   * Results for the last completed search, or, while a provider reports
   * progress, the results found so far. A new array on every change.
   */
  get results(): SearchResult[] {
    return this._s.results;
  }

  /**
   * The sources the provider reported through `SearchOptions.onProgress`,
   * with their status, count and duration. Empty for a provider that never
   * reports. When a search ends, a source still `running` becomes `done`, or
   * `error` if the search failed.
   */
  get sources(): SearchSource[] {
    return this._s.sources;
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
    if (this._debounce === 0) {
      // One notification: the query joins the search's first update.
      void this._runSearch(trimmed);
      return;
    }
    const patch: Partial<Snapshot> = { query: trimmed, ...this._dropStaleAnswer(trimmed) };
    // A search for another query is superseded now, not when the next one starts.
    if (this._search !== null && this._search.query !== trimmed && this._abortSearch()) {
      Object.assign(patch, this._settledView());
    }
    this._update(patch);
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

  /**
   * Answer `query`, or the current query, with AI. Aborts the previous
   * answer. Resolves once the answer starts streaming, not when it ends; a
   * failure sets `answerState` to `'error'` rather than rejecting.
   *
   * Does not wait for results: the provider gets the results already shown
   * for this query, often none. If this query's search has not run yet (a
   * pending debounce, or a new query), it starts now, beside the answer.
   *
   * @throws Error, synchronously, if the provider has no `ask()` or the
   * query is empty.
   */
  ask(query?: string): Promise<void> {
    const provider = this._provider;
    if (typeof provider.ask !== 'function') {
      throw new Error(`SearchProvider "${provider.name}" does not implement ask()`);
    }
    const trimmed = (query ?? this._s.query).trim();
    if (!trimmed) {
      throw new Error('ask() needs a non-empty query');
    }

    this._abortAsk();
    const run: AskRun = {
      query: trimmed,
      abort: new AbortController(),
      timer: undefined,
      startedAt: performance.now(),
      done: false,
      cancelled: false,
    };
    this._ask = run;
    this._answerQuery = trimmed;
    // The completed results, not the partials of a search still running.
    const results = this._resultsQuery === trimmed ? [...this._settledResults] : [];

    const answerPatch: Partial<Snapshot> = {
      query: trimmed,
      answer: '',
      answerSources: [],
      answerState: 'generating',
      answerError: null,
      answerDuration: null,
    };

    // Results for this query: start the search now unless it already ran or
    // runs. Either way, one notification for the whole call.
    const searching = this._search !== null && this._search.query === trimmed;
    if (this._debounceTimer !== undefined || (!searching && this._resultsQuery !== trimmed)) {
      this._cancelDebounce();
      void this._runSearch(trimmed, answerPatch);
    } else {
      this._update(answerPatch);
    }
    // A listener may have aborted or replaced this answer during that update.
    if (this._ask !== run || run.done) return Promise.resolve();

    if (this._askTimeout > 0) {
      run.timer = setTimeout(() => {
        if (this._ask !== run || run.done) return;
        this._finishAsk(run);
        run.abort.abort(new DOMException('Ask timed out', 'TimeoutError'));
        this._failAsk(new Error(`Ask timed out after ${this._askTimeout} ms`));
      }, this._askTimeout);
    }

    return this._startAnswer(provider, run, results);
  }

  /**
   * Cancel the pending debounce, abort the in-flight search and stop the
   * answer. `state` returns to `'complete'` if earlier results are still
   * shown, else `'idle'`; a stopped answer keeps what streamed and is
   * `'complete'`, or `'idle'` if nothing streamed.
   */
  abort(): void {
    this._cancelDebounce();
    const patch: Partial<Snapshot> = {};
    if (this._abortSearch()) {
      Object.assign(patch, this._settledView());
    }
    if (this._abortAsk()) {
      patch.answerState = this._s.answer ? 'complete' : 'idle';
    }
    this._update(patch);
  }

  /** Abort everything and return to the initial state. */
  reset(): void {
    this._cancelDebounce();
    this._abortSearch();
    this._abortAsk();
    this._dropAskRun();
    this._forgetSettled();
    this._answerQuery = null;
    this._update(initialSnapshot());
  }

  // === Internals ===

  private async _startAnswer(
    provider: SearchProvider,
    run: AskRun,
    results: SearchResult[],
  ): Promise<void> {
    let response: AskResponse;
    try {
      response = await provider.ask!(run.query, { signal: run.abort.signal, results });
    } catch (error) {
      if (this._ask !== run || run.done) return;
      this._finishAsk(run);
      this._failAsk(toError(error));
      return;
    }
    if (this._ask !== run || run.done) {
      // Superseded, aborted or timed out while the provider was answering.
      discardResponse(response);
      return;
    }
    clearTimeout(run.timer);
    run.timer = undefined;

    try {
      if (!response || typeof response.stream?.getReader !== 'function') {
        throw new Error(`SearchProvider "${provider.name}" ask() returned no stream`);
      }
      this._options.onAnswerStart?.(run.query);
    } catch (error) {
      discardResponse(response);
      if (this._ask !== run || run.done) return;
      this._finishAsk(run);
      run.abort.abort();
      this._failAsk(toError(error));
      return;
    }
    if (this._ask !== run || run.done) {
      // onAnswerStart aborted or replaced this answer.
      discardResponse(response);
      return;
    }

    const { sources } = response;
    if (Array.isArray(sources)) {
      this._update({ answerSources: [...sources] });
    } else if (sources && typeof sources.then === 'function') {
      sources.then(
        list => {
          // Late is fine while this is still the answer shown, but not after
          // an abort, reset or dispose.
          if (this._ask !== run || run.cancelled || !Array.isArray(list)) return;
          this._update({ answerSources: [...list] });
        },
        () => {
          // A failed sources channel leaves the answer without sources.
        },
      );
    }

    void this._streaming.connect(response.stream, { idleTimeout: this._streamIdleTimeout });
  }

  /** Forget the current ask run, so nothing it still holds can land. */
  private _dropAskRun(): void {
    if (this._ask) this._ask.cancelled = true;
    this._ask = null;
  }

  private _failAsk(error: Error): void {
    this._update({ answerState: 'error', answerError: error });
    this._options.onError?.(error, 'ask');
  }

  /** Settle `run`: no more timers; it stays `_ask` so its answer remains current. */
  private _finishAsk(run: AskRun): void {
    run.done = true;
    clearTimeout(run.timer);
  }

  /** Abort the answer in progress, if any. Returns whether there was one. */
  private _abortAsk(): boolean {
    const run = this._ask;
    if (!run || run.done) return false;
    run.cancelled = true;
    this._finishAsk(run);
    run.abort.abort();
    this._streaming.abort();
    return true;
  }

  /**
   * For a query change: abort and clear an answer that belongs to another
   * query. Returns the patch to merge into the caller's single update.
   */
  private _dropStaleAnswer(query: string): Partial<Snapshot> {
    if (this._answerQuery === null || this._answerQuery === query) return {};
    this._abortAsk();
    this._dropAskRun();
    this._answerQuery = null;
    return {
      answer: '',
      answerSources: [],
      answerState: 'idle',
      answerError: null,
      answerDuration: null,
    };
  }

  /** Search `query`; `extra` joins the first update, so the caller's change notifies once. */
  private async _runSearch(query: string, extra: Partial<Snapshot> = {}): Promise<void> {
    this._abortSearch();
    const run: SearchRun = {
      query,
      abort: new AbortController(),
      timer: undefined,
      done: false,
      reportedSources: false,
    };
    this._search = run;

    if (this._searchTimeout > 0) {
      run.timer = setTimeout(() => {
        if (!this._isCurrent(run)) return;
        this._finish(run);
        run.abort.abort(new DOMException('Search timed out', 'TimeoutError'));
        this._failSearch(new Error(`Search timed out after ${this._searchTimeout} ms`), run);
      }, this._searchTimeout);
    }

    this._update({
      query,
      // Partial results of a search this one replaced do not stay on screen;
      // the last completed results do, until this search reports or settles.
      // Sources start empty: the old statuses do not describe this search.
      results: this._settledResults,
      sources: [],
      state: 'searching',
      error: null,
      ...this._dropStaleAnswer(query),
      ...extra,
    });
    // A listener may have aborted or replaced this search during that update.
    if (!this._isCurrent(run)) return;

    let results: SearchResult[];
    try {
      results = await this._provider.search(query, {
        signal: run.abort.signal,
        onProgress: update => this._applyProgress(run, update),
      });
    } catch (error) {
      if (!this._isCurrent(run)) return;
      this._finish(run);
      this._failSearch(toError(error), run);
      return;
    }
    if (!this._isCurrent(run)) return;
    this._finish(run);
    const copy = Array.isArray(results) ? [...results] : [];
    const sources = run.reportedSources ? settleSources(this._s.sources, 'done') : [];
    this._resultsQuery = query;
    this._settledResults = copy;
    this._settledSources = sources;
    this._update({ results: copy, sources, state: 'complete', error: null });
    this._options.onResults?.(copy, query);
  }

  /** A progress report from `run`; ignored once it is superseded or settled. */
  private _applyProgress(run: SearchRun, update: SearchProgress): void {
    if (!this._isCurrent(run) || !update || typeof update !== 'object') return;
    const patch: Partial<Snapshot> = {};
    if (Array.isArray(update.sources)) {
      run.reportedSources = true;
      patch.sources = [...update.sources];
    }
    if (Array.isArray(update.results)) {
      patch.results = [...update.results];
    }
    this._update(patch);
  }

  private _failSearch(error: Error, run: SearchRun): void {
    this._forgetSettled();
    const sources = run.reportedSources ? settleSources(this._s.sources, 'error') : [];
    this._update({ results: [], sources, state: 'error', error });
    this._options.onError?.(error, 'search');
  }

  /** What an aborted search leaves on screen: the last completed search, if any. */
  private _settledView(): Partial<Snapshot> {
    return {
      results: this._settledResults,
      sources: this._settledSources,
      state: this._resultsQuery === null ? 'idle' : 'complete',
    };
  }

  private _forgetSettled(): void {
    this._resultsQuery = null;
    this._settledResults = [];
    this._settledSources = [];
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
    this._forgetSettled();
    this._update({
      query: '',
      results: [],
      sources: [],
      state: 'idle',
      error: null,
      ...this._dropStaleAnswer(''),
    });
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
