import type {
  AgentProvider,
  AgentMessage,
  AgentSendOptions,
} from '@loquix/core/providers/agent-provider';
import type { SearchOptions, SearchProvider } from '@loquix/core/providers/search-provider';
import type { UploadProvider, UploadResult } from '@loquix/core/providers/upload-provider';
import type { Attachment, SearchResult } from '@loquix/core';

/** A stream the test pushes chunks into. */
export function controlledStream(): {
  stream: ReadableStream<string>;
  push(chunk: string): void;
  close(): void;
} {
  let controller!: ReadableStreamDefaultController<string>;
  const stream = new ReadableStream<string>({
    start(c) {
      controller = c;
    },
  });
  return { stream, push: chunk => controller.enqueue(chunk), close: () => controller.close() };
}

/** An agent provider whose responses the test streams by hand. */
export function fakeAgent(name = 'fake-agent') {
  const calls: { messages: AgentMessage[]; options: AgentSendOptions }[] = [];
  const streams: ReturnType<typeof controlledStream>[] = [];
  const provider: AgentProvider = {
    name,
    async send(messages, options) {
      const s = controlledStream();
      calls.push({ messages, options });
      streams.push(s);
      return { id: `${name}-${calls.length}`, stream: s.stream };
    },
  };
  return { provider, calls, streams };
}

/** A deferred promise. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function result(id: string): SearchResult {
  return { id, title: `Result ${id}` };
}

/** A search provider whose searches and answers the test settles by hand. */
export function fakeSearch(name = 'fake-search') {
  const searches: {
    query: string;
    signal: AbortSignal;
    settle: ReturnType<typeof deferred<SearchResult[]>>;
    report: NonNullable<SearchOptions['onProgress']>;
  }[] = [];
  const answers: {
    query: string;
    signal: AbortSignal;
    stream: ReturnType<typeof controlledStream>;
  }[] = [];
  const provider: SearchProvider = {
    name,
    search(query, options) {
      const settle = deferred<SearchResult[]>();
      searches.push({
        query,
        signal: options.signal,
        settle,
        report: update => options.onProgress?.(update),
      });
      return settle.promise;
    },
    async ask(query, options) {
      const stream = controlledStream();
      answers.push({ query, signal: options.signal, stream });
      return { stream: stream.stream };
    },
  };
  return { provider, searches, answers };
}

/** An upload provider whose uploads the test settles by hand. */
export function fakeUploads(name = 'fake-uploads') {
  const uploads: {
    file: File;
    signal: AbortSignal | undefined;
    progress(value: number): void;
    settle: ReturnType<typeof deferred<UploadResult>>;
  }[] = [];
  const provider: UploadProvider = {
    name,
    upload(file, options) {
      const settle = deferred<UploadResult>();
      uploads.push({
        file,
        signal: options.signal,
        progress: value => options.onProgress?.(value),
        settle,
      });
      return settle.promise;
    },
    validate(file) {
      return file.name.endsWith('.exe') ? 'Executables are not allowed' : undefined;
    },
  };
  return { provider, uploads };
}

export function attachment(id: string, filename = `${id}.txt`): Attachment {
  return {
    id,
    file: new File(['x'], filename, { type: 'text/plain' }),
    filename,
    filetype: 'text/plain',
    size: 1,
    status: 'pending',
  };
}
