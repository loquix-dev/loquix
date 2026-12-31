import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useUploads } from './use-uploads.js';
import { attachment, fakeUploads } from './test-helpers.js';

const done = (id: string) => ({ url: `https://cdn.example/${id}` });

describe('useUploads', () => {
  it('starts idle with no attachments and keeps one controller across renders', () => {
    const { provider } = fakeUploads();
    const { result, rerender } = renderHook(() => useUploads(provider));
    expect(result.current.state).toBe('idle');
    expect(result.current.attachments).toEqual([]);
    expect(result.current.results.size).toBe(0);
    expect(result.current.activeCount).toBe(0);
    expect(result.current.queuedCount).toBe(0);
    const first = result.current.controller;
    rerender();
    expect(result.current.controller).toBe(first);
  });

  it('lists added attachments and follows their upload to completion', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a')]));
    expect(result.current.attachments.map(a => [a.id, a.status])).toEqual([['a', 'uploading']]);
    expect(result.current.state).toBe('uploading');
    expect(result.current.activeCount).toBe(1);
    act(() => uploads.uploads[0].progress(40));
    expect(result.current.attachments[0].progress).toBe(40);
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    expect(result.current.attachments[0]).toMatchObject({
      status: 'complete',
      url: 'https://cdn.example/a',
    });
    expect(result.current.state).toBe('complete');
    expect(result.current.results.get('a')).toEqual(done('a'));
  });

  it('shows an attachment that fails validation as an error', () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a', 'a.exe')]));
    expect(result.current.attachments[0]).toMatchObject({
      id: 'a',
      status: 'error',
      error: 'Executables are not allowed',
    });
    expect(uploads.uploads).toHaveLength(0);
  });

  it('replaces an attachment added again with the same id', () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a'), attachment('b')]));
    act(() => result.current.add([{ ...attachment('a'), filename: 'again.txt' }]));
    expect(result.current.attachments.map(a => [a.id, a.filename])).toEqual([
      ['a', 'again.txt'],
      ['b', 'b.txt'],
    ]);
  });

  it('gives results a new Map only when an upload completes', async () => {
    const uploads = fakeUploads();
    const { result, rerender } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a'), attachment('b')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    const results = result.current.results;
    rerender();
    act(() => uploads.uploads[1].progress(50));
    expect(result.current.results).toBe(results);
    await act(async () => uploads.uploads[1].settle.resolve(done('b')));
    expect(result.current.results).not.toBe(results);
    expect([...result.current.results.keys()]).toEqual(['a', 'b']);
  });

  it('remove() cancels the upload and drops the attachment', () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a'), attachment('b')]));
    act(() => result.current.remove('a'));
    expect(uploads.uploads[0].signal?.aborted).toBe(true);
    expect(result.current.attachments.map(a => a.id)).toEqual(['b']);
    expect(result.current.activeCount).toBe(1);
  });

  it('ignores updates for an attachment that was removed', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a')]));
    act(() => result.current.remove('a'));
    const list = result.current.attachments;
    await act(async () => uploads.uploads[0].settle.reject(new Error('aborted')));
    expect(result.current.attachments).toBe(list);
  });

  it('remove() of a completed attachment drops its result', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    act(() => result.current.remove('a'));
    expect(result.current.results.size).toBe(0);
    expect(result.current.state).toBe('idle');
  });

  it('remove() of an errored attachment lets the others decide the state', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('bad', 'bad.exe'), attachment('b')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('b')));
    expect(result.current.state).toBe('error');
    act(() => result.current.remove('bad'));
    expect(result.current.state).toBe('complete');
  });

  it('adding an id that is still uploading restarts its upload', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a')]));
    act(() => result.current.add([attachment('a')]));
    expect(uploads.uploads).toHaveLength(2);
    expect(uploads.uploads[0].signal?.aborted).toBe(true);
    await act(async () => uploads.uploads[0].settle.resolve(done('old')));
    expect(result.current.attachments[0].status).toBe('uploading');
    expect(result.current.state).toBe('uploading');
  });

  it('abortAll() drops the attachments that had not finished', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a'), attachment('b')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    act(() => result.current.abortAll());
    expect(uploads.uploads[1].signal?.aborted).toBe(true);
    expect(result.current.attachments.map(a => [a.id, a.status])).toEqual([['a', 'complete']]);
    expect(result.current.state).toBe('complete');
  });

  it('a new provider during an upload drops the attachments that had not finished', () => {
    const a = fakeUploads('a');
    const b = fakeUploads('b');
    const { result, rerender } = renderHook(({ provider }) => useUploads(provider), {
      initialProps: { provider: a.provider },
    });
    act(() => result.current.add([attachment('x')]));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    rerender({ provider: b.provider });
    warn.mockRestore();
    expect(a.uploads[0].signal?.aborted).toBe(true);
    expect(result.current.attachments).toEqual([]);
    expect(result.current.state).toBe('idle');
  });

  it('reset() empties the list and the results', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    act(() => result.current.reset());
    expect(result.current.attachments).toEqual([]);
    expect(result.current.results.size).toBe(0);
    expect(result.current.state).toBe('idle');
  });

  it('calls the callbacks from the latest render', async () => {
    const uploads = fakeUploads();
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(
      ({ onUploadComplete }) => useUploads(uploads.provider, { onUploadComplete }),
      { initialProps: { onUploadComplete: first } },
    );
    rerender({ onUploadComplete: second });
    act(() => result.current.add([attachment('a')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('still calls onAttachmentUpdate while keeping its own list', () => {
    const uploads = fakeUploads();
    const onAttachmentUpdate = vi.fn();
    const { result } = renderHook(() => useUploads(uploads.provider, { onAttachmentUpdate }));
    act(() => result.current.add([attachment('a')]));
    expect(onAttachmentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', status: 'uploading' }),
    );
    expect(result.current.attachments[0].status).toBe('uploading');
  });

  it('keeps the list and the controller when the provider changes', async () => {
    const a = fakeUploads('a');
    const b = fakeUploads('b');
    const { result, rerender } = renderHook(({ provider }) => useUploads(provider), {
      initialProps: { provider: a.provider },
    });
    const controller = result.current.controller;
    act(() => result.current.add([attachment('x')]));
    await act(async () => a.uploads[0].settle.resolve(done('x')));
    rerender({ provider: b.provider });
    expect(result.current.controller).toBe(controller);
    expect(result.current.attachments.map(x => x.id)).toEqual(['x']);
    act(() => result.current.add([attachment('y')]));
    expect(b.uploads).toHaveLength(1);
  });

  it('aborts uploads in flight on unmount', () => {
    const uploads = fakeUploads();
    const { result, unmount } = renderHook(() => useUploads(uploads.provider));
    act(() => result.current.add([attachment('a')]));
    unmount();
    expect(uploads.uploads[0].signal?.aborted).toBe(true);
  });

  it('keeps reporting changes under StrictMode', async () => {
    const uploads = fakeUploads();
    const { result } = renderHook(() => useUploads(uploads.provider), { wrapper: StrictMode });
    act(() => result.current.add([attachment('a')]));
    await act(async () => uploads.uploads[0].settle.resolve(done('a')));
    expect(result.current.state).toBe('complete');
    expect(result.current.attachments[0].status).toBe('complete');
  });
});
