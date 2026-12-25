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
