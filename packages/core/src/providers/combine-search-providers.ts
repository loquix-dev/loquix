/**
 * Search several providers as one: `combineSearchProviders()` runs every
 * provider in parallel and reports each source's progress through
 * `SearchOptions.onProgress`, so `SearchController.sources` and the partial
 * results update as each source answers.
 *
 * @example
 * ```ts
 * const provider = combineSearchProviders(
 *   [
 *     { source: { id: 'docs', name: 'Docs' }, provider: docsSearch },
 *     { source: { id: 'blog', name: 'Blog' }, provider: blogSearch },
 *   ],
 *   { sourceTimeout: 3000, askProvider: docsSearch },
 * );
 * const search = new SearchController(provider);
 * ```
 */

import type { SearchOptions, SearchProvider } from './search-provider.js';
import type { SearchResult, SearchSource } from '../types/index.js';

/** One source of a combined search. */
export interface SearchProviderEntry {
  /** Identity of the source. Results without a `source` are tagged with it. */
  source: { id: string; name: string; icon?: string };
  provider: SearchProvider;
}

/** One source's results, as handed to `CombineSearchOptions.merge`. */
export interface SearchSourceResults {
  /** The source with its current status, count and duration. */
  source: SearchSource;
  /** Its results, tagged with the source. Empty until the source is done. */
  results: SearchResult[];
}

export interface CombineSearchOptions {
  /** The combined provider's `name`. Default: `'Combined'`. */
  name?: string;
  /**
   * A source that has not answered within this many ms is aborted and shown
   * as an error; the search goes on with the others. Default: none. Keep it
   * below `SearchController`'s `searchTimeout`, which fails the whole search.
   */
  sourceTimeout?: number;
  /**
   * Order the results of every source into one list. Called on every report
   * and for the final results. Default: each source's results in entry order.
   */
  merge?(groups: SearchSourceResults[]): SearchResult[];
  /** The provider whose `ask()` answers for the combined search. Without it, there is no `ask()`. */
  askProvider?: SearchProvider;
}

interface Run {
  identity: SearchSource;
  status: 'running' | 'done' | 'error';
  results: SearchResult[];
  count?: number;
  duration?: string;
  error?: unknown;
}

function durationLabel(ms: number): string {
  const rounded = Math.round(ms);
  return rounded < 1000 ? `${rounded}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Search aborted', 'AbortError');
}

const defaultMerge = (groups: SearchSourceResults[]): SearchResult[] =>
  groups.flatMap(group => group.results);

/**
 * Run several search providers in parallel as one `SearchProvider`.
 *
 * A combined provider used as an entry of another shows as one source: its
 * own sources' progress is not passed on. Throws on no entries, on two
 * entries with the same source id, and on an `askProvider` without `ask()`.
 */
export function combineSearchProviders(
  entries: SearchProviderEntry[],
  options: CombineSearchOptions = {},
): SearchProvider {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('combineSearchProviders() needs at least one entry');
  }
  const ids = new Set<string>();
  for (const { source } of entries) {
    if (ids.has(source.id)) {
      throw new Error(`combineSearchProviders() got the source id "${source.id}" twice`);
    }
    ids.add(source.id);
  }
  const { askProvider } = options;
  if (askProvider && typeof askProvider.ask !== 'function') {
    throw new Error(`askProvider "${askProvider.name}" does not implement ask()`);
  }
  const timeout =
    typeof options.sourceTimeout === 'number' &&
    Number.isFinite(options.sourceTimeout) &&
    options.sourceTimeout > 0
      ? options.sourceTimeout
      : 0;
  const merge = options.merge ?? defaultMerge;
  const list = entries.map(entry => ({ ...entry }));

  const combined: SearchProvider = {
    name: options.name ?? 'Combined',

    search(query: string, { signal, onProgress }: SearchOptions): Promise<SearchResult[]> {
      if (signal.aborted) return Promise.reject(abortReason(signal));

      return new Promise<SearchResult[]>((resolve, reject) => {
        let finished = false;
        let firstError: { error: unknown } | null = null;
        const controllers = list.map(() => new AbortController());
        const timers: ReturnType<typeof setTimeout>[] = [];
        const runs: Run[] = list.map(({ source }) => ({
          identity: {
            id: source.id,
            name: source.name,
            ...(source.icon !== undefined ? { icon: source.icon } : {}),
          },
          status: 'running',
          results: [],
        }));

        const groups = (): SearchSourceResults[] =>
          runs.map(run => ({
            source: {
              ...run.identity,
              status: run.status,
              ...(run.count !== undefined ? { count: run.count } : {}),
              ...(run.duration !== undefined ? { duration: run.duration } : {}),
            },
            // A copy: merge may sort in place, and runs keep the originals.
            results: [...run.results],
          }));

        /** Report progress; returns false if that failed the search. */
        const report = (): boolean => {
          if (!onProgress) return true;
          try {
            const current = groups();
            onProgress({ sources: current.map(group => group.source), results: merge(current) });
            return true;
          } catch (error) {
            failAll(error);
            return false;
          }
        };

        const finish = (): void => {
          finished = true;
          timers.forEach(clearTimeout);
          signal.removeEventListener('abort', onAbort);
        };

        const onAbort = (): void => {
          if (finished) return;
          finish();
          controllers.forEach(controller => controller.abort(abortReason(signal)));
          reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });

        /** A throwing `merge` or `onProgress` fails the whole search. */
        const failAll = (error: unknown): void => {
          if (finished) return;
          finish();
          controllers.forEach(controller => controller.abort(error));
          reject(error);
        };

        const settleIfAllDone = (): void => {
          if (runs.some(run => run.status === 'running')) return;
          if (runs.every(run => run.status === 'error')) {
            finish();
            reject(firstError?.error);
            return;
          }
          let results: SearchResult[];
          try {
            results = merge(groups());
          } catch (error) {
            failAll(error);
            return;
          }
          finish();
          resolve(results);
        };

        const fail = (index: number, error: unknown, startedAt: number): void => {
          const run = runs[index];
          run.status = 'error';
          run.duration = durationLabel(performance.now() - startedAt);
          if (!firstError) firstError = { error };
          if (report()) settleIfAllDone();
        };

        // A listener may abort or fail the search on this first report.
        if (!report() || finished) return;

        list.forEach((entry, index) => {
          const run = runs[index];
          const startedAt = performance.now();
          const inner = controllers[index];

          if (timeout > 0) {
            timers[index] = setTimeout(() => {
              if (finished || run.status !== 'running') return;
              const error = new DOMException(
                `${entry.source.name} timed out after ${timeout} ms`,
                'TimeoutError',
              );
              inner.abort(error);
              fail(index, error, startedAt);
            }, timeout);
          }

          new Promise<SearchResult[]>(res =>
            res(entry.provider.search(query, { signal: inner.signal })),
          ).then(
            results => {
              if (finished || run.status !== 'running') return;
              clearTimeout(timers[index]);
              const tagged = (Array.isArray(results) ? results : []).map(result =>
                result.source ? result : { ...result, source: { ...run.identity } },
              );
              run.status = 'done';
              run.results = tagged;
              run.count = tagged.length;
              run.duration = durationLabel(performance.now() - startedAt);
              if (report()) settleIfAllDone();
            },
            error => {
              if (finished || run.status !== 'running') return;
              clearTimeout(timers[index]);
              fail(index, error, startedAt);
            },
          );
        });
      });
    },
  };

  if (askProvider) {
    combined.ask = (query, askOptions) => askProvider.ask!(query, askOptions);
  }
  return combined;
}
