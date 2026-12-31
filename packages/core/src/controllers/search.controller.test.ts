import { expect } from '@open-wc/testing';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { SearchController } from './search.controller.js';
import type {
  AskOptions,
  AskResponse,
  SearchOptions,
  SearchProvider,
} from '../providers/search-provider.js';
import type { SearchResult, SearchSource, Source } from '../types/index.js';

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

// === Ask AI ===

const someSources: Source[] = [
  { title: 'Install', url: 'https://docs.test/install' },
  { title: 'Theming', url: 'https://docs.test/theming' },
];

describe('SearchController: ask', () => {
  let provider: MockSearchProvider;

  beforeEach(() => {
    provider = new MockSearchProvider();
  });

  it('ask streams the answer', async () => {
    provider.answerSources = someSources;
    const completed: Array<[string, Source[]]> = [];
    const started: string[] = [];
    const controller = new SearchController(provider, {
      debounce: 20,
      onAnswerStart: q => started.push(q),
      onAnswerComplete: (answer, sources) => completed.push([answer, sources]),
    });
    const states: string[] = [];
    controller.subscribe(() => {
      if (states[states.length - 1] !== controller.answerState) states.push(controller.answerState);
    });

    await controller.ask('lit');
    expect(controller.answerState).to.equal('generating');
    expect(started).to.deep.equal(['lit']);
    await wait(80);

    expect(controller.answer).to.equal('Hello World');
    expect(controller.answerState).to.equal('complete');
    expect(controller.answerSources).to.deep.equal(someSources);
    expect(controller.answerDuration).to.be.a('number');
    expect(controller.answerDuration).to.be.at.least(0);
    expect(states).to.deep.equal(['generating', 'complete']);
    expect(completed).to.deep.equal([['Hello World', someSources]]);
  });

  it('ask resolves when the stream starts', async () => {
    provider.answerDelayMs = 30;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    expect(controller.answer).to.equal('');
    expect(controller.answerState).to.equal('generating');
  });

  it('streams chunks with one notification each', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    const answers: string[] = [];
    controller.subscribe(() => answers.push(controller.answer));
    await controller.ask('lit');
    await wait(80);
    expect(answers).to.deep.equal(['', 'Hello', 'Hello ', 'Hello World', 'Hello World']);
  });

  it('answerSources from a promise', async () => {
    const sources = deferred<Source[]>();
    provider.answerSources = sources.promise;
    provider.answerDelayMs = 20;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(25);
    const counter = countNotifications(controller);
    sources.resolve(someSources);
    await wait(0);
    expect(controller.answerSources).to.deep.equal(someSources);
    expect(counter.count).to.equal(1);
  });

  it('a rejected sources promise leaves no sources', async () => {
    provider.answerSources = Promise.reject(new Error('no sources'));
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(80);
    expect(controller.answerState).to.equal('complete');
    expect(controller.answerSources).to.deep.equal([]);
  });

  it('ask passes results for the same query only', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('lit');
    await controller.ask('lit');
    expect(provider.askCalls[0].options.results).to.deep.equal(resultsFor('lit'));

    await controller.ask('vue');
    expect(provider.askCalls[1].options.results).to.deep.equal([]);
  });

  it('ask flushes the pending search without resetting the answer', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    controller.setQuery('lit');
    const asked = controller.ask();
    expect(provider.searchCalls).to.have.length(1);
    expect(provider.searchCalls[0].query).to.equal('lit');
    await asked;
    expect(provider.askCalls[0].query).to.equal('lit');
    expect(provider.askCalls[0].options.results).to.deep.equal([]);

    await wait(25);
    const before = controller.answer;
    lastCall(provider).deferred.resolve(resultsFor('lit'));
    await wait(0);
    expect(controller.results).to.deep.equal(resultsFor('lit'));
    expect(controller.answer.startsWith(before)).to.equal(true);
    expect(controller.answerState).to.not.equal('idle');

    await wait(40);
    expect(provider.searchCalls).to.have.length(1); // the debounce did not fire again
    expect(controller.answer).to.equal('Hello World');
  });

  it('ask for a new query also searches it', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('lit');
    await controller.ask('vue');
    expect(controller.query).to.equal('vue');
    expect(lastCall(provider).query).to.equal('vue');
  });

  it('changing the query aborts and clears the answer', async () => {
    provider.answerDelayMs = 15;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(20);
    expect(controller.answer).to.not.equal('');
    const signal = provider.askCalls[0].options.signal;

    const counter = countNotifications(controller);
    controller.setQuery('vue');
    expect(counter.count).to.equal(1); // query and answer reset together
    expect(controller.answer).to.equal('');
    expect(controller.answerState).to.equal('idle');
    expect(signal.aborted).to.equal(true);

    await wait(60);
    expect(controller.answer).to.equal('');
  });

  it('setQuery to the same trimmed query keeps the answer', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(80);
    controller.setQuery(' lit ');
    expect(controller.answer).to.equal('Hello World');
    expect(controller.answerState).to.equal('complete');
  });

  it('an empty query clears the answer', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(80);
    controller.setQuery('');
    expect(controller.answer).to.equal('');
    expect(controller.answerState).to.equal('idle');
  });

  it('a new ask aborts the previous one', async () => {
    provider.answerDelayMs = 15;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(20);
    const firstSignal = provider.askCalls[0].options.signal;

    const second = controller.ask('lit');
    expect(firstSignal.aborted).to.equal(true);
    expect(controller.answer).to.equal('');
    await second;
    await wait(80);
    expect(controller.answer).to.equal('Hello World');
  });

  it('ask without provider.ask throws synchronously', () => {
    const bare: SearchProvider = { name: 'bare', search: async () => [] };
    const controller = new SearchController(bare, { debounce: 20 });
    expect(() => controller.ask('x')).to.throw();
  });

  it('ask with an empty query throws synchronously', () => {
    const controller = new SearchController(provider, { debounce: 20 });
    expect(() => controller.ask('  ')).to.throw();
  });

  it('ask error', async () => {
    const errors: Array<[Error, string]> = [];
    provider.askImpl = async () => {
      throw new Error('LLM down');
    };
    const controller = new SearchController(provider, {
      debounce: 20,
      onError: (error, phase) => errors.push([error, phase]),
    });
    await controller.ask('lit');
    expect(controller.answerState).to.equal('error');
    expect(controller.answerError?.message).to.equal('LLM down');
    expect(errors).to.have.length(1);
    expect(errors[0][1]).to.equal('ask');
  });

  it('a stream that errors mid-way keeps the partial answer', async () => {
    provider.askImpl = async () => ({
      stream: new ReadableStream<string>({
        async start(c) {
          c.enqueue('Partial');
          await wait(10);
          c.error(new Error('connection lost'));
        },
      }),
    });
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(40);
    expect(controller.answer).to.equal('Partial');
    expect(controller.answerState).to.equal('error');
    expect(controller.answerError?.message).to.equal('connection lost');
  });

  it('askTimeout ends in error', async () => {
    provider.askImpl = () => new Promise<AskResponse>(() => {});
    const controller = new SearchController(provider, { debounce: 20, askTimeout: 30 });
    void controller.ask('lit');
    await wait(60);
    expect(controller.answerState).to.equal('error');
    expect(controller.answerError?.message).to.match(/timed out/i);
    expect(provider.askCalls[0].options.signal.aborted).to.equal(true);
  });

  it('streamIdleTimeout ends in error', async () => {
    provider.askImpl = async () => ({ stream: new ReadableStream<string>({ start() {} }) });
    const controller = new SearchController(provider, { debounce: 20, streamIdleTimeout: 30 });
    await controller.ask('lit');
    await wait(80);
    expect(controller.answerState).to.equal('error');
  });

  it('dispose during an ask', async () => {
    provider.answerDelayMs = 15;
    const chunks: string[] = [];
    const controller = new SearchController(provider, {
      debounce: 20,
      onAnswerChunk: chunk => chunks.push(chunk),
    });
    await controller.ask('lit');
    controller.dispose();
    const counter = countNotifications(controller);
    await wait(80);
    expect(chunks).to.deep.equal([]);
    expect(counter.count).to.equal(0);
  });

  it('search error does not touch the answer, and vice versa', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(80);
    const failed = controller.search('lit');
    lastCall(provider).deferred.reject(new Error('search down'));
    await failed;
    expect(controller.state).to.equal('error');
    expect(controller.answer).to.equal('Hello World');
    expect(controller.answerState).to.equal('complete');

    provider.autoResolve = true;
    await controller.search('lit');
    provider.askImpl = async () => {
      throw new Error('LLM down');
    };
    await controller.ask('lit');
    expect(controller.answerState).to.equal('error');
    expect(controller.state).to.equal('complete');
    expect(controller.results).to.deep.equal(resultsFor('lit'));
  });

  it('abort() stops the answer and keeps what streamed', async () => {
    provider.answerDelayMs = 15;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(20);
    controller.abort();
    const partial = controller.answer;
    expect(controller.answerState).to.equal('complete');
    await wait(60);
    expect(controller.answer).to.equal(partial);
  });
});

// === Final review fixes ===

describe('SearchController: review fixes', () => {
  let provider: MockSearchProvider;

  beforeEach(() => {
    provider = new MockSearchProvider();
  });

  it('late sources after reset() do not land', async () => {
    const sources = deferred<Source[]>();
    provider.answerSources = sources.promise;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    controller.reset();
    const counter = countNotifications(controller);
    sources.resolve(someSources);
    await wait(0);
    expect(controller.answerSources).to.deep.equal([]);
    expect(counter.count).to.equal(0);
  });

  it('late sources after dispose() do not reach the host', async () => {
    const sources = deferred<Source[]>();
    provider.answerSources = sources.promise;
    const host = createMockHost();
    const controller = new SearchController(host, provider, { debounce: 20 });
    await controller.ask('lit');
    await wait(80); // the stream completes; sources still pending
    controller.dispose();
    const updates = host.updates;
    sources.resolve(someSources);
    await wait(0);
    expect(host.updates).to.equal(updates);
    expect(controller.answerSources).to.deep.equal([]);
  });

  it('cancels a stale ask response and handles its sources', async () => {
    let cancelled = false;
    const unhandled: unknown[] = [];
    const onUnhandled = (e: PromiseRejectionEvent) => {
      unhandled.push(e.reason);
      e.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandled);
    provider.askImpl = async () => {
      await wait(20); // ignores the signal
      return {
        stream: new ReadableStream<string>({
          cancel() {
            cancelled = true;
          },
        }),
        sources: Promise.reject(new Error('sources failed')),
      };
    };
    const controller = new SearchController(provider, { debounce: 20 });
    void controller.ask('lit');
    controller.abort();
    await wait(60);
    window.removeEventListener('unhandledrejection', onUnhandled);
    expect(cancelled).to.equal(true);
    expect(unhandled).to.deep.equal([]);
  });

  it('streamIdleTimeout aborts the ask signal', async () => {
    provider.askImpl = async () => ({ stream: new ReadableStream<string>({ start() {} }) });
    const controller = new SearchController(provider, { debounce: 20, streamIdleTimeout: 30 });
    await controller.ask('lit');
    await wait(80);
    expect(controller.answerState).to.equal('error');
    expect(provider.askCalls[0].options.signal.aborted).to.equal(true);
  });

  it('a malformed ask response sets error instead of rejecting', async () => {
    provider.askImpl = async () => undefined as unknown as AskResponse;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.ask('lit');
    expect(controller.answerState).to.equal('error');
    expect(controller.answerError).to.be.instanceOf(Error);
  });

  it('a throwing onAnswerStart sets error instead of rejecting', async () => {
    const controller = new SearchController(provider, {
      debounce: 20,
      onAnswerStart: () => {
        throw new Error('callback bug');
      },
    });
    await controller.ask('lit');
    expect(controller.answerState).to.equal('error');
    expect(controller.answerError?.message).to.equal('callback bug');
  });

  it('setQuery with debounce 0 notifies once', async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    const counter = countNotifications(controller);
    controller.setQuery('lit');
    expect(counter.count).to.equal(1);
    expect(controller.state).to.equal('searching');
    expect(controller.query).to.equal('lit');
  });
});

// === Pre-0.9 polish ===

describe('SearchController: superseded work', () => {
  let provider: MockSearchProvider;

  beforeEach(() => {
    provider = new MockSearchProvider();
  });

  it('setQuery to another query aborts the search in flight', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    void controller.search('foo');
    const foo = provider.searchCalls[0];

    controller.setQuery('bar');

    expect(foo.options.signal.aborted).to.equal(true);
    expect(controller.state).to.equal('idle');
    await wait(40);
    expect(lastCall(provider).query).to.equal('bar');
  });

  it('a late result for the previous query never lands', async () => {
    provider.ignoreAbort = true;
    const seen: string[] = [];
    const controller = new SearchController(provider, {
      debounce: 50,
      onResults: (_, query) => seen.push(query),
    });
    void controller.search('foo');
    controller.setQuery('bar');

    provider.searchCalls[0].deferred.resolve(resultsFor('foo'));
    await wait(0);

    expect(controller.results).to.deep.equal([]);
    expect(seen).to.deep.equal([]);
    controller.dispose();
  });

  it('setQuery keeps earlier results and a search for the same query', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('foo');
    provider.autoResolve = false;
    void controller.search('foo bar');
    const inFlight = provider.searchCalls[1];

    controller.setQuery('foo bar');

    expect(inFlight.options.signal.aborted).to.equal(false);
    expect(controller.state).to.equal('searching');
    controller.dispose();
  });

  it('a listener that aborts inside search() stops the provider call', async () => {
    const controller = new SearchController(provider, { debounce: 20 });
    controller.subscribe(() => {
      if (controller.state === 'searching') controller.abort();
    });

    await controller.search('lit');

    expect(provider.searchCalls).to.have.length(0);
    expect(controller.state).to.equal('idle');
  });

  it('a listener that aborts inside ask() stops both provider calls', async () => {
    const controller = new SearchController(provider, { debounce: 20, askTimeout: 30 });
    controller.subscribe(() => {
      if (controller.answerState === 'generating') controller.abort();
    });

    await controller.ask('lit');
    await wait(60);

    expect(provider.askCalls).to.have.length(0);
    expect(provider.searchCalls).to.have.length(0);
    expect(controller.answerState).to.equal('idle');
  });

  it('ask() hands the provider a copy of the results', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 20 });
    await controller.search('lit');

    await controller.ask('lit');

    const given = provider.askCalls[0].options.results;
    expect(given).to.deep.equal(controller.results);
    expect(given).to.not.equal(controller.results);
    controller.dispose();
  });
});

// === Progress from providers that fan out ===

const docs: SearchSource = { id: 'docs', name: 'Docs' };
const blog: SearchSource = { id: 'blog', name: 'Blog' };

function report(call: SearchCall, update: Parameters<NonNullable<SearchOptions['onProgress']>>[0]) {
  call.options.onProgress?.(update);
}

describe('SearchController: progress', () => {
  let provider: MockSearchProvider;

  beforeEach(() => {
    provider = new MockSearchProvider();
  });

  it('sources is empty initially and for a provider that never reports', async () => {
    provider.autoResolve = true;
    const controller = new SearchController(provider, { debounce: 0 });
    expect(controller.sources).to.deep.equal([]);
    await controller.search('lit');
    expect(controller.sources).to.deep.equal([]);
    expect(controller.state).to.equal('complete');
  });

  it('a failure without any report leaves sources empty', async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    const done = controller.search('lit');
    lastCall(provider).deferred.reject(new Error('down'));
    await done;
    expect(controller.state).to.equal('error');
    expect(controller.sources).to.deep.equal([]);
  });

  it('passes onProgress to the provider', () => {
    const controller = new SearchController(provider);
    void controller.search('lit');
    expect(lastCall(provider).options.onProgress).to.be.a('function');
    controller.dispose();
  });

  it('a report updates results and sources while searching, once per report', () => {
    const seen: SearchResult[][] = [];
    const controller = new SearchController(provider, { onResults: r => seen.push(r) });
    void controller.search('lit');
    const counter = countNotifications(controller);

    report(lastCall(provider), {
      sources: [
        { ...docs, status: 'done', count: 1 },
        { ...blog, status: 'running' },
      ],
      results: [{ title: 'Docs hit', source: docs }],
    });

    expect(controller.state).to.equal('searching');
    expect(controller.results).to.deep.equal([{ title: 'Docs hit', source: docs }]);
    expect(controller.sources.map(s => s.status)).to.deep.equal(['done', 'running']);
    expect(counter.count).to.equal(1);
    expect(seen).to.have.length(0);
    controller.dispose();
  });

  it('a report with only sources keeps the results', () => {
    const controller = new SearchController(provider);
    void controller.search('lit');
    report(lastCall(provider), { results: [{ title: 'a' }] });
    report(lastCall(provider), { sources: [{ ...docs, status: 'running' }] });
    expect(controller.results).to.deep.equal([{ title: 'a' }]);
    expect(controller.sources).to.have.length(1);
    controller.dispose();
  });

  it('the resolved results replace the partials and running sources become done', async () => {
    const controller = new SearchController(provider);
    const done = controller.search('lit');
    const call = lastCall(provider);
    report(call, {
      sources: [
        { ...docs, status: 'done', count: 1 },
        { ...blog, status: 'running' },
      ],
      results: [{ title: 'partial' }],
    });
    call.deferred.resolve([{ title: 'final' }]);
    await done;

    expect(controller.state).to.equal('complete');
    expect(controller.results).to.deep.equal([{ title: 'final' }]);
    expect(controller.sources.map(s => s.status)).to.deep.equal(['done', 'done']);
  });

  it('ignores a report from a superseded search', async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    void controller.search('lit');
    const first = lastCall(provider);
    void controller.search('react');

    report(first, { sources: [{ ...docs, status: 'running' }], results: [{ title: 'stale' }] });

    expect(controller.results).to.deep.equal([]);
    expect(controller.sources).to.deep.equal([]);
    controller.dispose();
  });

  it('ignores a report after the search settled', async () => {
    const controller = new SearchController(provider);
    const done = controller.search('lit');
    const call = lastCall(provider);
    call.deferred.resolve([{ title: 'final' }]);
    await done;
    const counter = countNotifications(controller);

    report(call, { sources: [{ ...docs, status: 'running' }], results: [{ title: 'late' }] });

    expect(controller.results).to.deep.equal([{ title: 'final' }]);
    expect(controller.sources).to.deep.equal([]);
    expect(counter.count).to.equal(0);
  });

  it('a failed search marks running sources as errors', async () => {
    const controller = new SearchController(provider);
    const done = controller.search('lit');
    const call = lastCall(provider);
    report(call, {
      sources: [
        { ...docs, status: 'done', count: 1 },
        { ...blog, status: 'running' },
      ],
      results: [{ title: 'partial' }],
    });
    call.deferred.reject(new Error('boom'));
    await done;

    expect(controller.state).to.equal('error');
    expect(controller.results).to.deep.equal([]);
    expect(controller.sources.map(s => s.status)).to.deep.equal(['done', 'error']);
  });

  it('a timed out search marks running sources as errors', async () => {
    provider.ignoreAbort = true;
    const controller = new SearchController(provider, { searchTimeout: 30 });
    void controller.search('lit');
    report(lastCall(provider), { sources: [{ ...docs, status: 'running' }] });
    await wait(60);

    expect(controller.state).to.equal('error');
    expect(controller.sources.map(s => s.status)).to.deep.equal(['error']);
  });

  it('abort() brings back the last settled results and sources', async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    const first = controller.search('lit');
    report(lastCall(provider), { sources: [{ ...docs, status: 'running' }] });
    lastCall(provider).deferred.resolve([{ title: 'lit result' }]);
    await first;
    const settledSources = controller.sources;

    void controller.search('react');
    report(lastCall(provider), {
      sources: [{ ...blog, status: 'running' }],
      results: [{ title: 'react partial' }],
    });
    controller.abort();

    expect(controller.state).to.equal('complete');
    expect(controller.results).to.deep.equal([{ title: 'lit result' }]);
    expect(controller.sources).to.deep.equal(settledSources);
  });

  it('abort() with nothing settled clears partials and goes idle', () => {
    const controller = new SearchController(provider);
    void controller.search('lit');
    report(lastCall(provider), {
      sources: [{ ...docs, status: 'running' }],
      results: [{ title: 'partial' }],
    });
    controller.abort();

    expect(controller.state).to.equal('idle');
    expect(controller.results).to.deep.equal([]);
    expect(controller.sources).to.deep.equal([]);
  });

  it('a new query supersedes partials as abort() does', async () => {
    const controller = new SearchController(provider, { debounce: 50 });
    void controller.search('lit');
    report(lastCall(provider), {
      sources: [{ ...docs, status: 'running' }],
      results: [{ title: 'partial' }],
    });
    controller.setQuery('react');

    expect(controller.state).to.equal('idle');
    expect(controller.results).to.deep.equal([]);
    expect(controller.sources).to.deep.equal([]);
    controller.dispose();
  });

  it('a new search drops the partials of the one it replaces', () => {
    const controller = new SearchController(provider);
    void controller.search('lit');
    report(lastCall(provider), {
      sources: [{ ...docs, status: 'running' }],
      results: [{ title: 'lit partial' }],
    });
    void controller.search('react');

    expect(controller.state).to.equal('searching');
    expect(controller.results).to.deep.equal([]);
    expect(controller.sources).to.deep.equal([]);
    controller.dispose();
  });

  it("a new search does not show the previous search's sources", async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    const first = controller.search('lit');
    report(lastCall(provider), { sources: [{ ...docs, status: 'done', count: 5 }] });
    lastCall(provider).deferred.resolve([{ title: 'lit result' }]);
    await first;

    void controller.search('react');

    expect(controller.state).to.equal('searching');
    expect(controller.sources).to.deep.equal([]);
    // The earlier results stay on screen, as for a plain provider.
    expect(controller.results).to.deep.equal([{ title: 'lit result' }]);
    controller.dispose();
  });

  it('ask() during a re-run of the same query gets the settled results, not partials', async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    const first = controller.search('lit');
    lastCall(provider).deferred.resolve([{ title: 'a' }, { title: 'b' }]);
    await first;

    void controller.search('lit');
    report(lastCall(provider), { results: [] });
    await controller.ask('lit');

    expect(provider.askCalls[0].options.results).to.deep.equal([{ title: 'a' }, { title: 'b' }]);
    controller.dispose();
  });

  it('an empty query and reset() clear sources', async () => {
    const controller = new SearchController(provider, { debounce: 0 });
    const done = controller.search('lit');
    report(lastCall(provider), { sources: [{ ...docs, status: 'done', count: 0 }] });
    lastCall(provider).deferred.resolve([]);
    await done;
    expect(controller.sources).to.have.length(1);

    controller.setQuery('');
    expect(controller.sources).to.deep.equal([]);

    const again = controller.search('lit');
    report(lastCall(provider), { sources: [{ ...docs, status: 'done', count: 0 }] });
    lastCall(provider).deferred.resolve([]);
    await again;
    controller.reset();
    expect(controller.sources).to.deep.equal([]);
  });

  it('applies a report made synchronously inside search()', async () => {
    const sync: SearchProvider = {
      name: 'sync',
      search(_query, options) {
        options.onProgress?.({ sources: [{ ...docs, status: 'running' }] });
        return new Promise(() => {});
      },
    };
    const controller = new SearchController(sync);
    void controller.search('lit');
    expect(controller.sources.map(s => s.status)).to.deep.equal(['running']);
    expect(controller.state).to.equal('searching');
    controller.dispose();
  });

  it('copies the reported arrays', () => {
    const controller = new SearchController(provider);
    void controller.search('lit');
    const results: SearchResult[] = [{ title: 'a' }];
    const sources: SearchSource[] = [{ ...docs, status: 'running' }];
    report(lastCall(provider), { results, sources });
    results.push({ title: 'b' });
    sources.push(blog);

    expect(controller.results).to.have.length(1);
    expect(controller.sources).to.have.length(1);
    controller.dispose();
  });
});
