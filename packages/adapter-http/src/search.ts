import type { SearchOptions, SearchProvider, SearchResult } from '@loquix/core';
import { errorFromResponse, HttpAgentError, resolveHeaders } from './request.js';
import type { HttpSearchProviderOptions } from './types.js';

/** `url?q=<query>`, keeping any query string the url already has. */
function withQuery(url: string, query: string): string {
  const hashIndex = url.indexOf('#');
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}q=${encodeURIComponent(query)}${hash}`;
}

function serialize(payload: unknown): string {
  return typeof payload === 'string' ? payload : JSON.stringify(payload);
}

function readResults(json: unknown, status: number): SearchResult[] {
  if (Array.isArray(json)) return json as SearchResult[];
  if (
    typeof json === 'object' &&
    json !== null &&
    Array.isArray((json as { results?: unknown }).results)
  ) {
    return (json as { results: SearchResult[] }).results;
  }
  throw new HttpAgentError(
    status,
    'Search response is neither a result array nor { results: [...] }; pass search.parse to map it',
    'invalid_body',
    json,
  );
}

async function runSearch(
  options: HttpSearchProviderOptions,
  query: string,
  searchOptions: SearchOptions,
): Promise<SearchResult[]> {
  const config = options.search;
  const method = config.method ?? 'GET';
  const rawUrl = typeof config.url === 'function' ? config.url(query) : config.url;
  const url =
    typeof config.url === 'function' || method === 'POST' ? rawUrl : withQuery(rawUrl, query);
  const headers: Record<string, string> = { accept: 'application/json, */*;q=0.1' };
  let body: string | undefined;
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    body = serialize(config.body ? config.body(query) : { query });
  }
  const doFetch = options.fetch ?? globalThis.fetch;

  const response = await doFetch(url, {
    method,
    headers: { ...headers, ...(await resolveHeaders(options.headers)) },
    body,
    credentials: options.credentials ?? 'same-origin',
    signal: searchOptions.signal,
  });
  if (!response.ok) throw await errorFromResponse(response);

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new HttpAgentError(
      response.status,
      `HTTP ${response.status}: search response is not JSON`,
      'invalid_body',
    );
  }
  return config.parse ? config.parse(json) : readResults(json, response.status);
}

/**
 * A `SearchProvider` for HTTP endpoints: a JSON search endpoint and,
 * optionally, a streaming Ask AI endpoint.
 */
export function createHttpSearchProvider(options: HttpSearchProviderOptions): SearchProvider {
  const provider: SearchProvider = {
    name: options.name ?? 'HTTP',
    search: (query, searchOptions) => runSearch(options, query, searchOptions),
  };
  return provider;
}
