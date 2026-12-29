import { expect } from '@open-wc/testing';
import type { SearchResult } from '@loquix/core';
import { createHttpSearchProvider, HttpAgentError } from './index.js';
import { fakeFetch } from './test-helpers.js';

const results: SearchResult[] = [
  { id: 'install', title: 'Installation', url: 'https://docs.test/install' },
  { id: 'theming', title: 'Theming', url: 'https://docs.test/theming' },
];

const signal = () => new AbortController().signal;

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('createHttpSearchProvider: search', () => {
  it('has a default name and a custom one', () => {
    expect(createHttpSearchProvider({ search: { url: '/s' } }).name).to.equal('HTTP');
    expect(createHttpSearchProvider({ name: 'Docs', search: { url: '/s' } }).name).to.equal('Docs');
  });

  it('GETs the url with the query as q', async () => {
    const { fetch, calls } = fakeFetch(null, { json: results });
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: 'https://x.test/search?site=docs' },
    });
    const out = await provider.search('lit html', { signal: signal() });

    expect(out).to.deep.equal(results);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('q')).to.equal('lit html');
    expect(url.searchParams.get('site')).to.equal('docs');
    expect(calls[0].init.method).to.equal('GET');
    expect(calls[0].init.body).to.equal(undefined);
  });

  it('uses a url function verbatim', async () => {
    const { fetch, calls } = fakeFetch(null, { json: results });
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: q => `https://x.test/find/${encodeURIComponent(q)}` },
    });
    await provider.search('lit', { signal: signal() });
    expect(calls[0].url).to.equal('https://x.test/find/lit');
  });

  it('accepts { results: [...] }', async () => {
    const { fetch } = fakeFetch(null, { json: { results } });
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' } });
    expect(await provider.search('lit', { signal: signal() })).to.deep.equal(results);
  });

  it('rejects any other shape with invalid_body', async () => {
    const { fetch } = fakeFetch(null, { json: { hits: results } });
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' } });
    const error = await rejection(provider.search('lit', { signal: signal() }));
    expect(error).to.be.instanceOf(HttpAgentError);
    expect((error as HttpAgentError).code).to.equal('invalid_body');
  });

  it('maps other shapes with parse', async () => {
    const { fetch } = fakeFetch(null, { json: { hits: results } });
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s', parse: json => (json as { hits: SearchResult[] }).hits },
    });
    expect(await provider.search('lit', { signal: signal() })).to.deep.equal(results);
  });

  it('rejects a non-JSON body with invalid_body', async () => {
    const fetch = (async () =>
      new Response('<html>oops</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof globalThis.fetch;
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' } });
    const error = await rejection(provider.search('lit', { signal: signal() }));
    expect((error as HttpAgentError).code).to.equal('invalid_body');
  });

  it('POSTs a JSON body when method is POST', async () => {
    const { fetch, calls } = fakeFetch(null, { json: results });
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s', method: 'POST' },
    });
    await provider.search('lit', { signal: signal() });
    expect(calls[0].url).to.equal('/s');
    expect(calls[0].init.method).to.equal('POST');
    expect(JSON.parse(calls[0].init.body as string)).to.deep.equal({ query: 'lit' });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['content-type']).to.equal('application/json');
  });

  it('POST uses a custom body', async () => {
    const { fetch, calls } = fakeFetch(null, { json: results });
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s', method: 'POST', body: q => ({ term: q, limit: 5 }) },
    });
    await provider.search('lit', { signal: signal() });
    expect(JSON.parse(calls[0].init.body as string)).to.deep.equal({ term: 'lit', limit: 5 });
  });

  it('sends headers and credentials', async () => {
    const { fetch, calls } = fakeFetch(null, { json: results });
    const provider = createHttpSearchProvider({
      fetch,
      headers: async () => ({ Authorization: 'Bearer t' }),
      credentials: 'include',
      search: { url: '/s' },
    });
    await provider.search('lit', { signal: signal() });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).to.equal('Bearer t');
    expect(calls[0].init.credentials).to.equal('include');
  });

  it('rejects a non-2xx response with code http', async () => {
    const { fetch } = fakeFetch(null, { status: 503, json: { error: 'down' } });
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' } });
    const error = await rejection(provider.search('lit', { signal: signal() }));
    expect(error).to.be.instanceOf(HttpAgentError);
    expect((error as HttpAgentError).code).to.equal('http');
    expect((error as HttpAgentError).status).to.equal(503);
  });

  it('forwards the signal to fetch', async () => {
    const { fetch, calls } = fakeFetch(null, { json: results });
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' } });
    const s = signal();
    await provider.search('lit', { signal: s });
    expect(calls[0].init.signal).to.equal(s);
  });

  it('has no ask method without ask options', () => {
    const provider = createHttpSearchProvider({ search: { url: '/s' } });
    expect(provider.ask).to.equal(undefined);
  });
});

// === Ask ===

function bodyOf(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<string>): Promise<string> {
  let out = '';
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out += value;
  }
}

const cited = [{ title: 'A', url: 'https://a.test' }];
const askOptions = () => ({ signal: new AbortController().signal, results: [] as SearchResult[] });

describe('createHttpSearchProvider: ask', () => {
  it('SSE default: a sources frame and text frames', async () => {
    const { fetch } = fakeFetch(() =>
      bodyOf(`event: sources\ndata: ${JSON.stringify(cited)}\n\ndata: Hello\n\ndata:  World\n\n`),
    );
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Hello World');
    expect(await response.sources).to.deep.equal(cited);
  });

  it('a sources frame after the text', async () => {
    const { fetch } = fakeFetch(() =>
      bodyOf(`data: Hi\n\nevent: sources\ndata: ${JSON.stringify(cited)}\n\n`),
    );
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Hi');
    expect(await response.sources).to.deep.equal(cited);
  });

  it('no sources frame resolves [] when the stream ends', async () => {
    const { fetch } = fakeFetch(() => bodyOf('data: Hi\n\n'));
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Hi');
    expect(await response.sources).to.deep.equal([]);
  });

  it('no sources frame resolves [] when the stream errors', async () => {
    const fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: Hi\n\n'));
            c.error(new Error('connection lost'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )) as typeof globalThis.fetch;
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const response = await provider.ask!('lit', askOptions());
    let failed = false;
    try {
      await readAll(response.stream);
    } catch {
      failed = true;
    }
    expect(failed).to.equal(true);
    expect(await response.sources).to.deep.equal([]);
  });

  it('a malformed sources frame is skipped', async () => {
    const { fetch } = fakeFetch(() => bodyOf('event: sources\ndata: not json\n\ndata: Hi\n\n'));
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Hi');
    expect(await response.sources).to.deep.equal([]);
  });

  it('NDJSON default: a sources line and text lines', async () => {
    const { fetch } = fakeFetch(() =>
      bodyOf(`${JSON.stringify({ sources: cited })}\n${JSON.stringify({ text: 'Hi' })}\n`),
    );
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s' },
      ask: { url: '/a', transport: 'ndjson' },
    });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Hi');
    expect(await response.sources).to.deep.equal(cited);
  });

  it('a custom parse returning sources and strings (sse)', async () => {
    const { fetch } = fakeFetch(() =>
      bodyOf(
        `data: ${JSON.stringify({ type: 'refs', refs: cited })}\n\ndata: ${JSON.stringify({ type: 'text', t: 'Yo' })}\n\n`,
      ),
    );
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s' },
      ask: {
        url: '/a',
        parse: payload => {
          const msg = JSON.parse(payload);
          return msg.type === 'refs' ? { sources: msg.refs } : msg.t;
        },
      },
    });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Yo');
    expect(await response.sources).to.deep.equal(cited);
  });

  it('a custom parse with ndjson', async () => {
    const { fetch } = fakeFetch(() =>
      bodyOf(`${JSON.stringify({ refs: cited })}\n${JSON.stringify({ t: 'Yo' })}\n`),
    );
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s' },
      ask: {
        url: '/a',
        transport: 'ndjson',
        parse: line => {
          const msg = JSON.parse(line);
          return msg.refs ? { sources: msg.refs } : msg.t;
        },
      },
    });
    const response = await provider.ask!('lit', askOptions());
    expect(await readAll(response.stream)).to.equal('Yo');
    expect(await response.sources).to.deep.equal(cited);
  });

  it('default request: POST JSON { query } with the sse accept header', async () => {
    const { fetch, calls } = fakeFetch(() => bodyOf('data: Hi\n\n'));
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const options = askOptions();
    await provider.ask!('lit', options);
    expect(calls[0].url).to.equal('/a');
    expect(calls[0].init.method).to.equal('POST');
    expect(JSON.parse(calls[0].init.body as string)).to.deep.equal({ query: 'lit' });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['content-type']).to.equal('application/json');
    expect(headers.accept).to.contain('text/event-stream');
    expect(calls[0].init.signal).to.equal(options.signal);
  });

  it('body receives the query and results', async () => {
    const { fetch, calls } = fakeFetch(() => bodyOf('data: Hi\n\n'));
    const provider = createHttpSearchProvider({
      fetch,
      search: { url: '/s' },
      ask: { url: '/a', body: (query, shown) => ({ q: query, ids: shown.map(r => r.id) }) },
    });
    await provider.ask!('lit', { signal: new AbortController().signal, results });
    expect(JSON.parse(calls[0].init.body as string)).to.deep.equal({
      q: 'lit',
      ids: ['install', 'theming'],
    });
  });

  it('non-2xx rejects with http, no body with no_body', async () => {
    const failing = createHttpSearchProvider({
      fetch: fakeFetch(null, { status: 500, json: { error: 'x' } }).fetch,
      search: { url: '/s' },
      ask: { url: '/a' },
    });
    const error = await rejection(failing.ask!('lit', askOptions()));
    expect((error as HttpAgentError).code).to.equal('http');

    const empty = createHttpSearchProvider({
      fetch: (async () => new Response(null, { status: 204 })) as typeof globalThis.fetch,
      search: { url: '/s' },
      ask: { url: '/a' },
    });
    const noBody = await rejection(empty.ask!('lit', askOptions()));
    expect((noBody as HttpAgentError).code).to.equal('no_body');
  });

  it('an HTML body under the default parse is a transport mismatch', async () => {
    const fetch = (async () =>
      new Response(bodyOf('<html>login</html>'), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof globalThis.fetch;
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' }, ask: { url: '/a' } });
    const response = await provider.ask!('lit', askOptions());
    const error = await rejection(readAll(response.stream));
    expect((error as HttpAgentError).code).to.equal('transport_mismatch');
  });

  it('rejects an unknown ask transport at construction', () => {
    expect(() =>
      createHttpSearchProvider({
        search: { url: '/s' },
        ask: { url: '/a', transport: 'text' as unknown as 'sse' },
      }),
    ).to.throw(/transport/i);
  });
});

describe('createHttpSearchProvider: abort', () => {
  it('reports an abort while reading the body as an abort', async () => {
    const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: () =>
          new Promise((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      }) as unknown as Response) as typeof globalThis.fetch;
    const provider = createHttpSearchProvider({ fetch, search: { url: '/s' } });
    const controller = new AbortController();

    const pending = provider.search('lit', { signal: controller.signal });
    await new Promise(r => setTimeout(r, 0));
    controller.abort();
    const error = await rejection(pending);

    expect(error).to.not.be.instanceOf(HttpAgentError);
    expect((error as Error).name).to.equal('AbortError');
  });
});
