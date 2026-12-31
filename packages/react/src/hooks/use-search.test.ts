import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSearch } from './use-search.js';
import { fakeSearch, result } from './test-helpers.js';

describe('useSearch', () => {
  it('starts idle and keeps one controller across renders', () => {
    const { provider } = fakeSearch();
    const { result: hook, rerender } = renderHook(() => useSearch(provider));
    expect(hook.current.state).toBe('idle');
    expect(hook.current.query).toBe('');
    expect(hook.current.results).toEqual([]);
    expect(hook.current.answerState).toBe('idle');
    const first = hook.current.controller;
    rerender();
    expect(hook.current.controller).toBe(first);
  });

  it('renders results for the query', async () => {
    const search = fakeSearch();
    const { result: hook } = renderHook(() => useSearch(search.provider, { debounce: 0 }));
    act(() => hook.current.setQuery('cats'));
    expect(hook.current.state).toBe('searching');
    expect(hook.current.query).toBe('cats');
    await act(async () => search.searches[0].settle.resolve([result('1')]));
    expect(hook.current.state).toBe('complete');
    expect(hook.current.results.map(r => r.id)).toEqual(['1']);
  });

  it('renders the sources a provider reports', async () => {
    const search = fakeSearch();
    const { result: hook } = renderHook(() => useSearch(search.provider));
    expect(hook.current.sources).toEqual([]);
    act(() => void hook.current.search('cats'));
    act(() =>
      search.searches[0].report({
        sources: [{ id: 'docs', name: 'Docs', status: 'running' }],
        results: [result('partial')],
      }),
    );
    expect(hook.current.sources.map(s => s.status)).toEqual(['running']);
    expect(hook.current.results.map(r => r.id)).toEqual(['partial']);
    await act(async () => search.searches[0].settle.resolve([result('1')]));
    expect(hook.current.sources.map(s => s.status)).toEqual(['done']);
  });

    it('streams an answer', async () => {
    const search = fakeSearch();
    const { result: hook } = renderHook(() => useSearch(search.provider, { debounce: 0 }));
    await act(() => hook.current.ask('cats'));
    expect(hook.current.answerState).toBe('generating');
    await act(async () => {
      search.answers[0].stream.push('Cats purr.');
      search.answers[0].stream.close();
    });
    await waitFor(() => expect(hook.current.answerState).toBe('complete'));
    expect(hook.current.answer).toBe('Cats purr.');
  });

  it('calls the callbacks from the latest render', async () => {
    const search = fakeSearch();
    const first = vi.fn();
    const second = vi.fn();
    const { result: hook, rerender } = renderHook(
      ({ onResults }) => useSearch(search.provider, { debounce: 0, onResults }),
      { initialProps: { onResults: first } },
    );
    rerender({ onResults: second });
    act(() => hook.current.setQuery('cats'));
    await act(async () => search.searches[0].settle.resolve([result('1')]));
    expect(second).toHaveBeenCalledWith([result('1')], 'cats');
    expect(first).not.toHaveBeenCalled();
  });

  it('keeps the controller when only the options object changes', () => {
    const { provider } = fakeSearch();
    const { result: hook, rerender } = renderHook(
      ({ debounce }) => useSearch(provider, { debounce }),
      { initialProps: { debounce: 100 } },
    );
    const controller = hook.current.controller;
    rerender({ debounce: 300 });
    expect(hook.current.controller).toBe(controller);
  });

  it('starts over with a new controller when the provider changes', async () => {
    const a = fakeSearch('a');
    const b = fakeSearch('b');
    const { result: hook, rerender } = renderHook(
      ({ provider }) => useSearch(provider, { debounce: 0 }),
      { initialProps: { provider: a.provider } },
    );
    const controller = hook.current.controller;
    act(() => hook.current.setQuery('cats'));
    const signal = a.searches[0].signal;
    rerender({ provider: b.provider });
    expect(hook.current.controller).not.toBe(controller);
    expect(signal.aborted).toBe(true);
    expect(hook.current.state).toBe('idle');
    expect(hook.current.query).toBe('');
    act(() => hook.current.setQuery('dogs'));
    expect(b.searches.map(s => s.query)).toEqual(['dogs']);
  });

  it('aborts the search in flight on unmount', () => {
    const search = fakeSearch();
    const { result: hook, unmount } = renderHook(() => useSearch(search.provider, { debounce: 0 }));
    act(() => hook.current.setQuery('cats'));
    unmount();
    expect(search.searches[0].signal.aborted).toBe(true);
  });

  it('keeps reporting changes under StrictMode', async () => {
    const search = fakeSearch();
    const { result: hook } = renderHook(() => useSearch(search.provider, { debounce: 0 }), {
      wrapper: StrictMode,
    });
    act(() => hook.current.setQuery('cats'));
    await act(async () =>
      search.searches[search.searches.length - 1].settle.resolve([result('1')]),
    );
    expect(hook.current.state).toBe('complete');
    expect(hook.current.results.map(r => r.id)).toEqual(['1']);
  });

  it('exposes the controller methods bound to it', async () => {
    const search = fakeSearch();
    const { result: hook } = renderHook(() => useSearch(search.provider, { debounce: 0 }));
    const { search: run, abort, reset } = hook.current;
    act(() => void run('cats'));
    act(() => abort());
    expect(search.searches[0].signal.aborted).toBe(true);
    act(() => reset());
    expect(hook.current.query).toBe('');
  });
});
