import { expect, fixture } from '@open-wc/testing';
import { unsafeStatic, html as staticHtml } from 'lit/static-html.js';
import './define-search-dialog.js';
import './define-search-panel.js';
import type { LoquixSearchDialog } from './loquix-search-dialog.js';
import type { LoquixSearchPanel } from './loquix-search-panel.js';
import type { SearchResult, SearchSource } from '../../types/index.js';

type SearchHost = LoquixSearchDialog | LoquixSearchPanel;

const sources: SearchSource[] = [{ id: 'docs', name: 'Docs', status: 'done', count: 1 }];
const results: SearchResult[] = [{ id: 'r1', source: sources[0], title: 'Refund Policy' }];

/**
 * The dialog and the panel take the search controller's states as they are,
 * so wiring one to the other is plain assignment.
 */
for (const tag of ['loquix-search-dialog', 'loquix-search-panel'] as const) {
  describe(`${tag}: controller states`, () => {
    async function mount(attrs: Record<string, string> = {}, props: Partial<SearchHost> = {}) {
      const el = await fixture<SearchHost>(
        staticHtml`<${unsafeStatic(tag)} open></${unsafeStatic(tag)}>`,
      );
      for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
      Object.assign(el, props);
      await el.updateComplete;
      return el;
    }

    const region = (el: SearchHost) => el.shadowRoot!.querySelector('.results') as HTMLElement;
    const list = (el: SearchHost) =>
      el.shadowRoot!.querySelector('loquix-search-results') as HTMLElement & {
        updateComplete: Promise<boolean>;
      };
    const inputs = (el: SearchHost) => [...el.shadowRoot!.querySelectorAll('loquix-search-input')];

    async function emptyMessage(el: SearchHost): Promise<string> {
      const results = list(el);
      await results.updateComplete;
      return results.shadowRoot!.querySelector('[part="empty"]')?.textContent?.trim() ?? '';
    }

    it('shows "No results found." for a completed search with nothing found', async () => {
      const el = await mount({ state: 'complete' });

      expect(region(el).hidden).to.be.false;
      expect(await emptyMessage(el)).to.equal('No results found.');
    });

    it('still prefers empty-text for a completed search', async () => {
      const el = await mount({ state: 'complete', 'empty-text': 'Nothing in the docs.' });

      expect(region(el).hidden).to.be.false;
      expect(await emptyMessage(el)).to.equal('Nothing in the docs.');
    });

    const errorBox = (el: SearchHost) =>
      el.shadowRoot!.querySelector('[part="error"]') as HTMLElement | null;

    it('announces the error message for a failed search', async () => {
      const el = await mount({
        state: 'error',
        error: 'Search timed out.',
        'empty-text': 'Nothing in the docs.',
      });

      expect(region(el).hidden).to.be.false;
      const box = errorBox(el)!;
      expect(box.getAttribute('role')).to.equal('alert');
      expect(box.textContent?.trim()).to.equal('Search timed out.');
      // Not the muted empty state of the results list.
      expect(list(el)).to.be.null;
    });

    it('falls back to "Search failed." for a failed search without a message', async () => {
      const el = await mount({ state: 'error' });

      expect(errorBox(el)!.textContent?.trim()).to.equal('Search failed.');
    });

    it('falls back to "Search failed." for an empty message too', async () => {
      const el = await mount({}, { state: 'error', error: '' });

      expect(errorBox(el)!.textContent?.trim()).to.equal('Search failed.');
    });

    it('takes error as a property', async () => {
      const el = await mount({}, { state: 'error', error: 'Boom' });

      expect(el.getAttribute('error')).to.be.null;
      expect(errorBox(el)!.textContent?.trim()).to.equal('Boom');
    });

    it('shows results, not the error, when a failed state still has results', async () => {
      const el = await mount({ state: 'error', error: 'Boom' }, { results });

      expect(region(el).hidden).to.be.false;
      expect(errorBox(el)).to.be.null;
      expect(list(el).shadowRoot!.querySelector('[part="empty"]')).to.be.null;
    });

    it('shows no error outside the error state', async () => {
      const el = await mount({ state: 'complete', error: 'Boom' });

      expect(errorBox(el)).to.be.null;
    });

    it('keeps the results region hidden while searching with nothing to show', async () => {
      const el = await mount({ state: 'searching' });

      expect(region(el).hidden).to.be.true;
    });

    it('keeps the input and the source strip at idle once the search settles', async () => {
      for (const state of ['complete', 'error'] as const) {
        const el = await mount({ state }, { sources });

        for (const input of inputs(el)) {
          expect(input.getAttribute('state'), `${state}: input`).to.equal('idle');
        }
        const strip = el.shadowRoot!.querySelector('loquix-search-sources') as HTMLElement;
        expect(strip.getAttribute('variant'), `${state}: sources`).to.equal('filters');
      }
    });

    it('passes searching through to the input', async () => {
      const el = await mount({ state: 'searching' });

      for (const input of inputs(el)) expect(input.getAttribute('state')).to.equal('searching');
    });

    it('hides the built-in answer while the answer is idle', async () => {
      const el = await mount({ 'answer-state': 'idle', model: 'GPT-4' });

      const answer = el.shadowRoot!.querySelector('.answer') as HTMLElement;
      expect(answer.hidden).to.be.true;
    });

    it('shows the built-in answer once it generates', async () => {
      const el = await mount({ 'answer-state': 'generating' });

      const answer = el.shadowRoot!.querySelector('.answer') as HTMLElement;
      expect(answer.hidden).to.be.false;
    });
  });
}
