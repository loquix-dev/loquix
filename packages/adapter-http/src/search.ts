import type {
  AskOptions,
  AskResponse,
  SearchOptions,
  SearchProvider,
  SearchResult,
  Source,
} from '@loquix/core';
import {
  ACCEPT_BY_TRANSPORT,
  errorFromResponse,
  HttpAgentError,
  resolveHeaders,
} from './request.js';
import { decode, defaultParse, type SseFrameMeta } from './transports.js';
import type { HttpSearchProviderOptions } from './types.js';

const VALID_ASK_TRANSPORTS = ['sse', 'ndjson'] as const;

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
  } catch (error) {
    // An abort while the body streams in is an abort, not a bad body.
    if (searchOptions.signal.aborted) throw error;
    throw new HttpAgentError(
      response.status,
      `HTTP ${response.status}: search response is not JSON`,
      'invalid_body',
    );
  }
  return config.parse ? config.parse(json) : readResults(json, response.status);
}

type AskConfig = NonNullable<HttpSearchProviderOptions['ask']>;
type ParseResult = string | { sources: Source[] } | null | undefined;

function isSourcesResult(value: unknown): value is { sources: Source[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { sources?: unknown }).sources)
  );
}

/** The default reading of a frame: a sources frame, or text as in the agent provider. */
function defaultAskParse(
  payload: string,
  frame: SseFrameMeta | undefined,
  transport: 'sse' | 'ndjson',
): ParseResult {
  if (transport === 'sse') {
    if (frame?.event !== 'sources') return defaultParse(payload, 'sse');
    try {
      const parsed: unknown = JSON.parse(payload);
      return Array.isArray(parsed) ? { sources: parsed as Source[] } : null;
    } catch {
      return null;
    }
  }
  try {
    const parsed: unknown = JSON.parse(payload);
    if (isSourcesResult(parsed)) return { sources: parsed.sources };
  } catch {
    // Not JSON: defaultParse drops it the same way.
  }
  return defaultParse(payload, 'ndjson');
}

/**
 * Wrap `stream` so `onEnd` runs once it closes, errors or is cancelled. The
 * sources promise settles there when no sources frame came.
 */
function endingWith(stream: ReadableStream<string>, onEnd: () => void): ReadableStream<string> {
  const reader = stream.getReader();
  return new ReadableStream<string>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          onEnd();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        onEnd();
        controller.error(error);
      }
    },
    cancel(reason) {
      onEnd();
      return reader.cancel(reason);
    },
  });
}

async function runAsk(
  options: HttpSearchProviderOptions,
  config: AskConfig,
  query: string,
  askOptions: AskOptions,
): Promise<AskResponse> {
  const transport = config.transport ?? 'sse';
  const url = typeof config.url === 'function' ? config.url(query) : config.url;
  const payload = config.body ? config.body(query, askOptions.results) : { query };
  const doFetch = options.fetch ?? globalThis.fetch;

  const response = await doFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: ACCEPT_BY_TRANSPORT[transport],
      ...(await resolveHeaders(options.headers)),
    },
    body: serialize(payload),
    credentials: options.credentials ?? 'same-origin',
    signal: askOptions.signal,
  });
  if (!response.ok) throw await errorFromResponse(response);
  if (!response.body) {
    throw new HttpAgentError(
      response.status,
      `HTTP ${response.status}: response had no body`,
      'no_body',
    );
  }

  let resolveSources!: (sources: Source[]) => void;
  let settled = false;
  const sources = new Promise<Source[]>(resolve => {
    resolveSources = resolve;
  });
  const settle = (list: Source[]) => {
    if (settled) return;
    settled = true;
    resolveSources(list);
  };

  // decode() only ever sees text or null: a sources result settles the
  // promise and is dropped from the text stream.
  const parse = (payloadText: string, frame?: SseFrameMeta): string | null => {
    const result = config.parse
      ? config.parse(payloadText, frame)
      : defaultAskParse(payloadText, frame, transport);
    if (isSourcesResult(result)) {
      settle([...result.sources]);
      return null;
    }
    return result ?? null;
  };

  const stream = decode(response.body, transport, parse, {
    status: response.status,
    contentType: response.headers.get('content-type'),
    redirected: response.redirected,
    url: response.url,
    parseIsDefault: !config.parse,
  });
  return { stream: endingWith(stream, () => settle([])), sources };
}

/**
 * A `SearchProvider` for HTTP endpoints: a JSON search endpoint and,
 * optionally, a streaming Ask AI endpoint.
 */
export function createHttpSearchProvider(options: HttpSearchProviderOptions): SearchProvider {
  const askConfig = options.ask;
  if (askConfig?.transport !== undefined && !VALID_ASK_TRANSPORTS.includes(askConfig.transport)) {
    throw new Error(
      `Unknown ask transport "${String(askConfig.transport)}"; expected "sse" or "ndjson".`,
    );
  }
  const provider: SearchProvider = {
    name: options.name ?? 'HTTP',
    search: (query, searchOptions) => runSearch(options, query, searchOptions),
  };
  if (askConfig) {
    provider.ask = (query, askOptions) => runAsk(options, askConfig, query, askOptions);
  }
  return provider;
}
