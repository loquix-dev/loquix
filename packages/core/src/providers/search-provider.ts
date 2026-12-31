/**
 * Search Provider — interface for search backend integrations.
 *
 * A provider answers two questions: which documents match a query
 * (`search`), and, optionally, what an AI makes of them (`ask`). The
 * `SearchController` consumes this interface; `@loquix/adapter-http` ships a
 * ready-made provider for HTTP endpoints.
 *
 * @example
 * ```ts
 * import type { SearchProvider } from '@loquix/core';
 *
 * const provider: SearchProvider = {
 *   name: 'docs',
 *   async search(query, { signal }) {
 *     const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal });
 *     return res.json();
 *   },
 * };
 * ```
 */

import type { SearchResult, SearchSource, Source } from '../types/index.js';

/** Options passed to `SearchProvider.search()`. */
export interface SearchOptions {
  /**
   * Aborted when the query is superseded, the search times out, or the
   * controller is aborted or disposed. Forward it to `fetch` or whatever the
   * provider wraps. The controller drops a stale result even if the provider
   * ignores the signal.
   */
  signal: AbortSignal;
  /**
   * Report progress before the returned promise settles: results so far and
   * the status of each source. For providers that search several sources;
   * others ignore it. `SearchController` always passes it. It ignores calls
   * once it has handled the promise's result or the search was superseded. A
   * call made after `resolve()` but before the controller handles the result
   * still lands; the results the promise resolves with then replace it.
   */
  onProgress?(update: SearchProgress): void;
}

/** Progress reported through `SearchOptions.onProgress`. */
export interface SearchProgress {
  /** Every source with its current status. Replaces the previous list. */
  sources?: SearchSource[];
  /**
   * Every result found so far. Replaces the previous partial list; the
   * results the promise resolves with replace it in turn.
   */
  results?: SearchResult[];
}

/** Options passed to `SearchProvider.ask()`. */
export interface AskOptions {
  /** Aborted when the answer is superseded, times out, or is aborted. */
  signal: AbortSignal;
  /**
   * The results currently shown for the same query, best-effort: when the
   * user asks before the search for that query has finished, this is empty.
   * A client-side provider can ground its answer on them; a server-side RAG
   * backend that retrieves its own context can ignore them.
   */
  results: SearchResult[];
}

/** The AI answer returned by `SearchProvider.ask()`. */
export interface AskResponse {
  /** The answer text, streamed as plain-text chunks. */
  stream: ReadableStream<string>;
  /**
   * Sources the answer cites. A promise when the backend sends them
   * mid-stream; resolve it with `[]` if none arrive.
   */
  sources?: Source[] | Promise<Source[]>;
}

/** Contract between the search UI and a search backend. */
export interface SearchProvider {
  /** Human-readable name (e.g. "Pagefind", "Algolia", "HTTP"). */
  readonly name: string;

  /**
   * Return the results for a query.
   *
   * @throws Error on failure (network, auth, rate limit, etc.)
   */
  search(query: string, options: SearchOptions): Promise<SearchResult[]>;

  /**
   * Optional: answer the query with AI. Resolve once the answer starts
   * streaming, not when it ends.
   *
   * @throws Error on failure (network, auth, rate limit, etc.)
   */
  ask?(query: string, options: AskOptions): Promise<AskResponse>;
}
