import { expect } from '@open-wc/testing';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { SearchController } from './search.controller.js';
import type {
  AskOptions,
  AskResponse,
  SearchOptions,
  SearchProvider,
} from '../providers/search-provider.js';
import type { SearchResult, Source } from '../types/index.js';

// === Test helpers ===

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resultsFor(query: string): SearchResult[] {
  return [
    { id: `${query}-1`, title: `${query} one` },
    { id: `${query}-2`, title: `${query} two` },
  ];
}

interface SearchCall {
  query: string;
  options: SearchOptions;
  deferred: Deferred<SearchResult[]>;
}

interface AskCall {
  query: string;
  options: AskOptions;
}

function createStream(chunks: string[], delayMs = 10): ReadableStream<string> {
  return new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        await new Promise(r => setTimeout(r, delayMs));
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

/**
 * Mock provider. `search()` returns a pending promise per call; settle it
 * through `searchCalls[i].deferred`, or set `autoResolve` to answer at once.
 * Unless `ignoreAbort` is set, an aborted signal rejects the call, like fetch.
 */
class MockSearchProvider implements SearchProvider {
  readonly name = 'mock-search';
  searchCalls: SearchCall[] = [];
  askCalls: AskCall[] = [];
  ignoreAbort = false;
  autoResolve = false;
  answerChunks: string[] = ['Hello', ' ', 'World'];
  answerDelayMs = 10;
  answerSources: Source[] | Promise<Source[]> | undefined = undefined;
  askImpl: ((query: string, options: AskOptions) => Promise<AskResponse>) | null = null;

  search(query: string, options: SearchOptions): Promise<SearchResult[]> {
    const d = deferred<SearchResult[]>();
    this.searchCalls.push({ query, options, deferred: d });
    if (!this.ignoreAbort) {
      options.signal.addEventListener('abort', () => d.reject(options.signal.reason), {
        once: true,
      });
    }
    if (this.autoResolve) d.resolve(resultsFor(query));
    return d.promise;
  }

  async ask(query: string, options: AskOptions): Promise<AskResponse> {
    this.askCalls.push({ query, options });
    if (this.askImpl) return this.askImpl(query, options);
    return {
      stream: createStream(this.answerChunks, this.answerDelayMs),
      sources: this.answerSources,
    };
  }
}

function lastCall(provider: MockSearchProvider): SearchCall {
  return provider.searchCalls[provider.searchCalls.length - 1];
}

function countNotifications(controller: SearchController): { count: number } {
  const counter = { count: 0 };
  controller.subscribe(() => counter.count++);
  return counter;
}

function createMockHost(): ReactiveControllerHost & {
  controllers: ReactiveController[];
  updates: number;
} {
  const host = {
    controllers: [] as ReactiveController[],
    updates: 0,
    addController(c: ReactiveController) {
      host.controllers.push(c);
    },
    removeController(c: ReactiveController) {
      host.controllers = host.controllers.filter(x => x !== c);
    },
    requestUpdate() {
      host.updates++;
    },
    updateComplete: Promise.resolve(true),
  };
  return host;
}

// === Query and results ===

describe('SearchController: query and results', () => {
  let provider: MockSearchProvider;

  beforeEach(() => {
    provider = new MockSearchProvider();
  });

  it('works without a host', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    expect(controller.state).to.equal('idle');

    const done = controller.search('lit');
    expect(controller.state).to.equal('searching');
    expect(controller.query).to.equal('lit');

    lastCall(provider).deferred.resolve(resultsFor('lit'));
    await done;

    expect(controller.state).to.equal('complete');
    expect(controller.results).to.deep.equal(resultsFor('lit'));
  });

  it('setQuery debounces', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    controller.setQuery('l');
    await wait(2);
    controller.setQuery('li');
    await wait(2);
    controller.setQuery('lit');
    expect(provider.searchCalls).to.have.length(0);

    await wait(40);
    expect(provider.searchCalls).to.have.length(1);
    expect(provider.searchCalls[0].query).to.equal('lit');
  });

  it('sends the query trimmed', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    void controller.search('  lit  ');
    expect(lastCall(provider).query).to.equal('lit');
    expect(controller.query).to.equal('lit');
  });

  it('empty query clears without calling the provider', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('lit');
    expect(controller.results).to.have.length(2);

    controller.setQuery('   ');
    expect(controller.results).to.deep.equal([]);
    expect(controller.state).to.equal('idle');
    await wait(40);
    expect(provider.searchCalls).to.have.length(1);
  });

  it('search() runs at once and cancels the pending debounce', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    controller.setQuery('a');
    void controller.search('ab');
    expect(provider.searchCalls).to.have.length(1);
    await wait(40);
    expect(provider.searchCalls).to.have.length(1);
    expect(provider.searchCalls[0].query).to.equal('ab');
  });

  it('search() with no argument uses the current query', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    controller.setQuery('lit');
    void controller.search();
    expect(lastCall(provider).query).to.equal('lit');
  });

  it('aborts the in-flight search', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    void controller.search('a');
    const first = lastCall(provider);
    void controller.search('ab');
    expect(first.options.signal.aborted).to.equal(true);
  });

  it('drops a stale result when the provider ignores abort', async () => {
    provider.ignoreAbort = true;
    const controller = new SearchController(provider, { debounce: 20 });
    const first = controller.search('a');
    const second = controller.search('ab');
    provider.searchCalls[1].deferred.resolve(resultsFor('ab'));
    await second;
    provider.searchCalls[0].deferred.resolve(resultsFor('a'));
    await first;

    expect(controller.results).to.deep.equal(resultsFor('ab'));
    expect(controller.query).to.equal('ab');
    expect(controller.state).to.equal('complete');
  });

  it('provider rejection sets error', async () => {
    const errors: Array<[Error, string]> = [];
    const controller = new SearchController(provider, {
      debounce: 20,
      onError: (error, phase) => errors.push([error, phase]),
    });
    const done = controller.search('lit');
    lastCall(provider).deferred.reject(new Error('Search backend down'));
    await done;

    expect(controller.state).to.equal('error');
    expect(controller.error?.message).to.equal('Search backend down');
    expect(controller.results).to.deep.equal([]);
    expect(errors).to.have.length(1);
    expect(errors[0][1]).to.equal('search');
  });

  it('a later successful search clears the error', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    const failed = controller.search('a');
    lastCall(provider).deferred.reject(new Error('nope'));
    await failed;
    const ok = controller.search('ab');
    expect(controller.error).to.equal(null);
    lastCall(provider).deferred.resolve(resultsFor('ab'));
    await ok;
    expect(controller.state).to.equal('complete');
  });

  it('searchTimeout aborts', async () => {
    provider.ignoreAbort = true;
    const controller = new SearchController(provider, { debounce: 20, searchTimeout: 30 });
    void controller.search('lit');
    await wait(60);

    expect(controller.state).to.equal('error');
    expect(controller.error?.message).to.match(/timed out/i);
    expect(lastCall(provider).options.signal.aborted).to.equal(true);
  });

  it('calls onResults', async () => {
    const seen: Array<[SearchResult[], string]> = [];
    const controller = new SearchController(provider, {
      debounce: 20,
      onResults: (results, query) => seen.push([results, query]),
    });
    const done = controller.search('lit');
    lastCall(provider).deferred.resolve(resultsFor('lit'));
    await done;
    expect(seen).to.deep.equal([[resultsFor('lit'), 'lit']]);
  });

  it('results is a new array on every change', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    const before = controller.results;
    await controller.search('lit');
    const after = controller.results;
    expect(after).to.not.equal(before);
    await controller.search('lit');
    expect(controller.results).to.not.equal(after);
  });

  it('notifies exactly once per change', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    const counter = countNotifications(controller);

    const done = controller.search('lit');
    expect(counter.count).to.equal(1); // query + searching, together

    lastCall(provider).deferred.resolve(resultsFor('lit'));
    await done;
    expect(counter.count).to.equal(2); // results + complete, together
  });

  it('does not notify when nothing changes', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    const counter = countNotifications(controller);
    controller.setQuery('');
    controller.abort();
    expect(counter.count).to.equal(0);
  });

  it('dispose during a pending debounce', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    controller.setQuery('a');
    const counter = countNotifications(controller);
    controller.dispose();
    await wait(40);

    expect(provider.searchCalls).to.have.length(0);
    expect(counter.count).to.equal(0);
  });

  it('stays usable after dispose without a host', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    controller.dispose();
    const counter = countNotifications(controller);
    await controller.search('lit');
    expect(controller.state).to.equal('complete');
    expect(counter.count).to.be.greaterThan(0);
  });

  it('with a host', async () => {
    const host = createMockHost();
    const controller = new SearchController(host, provider, { debounce: 20 });
    expect(host.controllers).to.include(controller);

    void controller.search('lit');
    expect(host.updates).to.equal(1);

    const call = lastCall(provider);
    controller.hostDisconnected();
    expect(call.options.signal.aborted).to.equal(true);

    controller.dispose();
    expect(host.controllers).to.not.include(controller);
  });

  it('reset() returns every getter to its initial value and notifies once', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('lit');
    const counter = countNotifications(controller);

    controller.reset();
    expect(counter.count).to.equal(1);
    expect(controller.query).to.equal('');
    expect(controller.results).to.deep.equal([]);
    expect(controller.state).to.equal('idle');
    expect(controller.error).to.equal(null);
    expect(controller.answer).to.equal('');
    expect(controller.answerSources).to.deep.equal([]);
    expect(controller.answerState).to.equal('idle');
    expect(controller.answerError).to.equal(null);
    expect(controller.answerDuration).to.equal(null);
  });

  it('abort() cancels the pending debounce and the in-flight search', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('lit');
    provider.autoResolve = false;

    controller.setQuery('vue');
    controller.abort();
    await wait(40);
    expect(provider.searchCalls).to.have.length(1);

    void controller.search('vue');
    const call = lastCall(provider);
    controller.abort();
    expect(call.options.signal.aborted).to.equal(true);
    expect(controller.state).to.equal('complete');
    expect(controller.results).to.deep.equal(resultsFor('lit'));

    const fresh = new SearchController(provider, { debounce: 20 });
    void fresh.search('x');
    fresh.abort();
    expect(fresh.state).to.equal('idle');
  });
});
