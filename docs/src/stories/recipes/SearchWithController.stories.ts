import type { Meta, StoryObj } from '@storybook/web-components';
import { html } from 'lit';
import { ref } from 'lit/directives/ref.js';
import { SearchController } from '@loquix/core';
import type { AskResponse, SearchProvider, SearchResult, Source } from '@loquix/core';
import type { LoquixSearchDialog } from '@loquix/core/classes/loquix-search-dialog';

const meta: Meta = {
  title: 'Recipes/Search with Controller',
  tags: ['autodocs'],
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj;

const docs: SearchResult[] = [
  {
    id: 'install',
    title: 'Installation',
    url: 'https://docs.example.com/install',
    snippet: 'Install the package with npm, pnpm or yarn, or load it from a CDN.',
  },
  {
    id: 'theming',
    title: 'Theming',
    url: 'https://docs.example.com/theming',
    snippet: 'Every component reads --loquix- CSS custom properties.',
  },
  {
    id: 'agent',
    title: 'Agent controller',
    url: 'https://docs.example.com/agent-controller',
    snippet: 'Owns conversation state and streams responses from a provider.',
  },
  {
    id: 'uploads',
    title: 'File uploads',
    url: 'https://docs.example.com/uploads',
    snippet: 'Moves a picked file to a hosted URL with retries and progress.',
  },
  {
    id: 'search',
    title: 'Search',
    url: 'https://docs.example.com/search',
    snippet: 'Connects the search components to a search backend with Ask AI.',
  },
  {
    id: 'i18n',
    title: 'Localization',
    url: 'https://docs.example.com/i18n',
    snippet: 'Override any built-in string through the translations registry.',
  },
];

const cited: Source[] = [
  { title: 'Theming', url: 'https://docs.example.com/theming', host: 'docs.example.com' },
  { title: 'Installation', url: 'https://docs.example.com/install', host: 'docs.example.com' },
];

const answer =
  'Set the --loquix- custom properties on any ancestor of the components. ' +
  'Load the tokens stylesheet first, then override the variables you need.';

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/**
 * A stand-in backend: filters fixed docs after 200 ms and streams a fixed
 * answer word by word. A query containing "fail" makes Ask AI fail, to show
 * the error state.
 */
const mockProvider: SearchProvider = {
  name: 'Mock docs',
  async search(query, { signal }) {
    await sleep(200, signal);
    const words = query.toLowerCase().split(/\s+/);
    return docs.filter(doc =>
      words.some(w => `${doc.title} ${doc.snippet}`.toLowerCase().includes(w)),
    );
  },
  async ask(query, { signal }): Promise<AskResponse> {
    await sleep(300, signal);
    if (query.toLowerCase().includes('fail')) {
      throw new Error('The answer service is unavailable. Try again in a moment.');
    }
    const words = answer.split(/(?<= )/);
    return {
      sources: cited,
      stream: new ReadableStream<string>({
        async start(controller) {
          for (const word of words) {
            await new Promise(r => setTimeout(r, 40));
            if (signal.aborted) return;
            controller.enqueue(word);
          }
          controller.close();
        },
      }),
    };
  },
};

let current: SearchController | undefined;

function wire(element: Element | undefined) {
  // Lit calls the ref with undefined when the element goes away.
  current?.dispose();
  current = undefined;
  if (!element) return;
  const dialog = element as LoquixSearchDialog;
  const search = new SearchController(mockProvider, { debounce: 150 });
  current = search;

  const render = () => {
    dialog.results = search.results;
    dialog.state = search.state === 'searching' ? 'searching' : 'idle';
    // The results region shows only with results or an empty-state text.
    dialog.emptyText =
      search.error?.message ??
      (search.state === 'complete' && search.results.length === 0
        ? 'No results found.'
        : undefined);
    dialog.answerContent = search.answer;
    dialog.answerState = search.answerState === 'idle' ? 'complete' : search.answerState;
    dialog.answerError = search.answerError?.message;
    dialog.answerSources = search.answerSources;
    dialog.generatedIn =
      search.answerDuration === null ? undefined : `${(search.answerDuration / 1000).toFixed(1)}s`;
  };
  search.subscribe(render);
  render();

  dialog.addEventListener('loquix-change', (e: Event) =>
    search.setQuery((e as CustomEvent<{ value: string }>).detail.value),
  );
  dialog.addEventListener('loquix-search-submit', (e: Event) =>
    search.search((e as CustomEvent<{ query: string }>).detail.query),
  );
  dialog.addEventListener('loquix-search-ask', (e: Event) =>
    search.ask((e as CustomEvent<{ query: string }>).detail.query),
  );
  dialog.addEventListener('loquix-regenerate', () => search.ask());
}

export const DocsSearch: Story = {
  render: () => html`
    <div style="min-height:100vh;padding:64px 20px;box-sizing:border-box">
      <div style="width:min(680px,100%);margin:0 auto;display:flex;flex-direction:column;gap:12px">
        <p style="margin:0;font:400 0.9375rem/1.5 var(--loquix-font-family, system-ui)">
          Type to search the mock docs; press Cmd+Enter or Ask AI for an answer. Include "fail" in
          the question to see the answer's error state.
        </p>
        <loquix-search-dialog
          ${ref(wire)}
          heading="Search the docs"
          model="Mock model"
          kbd="Cmd K"
        ></loquix-search-dialog>
      </div>
    </div>
  `,
};
