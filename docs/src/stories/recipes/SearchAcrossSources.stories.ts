import type { Meta, StoryObj } from '@storybook/web-components';
import { html } from 'lit';
import { ref } from 'lit/directives/ref.js';
import { SearchController, combineSearchProviders } from '@loquix/core';
import type { SearchProvider, SearchResult } from '@loquix/core';
import type { LoquixSearchDialog } from '@loquix/core/classes/loquix-search-dialog';

const meta: Meta = {
  title: 'Recipes/Search across Sources',
  tags: ['autodocs'],
  parameters: { layout: 'fullscreen' },
};
export default meta;

type Story = StoryObj;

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
 * A stand-in source: filters fixed entries after `delay` ms. A query that
 * contains `failOn` makes it fail, to show a source in the error state.
 */
function mockSource(
  name: string,
  delay: number,
  entries: SearchResult[],
  failOn?: string,
): SearchProvider {
  return {
    name,
    async search(query, { signal }) {
      await sleep(delay, signal);
      if (failOn && query.toLowerCase().includes(failOn)) {
        throw new Error(`${name} is unavailable`);
      }
      const words = query.toLowerCase().split(/\s+/);
      return entries.filter(entry =>
        words.some(w => `${entry.title} ${entry.snippet}`.toLowerCase().includes(w)),
      );
    },
  };
}

const docs = mockSource('Docs', 150, [
  {
    id: 'docs-theming',
    title: 'Theming',
    url: 'https://docs.example.com/theming',
    snippet: 'Every component reads --loquix- CSS custom properties.',
  },
  {
    id: 'docs-search',
    title: 'Search',
    url: 'https://docs.example.com/search',
    snippet: 'Connect the search components to one or several search backends.',
  },
  {
    id: 'docs-uploads',
    title: 'File uploads',
    url: 'https://docs.example.com/uploads',
    snippet: 'Move a picked file to a hosted URL with retries and progress.',
  },
]);

const blog = mockSource('Blog', 700, [
  {
    id: 'blog-dark',
    title: 'Dark mode in ten lines of CSS',
    url: 'https://blog.example.com/dark-mode',
    snippet: 'Theming the chat for dark mode with the token stylesheet.',
  },
  {
    id: 'blog-search',
    title: 'How we built search across sources',
    url: 'https://blog.example.com/search-sources',
    snippet: 'Fanning a query out to docs, blog and issues, and showing progress.',
  },
]);

const issues = mockSource(
  'Issues',
  1200,
  [
    {
      id: 'issue-12',
      title: '#12 Search results flicker while typing',
      url: 'https://github.com/example/repo/issues/12',
      snippet: 'Results from an earlier query showed for a moment under the new one.',
    },
    {
      id: 'issue-31',
      title: '#31 Theming tokens for the search dialog',
      url: 'https://github.com/example/repo/issues/31',
      snippet: 'Expose the dialog width and the results gap as CSS custom properties.',
    },
  ],
  'fail',
);

const provider = combineSearchProviders(
  [
    { source: { id: 'docs', name: 'Docs', icon: 'D' }, provider: docs },
    { source: { id: 'blog', name: 'Blog', icon: 'B' }, provider: blog },
    { source: { id: 'issues', name: 'Issues', icon: '#' }, provider: issues },
  ],
  { sourceTimeout: 3000 },
);

let current: SearchController | undefined;

function wire(element: Element | undefined) {
  // Lit calls the ref with undefined when the element goes away.
  current?.dispose();
  current = undefined;
  if (!element) return;
  const dialog = element as LoquixSearchDialog;
  const search = new SearchController(provider, { debounce: 150 });
  current = search;
  let activeSource = 'all';

  const render = () => {
    // A new search starts with every source shown.
    if (search.state === 'searching') activeSource = 'all';
    const results =
      activeSource === 'all'
        ? search.results
        : search.results.filter(result => result.source?.id === activeSource);

    dialog.sources = search.sources;
    dialog.activeSource = activeSource;
    dialog.results = results;
    dialog.state = search.state === 'searching' ? 'searching' : 'idle';
    dialog.emptyText =
      search.error?.message ??
      (search.state === 'complete' && results.length === 0 ? 'No results found.' : undefined);
  };
  search.subscribe(render);
  render();

  dialog.addEventListener('loquix-change', (e: Event) =>
    search.setQuery((e as CustomEvent<{ value: string }>).detail.value),
  );
  dialog.addEventListener('loquix-search-submit', (e: Event) =>
    search.search((e as CustomEvent<{ query: string }>).detail.query),
  );
  dialog.addEventListener('loquix-search-source-select', (e: Event) => {
    activeSource = (e as CustomEvent<{ sourceId: string }>).detail.sourceId;
    render();
  });
}

export const DocsBlogAndIssues: Story = {
  render: () => html`
    <div style="min-height:100vh;padding:64px 20px;box-sizing:border-box">
      <div style="width:min(680px,100%);margin:0 auto;display:flex;flex-direction:column;gap:12px">
        <p style="margin:0;font:400 0.9375rem/1.5 var(--loquix-font-family, system-ui)">
          Type "theming" or "search": Docs answers first, then Blog, then Issues. Once every source
          is done, the chips filter the results. Include "fail" in the query to see the Issues
          source fail while the others still answer.
        </p>
        <loquix-search-dialog
          ${ref(wire)}
          heading="Search docs, blog and issues"
          mode="plain"
          results-layout="sectioned"
          kbd="Cmd K"
          hide-answer
        ></loquix-search-dialog>
      </div>
    </div>
  `,
};
