import { expect } from '@open-wc/testing';
import { combineSearchProviders } from './combine-search-providers.js';
import type { SearchOptions, SearchProgress, SearchProvider } from './search-provider.js';
import { SearchController } from '../controllers/search.controller.js';
import type { SearchResult } from '../types/index.js';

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

/** A provider whose calls are settled by hand. Rejects on abort unless `ignoreAbort`. */
class ManualProvider implements SearchProvider {
  calls: { query: string; options: SearchOptions; d: Deferred<SearchResult[]> }[] = [];
  ignoreAbort = false;
  constructor(readonly name: string) {}

  search(query: string, options: SearchOptions): Promise<SearchResult[]> {
    const d = deferred<SearchResult[]>();
    this.calls.push({ query, options, d });
    if (!this.ignoreAbort) {
      options.signal.addEventListener('abort', () => d.reject(options.signal.reason), {
        once: true,
      });
    }
    return d.promise;
  }

  get last() {
    return this.calls[this.calls.length - 1];
  }
}

const docsSource = { id: 'docs', name: 'Docs', icon: 'D' };
const blogSource = { id: 'blog', name: 'Blog' };

function setup() {
  const docs = new ManualProvider('docs');
  const blog = new ManualProvider('blog');
  const combined = combineSearchProviders([
    { source: docsSource, provider: docs },
    { source: blogSource, provider: blog },
  ]);
  const reports: SearchProgress[] = [];
  const abort = new AbortController();
  const call = combined.search('lit', {
    signal: abort.signal,
    onProgress: update => reports.push(update),
  });
  return { docs, blog, combined, reports, abort, call };
}

const statuses = (update: SearchProgress | undefined) =>
  (update?.sources ?? []).map(s => `${s.id}:${s.status}`);

describe('combineSearchProviders', () => {
  it('throws without entries', () => {
    expect(() => combineSearchProviders([])).to.throw(/at least one/i);
  });

  it('is named Combined unless told otherwise', () => {
    const p = new ManualProvider('x');
    expect(combineSearchProviders([{ source: docsSource, provider: p }]).name).to.equal('Combined');
    expect(
      combineSearchProviders([{ source: docsSource, provider: p }], { name: 'Everything' }).name,
    ).to.equal('Everything');
  });

  it('passes the query to every provider', () => {
    const { docs, blog } = setup();
    expect(docs.last.query).to.equal('lit');
    expect(blog.last.query).to.equal('lit');
  });

  it('reports every source running at once', () => {
    const { reports } = setup();
    expect(reports).to.have.length(1);
    expect(statuses(reports[0])).to.deep.equal(['docs:running', 'blog:running']);
    expect(reports[0].results).to.deep.equal([]);
  });

  it('reports each source as it settles, with the results so far', async () => {
    const { docs, blog, reports, call } = setup();

    blog.last.d.resolve([{ title: 'Blog post' }]);
    await wait(0);
    expect(statuses(reports[1])).to.deep.equal(['docs:running', 'blog:done']);
    expect(reports[1].sources?.[1].count).to.equal(1);
    expect(reports[1].sources?.[1].duration).to.match(/^\d+ms$/);
    expect(reports[1].results?.map(r => r.title)).to.deep.equal(['Blog post']);

    docs.last.d.resolve([{ title: 'Guide' }, { title: 'API' }]);
    const results = await call;
    expect(statuses(reports[2])).to.deep.equal(['docs:done', 'blog:done']);
    expect(reports[2].sources?.[0].count).to.equal(2);
    // Entry order, not arrival order.
    expect(results.map(r => r.title)).to.deep.equal(['Guide', 'API', 'Blog post']);
    expect(reports[2].results?.map(r => r.title)).to.deep.equal(['Guide', 'API', 'Blog post']);
  });

  it('tags results with their source, and keeps a source a result already has', async () => {
    const { docs, blog, call } = setup();
    const own = { id: 'gh', name: 'GitHub' };
    docs.last.d.resolve([{ title: 'Guide' }, { title: 'Issue', source: own }]);
    blog.last.d.resolve([{ title: 'Post' }]);
    const results = await call;

    expect(results[0].source).to.deep.equal(docsSource);
    expect(results[1].source).to.equal(own);
    expect(results[2].source).to.deep.equal(blogSource);
    expect(results[2].source).to.not.have.property('icon');
  });

  it('a failed source is an error and the others still resolve', async () => {
    const { docs, blog, reports, call } = setup();
    docs.last.d.reject(new Error('docs down'));
    blog.last.d.resolve([{ title: 'Post' }]);
    const results = await call;

    expect(results.map(r => r.title)).to.deep.equal(['Post']);
    expect(statuses(reports[reports.length - 1])).to.deep.equal(['docs:error', 'blog:done']);
  });

  it('a provider that throws synchronously is an error, not a crash', async () => {
    const throwing: SearchProvider = {
      name: 'throwing',
      search() {
        throw new Error('sync');
      },
    };
    const ok = new ManualProvider('ok');
    const combined = combineSearchProviders([
      { source: docsSource, provider: throwing },
      { source: blogSource, provider: ok },
    ]);
    const call = combined.search('lit', { signal: new AbortController().signal });
    ok.last.d.resolve([{ title: 'Post' }]);
    expect((await call).map(r => r.title)).to.deep.equal(['Post']);
  });

  it('rejects with the first failure when every source fails', async () => {
    const { docs, blog, call } = setup();
    blog.last.d.reject(new Error('blog down'));
    await wait(0);
    docs.last.d.reject(new Error('docs down'));

    let caught: unknown;
    try {
      await call;
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).to.equal('blog down');
  });

  it('sourceTimeout turns a slow source into an error and aborts it', async () => {
    const docs = new ManualProvider('docs');
    const blog = new ManualProvider('blog');
    blog.ignoreAbort = true;
    const reports: SearchProgress[] = [];
    const combined = combineSearchProviders(
      [
        { source: docsSource, provider: docs },
        { source: blogSource, provider: blog },
      ],
      { sourceTimeout: 20 },
    );
    const call = combined.search('lit', {
      signal: new AbortController().signal,
      onProgress: u => reports.push(u),
    });
    docs.last.d.resolve([{ title: 'Guide' }]);
    const results = await call;

    expect(blog.last.options.signal.aborted).to.equal(true);
    expect(results.map(r => r.title)).to.deep.equal(['Guide']);
    expect(statuses(reports[reports.length - 1])).to.deep.equal(['docs:done', 'blog:error']);

    // A late answer from the timed-out source changes nothing.
    const count = reports.length;
    blog.last.d.resolve([{ title: 'Late' }]);
    await wait(0);
    expect(reports).to.have.length(count);
  });

  it('an outer abort aborts every source and rejects, with no report after', async () => {
    const { docs, blog, reports, abort, call } = setup();
    const count = reports.length;
    const reason = new DOMException('stop', 'AbortError');
    abort.abort(reason);

    let caught: unknown;
    try {
      await call;
    } catch (error) {
      caught = error;
    }
    expect(caught).to.equal(reason);
    expect(docs.last.options.signal.aborted).to.equal(true);
    expect(blog.last.options.signal.aborted).to.equal(true);
    await wait(0);
    expect(reports).to.have.length(count);
  });

  it('rejects at once when the signal is already aborted', async () => {
    const docs = new ManualProvider('docs');
    const combined = combineSearchProviders([{ source: docsSource, provider: docs }]);
    const abort = new AbortController();
    abort.abort();
    let caught = false;
    try {
      await combined.search('lit', { signal: abort.signal });
    } catch {
      caught = true;
    }
    expect(caught).to.equal(true);
    expect(docs.calls).to.have.length(0);
  });

  it('merge replaces the default order', async () => {
    const docs = new ManualProvider('docs');
    const blog = new ManualProvider('blog');
    const combined = combineSearchProviders(
      [
        { source: docsSource, provider: docs },
        { source: blogSource, provider: blog },
      ],
      {
        merge: groups =>
          groups
            .slice()
            .reverse()
            .flatMap(g => g.results),
      },
    );
    const call = combined.search('lit', { signal: new AbortController().signal });
    docs.last.d.resolve([{ title: 'Guide' }]);
    blog.last.d.resolve([{ title: 'Post' }]);
    expect((await call).map(r => r.title)).to.deep.equal(['Post', 'Guide']);
  });

  it('rejects with the error when merge throws', async () => {
    const docs = new ManualProvider('docs');
    const blog = new ManualProvider('blog');
    const combined = combineSearchProviders(
      [
        { source: docsSource, provider: docs },
        { source: blogSource, provider: blog },
      ],
      {
        merge: groups => {
          if (groups.some(g => g.source.status === 'done')) throw new Error('bad merge');
          return [];
        },
      },
    );
    const call = combined.search('lit', {
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    docs.last.d.resolve([{ title: 'Guide' }]);

    let caught: unknown;
    try {
      await call;
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).to.equal('bad merge');
    expect(blog.last.options.signal.aborted).to.equal(true);
  });

  it('rejects with the error when the final merge throws', async () => {
    const docs = new ManualProvider('docs');
    const combined = combineSearchProviders([{ source: docsSource, provider: docs }], {
      merge: () => {
        throw new Error('bad final merge');
      },
    });
    // No onProgress: merge runs only for the final results.
    const call = combined.search('lit', { signal: new AbortController().signal });
    docs.last.d.resolve([{ title: 'Guide' }]);

    let caught: unknown;
    try {
      await call;
    } catch (error) {
      caught = error;
    }
    expect((caught as Error)?.message).to.equal('bad final merge');
  });

  it('rejects with the error when onProgress throws', async () => {
    const docs = new ManualProvider('docs');
    const combined = combineSearchProviders([{ source: docsSource, provider: docs }]);
    let caught: unknown;
    try {
      await combined.search('lit', {
        signal: new AbortController().signal,
        onProgress: () => {
          throw new Error('bad listener');
        },
      });
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).to.equal('bad listener');
    expect(docs.calls).to.have.length(0);
  });

  it('uses askProvider for ask(), and has no ask() without it', async () => {
    const docs = new ManualProvider('docs');
    expect(combineSearchProviders([{ source: docsSource, provider: docs }]).ask).to.equal(
      undefined,
    );

    const asked: string[] = [];
    const answerer: SearchProvider = {
      name: 'answers',
      search: async () => [],
      async ask(query) {
        asked.push(query);
        return { stream: new ReadableStream<string>({ start: c => c.close() }) };
      },
    };
    const combined = combineSearchProviders([{ source: docsSource, provider: docs }], {
      askProvider: answerer,
    });
    await combined.ask!('lit', { signal: new AbortController().signal, results: [] });
    expect(asked).to.deep.equal(['lit']);
  });

  it('throws when askProvider has no ask()', () => {
    const docs = new ManualProvider('docs');
    expect(() =>
      combineSearchProviders([{ source: docsSource, provider: docs }], { askProvider: docs }),
    ).to.throw(/ask/);
  });

  it('labels durations in ms below a second and in seconds above', async () => {
    const slow: SearchProvider = {
      name: 'slow',
      search: () => new Promise(r => setTimeout(() => r([]), 1100)),
    };
    const reports: SearchProgress[] = [];
    await combineSearchProviders([{ source: docsSource, provider: slow }]).search('lit', {
      signal: new AbortController().signal,
      onProgress: u => reports.push(u),
    });
    expect(reports[reports.length - 1].sources?.[0].duration).to.match(/^1\.\ds$/);
  });

  it('starts no provider when a listener aborts on the first report', async () => {
    const docsP = new ManualProvider('d');
    const outer = new AbortController();
    const search = combineSearchProviders([{ source: docsSource, provider: docsP }]).search('lit', {
      signal: outer.signal,
      onProgress: () => outer.abort(),
    });
    let rejected = false;
    await search.catch(() => (rejected = true));
    expect(rejected).to.be.true;
    expect(docsP.calls).to.have.length(0);
  });

  it('labels a duration just under a second as 1.0s, not 1000ms', async () => {
    const original = performance.now;
    const times = [0, 999.6];
    performance.now = () => times.shift() ?? 999.6;
    try {
      const reports: SearchProgress[] = [];
      await combineSearchProviders([
        { source: docsSource, provider: { name: 'fast', search: async () => [] } },
      ]).search('lit', { signal: new AbortController().signal, onProgress: u => reports.push(u) });
      expect(reports[reports.length - 1].sources?.[0].duration).to.equal('1.0s');
    } finally {
      performance.now = original;
    }
  });

  it('hands merge copies, so a merge that sorts in place changes nothing later', async () => {
    const docsP = new ManualProvider('d');
    const blogP = new ManualProvider('b');
    const merged: string[][] = [];
    const provider = combineSearchProviders(
      [
        { source: docsSource, provider: docsP },
        { source: blogSource, provider: blogP },
      ],
      {
        merge: groups => {
          for (const group of groups) group.results.reverse();
          const all = groups.flatMap(group => group.results);
          merged.push(all.map(r => r.title));
          return all;
        },
      },
    );
    const done = provider.search('lit', {
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    docsP.last.d.resolve([{ title: 'A' }, { title: 'B' }]);
    await wait(0);
    blogP.last.d.resolve([]);
    await done;
    // Each call reverses a fresh copy, never the list a previous call reversed.
    // After the initial (empty) report: docs done, blog done, final list.
    expect(merged.slice(1)).to.deep.equal([
      ['B', 'A'],
      ['B', 'A'],
      ['B', 'A'],
    ]);
  });

  it('gives each tagged result its own source object', async () => {
    const docsP = new ManualProvider('d');
    const done = combineSearchProviders([{ source: docsSource, provider: docsP }]).search('lit', {
      signal: new AbortController().signal,
    });
    docsP.last.d.resolve([{ title: 'A' }, { title: 'B' }]);
    const [a, b] = await done;
    expect(a.source).to.deep.equal(b.source);
    expect(a.source).to.not.equal(b.source);
  });

  it('throws on duplicate source ids', () => {
    const p = new ManualProvider('p');
    expect(() =>
      combineSearchProviders([
        { source: docsSource, provider: p },
        { source: { id: 'docs', name: 'Docs again' }, provider: p },
      ]),
    ).to.throw(/docs/);
  });

  it('feeds SearchController sources and results as sources answer', async () => {
    const docsP = new ManualProvider('d');
    const blogP = new ManualProvider('b');
    const controller = new SearchController(
      combineSearchProviders([
        { source: docsSource, provider: docsP },
        { source: blogSource, provider: blogP },
      ]),
    );
    const done = controller.search('lit');
    expect(controller.sources.map(s => s.status)).to.deep.equal(['running', 'running']);

    blogP.last.d.resolve([{ title: 'Post' }]);
    await wait(0);
    expect(controller.state).to.equal('searching');
    expect(controller.results.map(r => r.title)).to.deep.equal(['Post']);

    docsP.last.d.resolve([{ title: 'Guide' }]);
    await done;
    expect(controller.state).to.equal('complete');
    expect(controller.results.map(r => r.title)).to.deep.equal(['Guide', 'Post']);
    expect(controller.sources.map(s => `${s.id}:${s.status}:${s.count}`)).to.deep.equal([
      'docs:done:1',
      'blog:done:1',
    ]);
  });
});
