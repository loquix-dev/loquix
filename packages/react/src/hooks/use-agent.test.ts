import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@loquix/core/providers/agent-provider';
import { useAgent } from './use-agent.js';
import { fakeAgent } from './test-helpers.js';

describe('useAgent', () => {
  it('starts idle with an empty conversation and keeps one controller across renders', () => {
    const { provider } = fakeAgent();
    const { result, rerender } = renderHook(() => useAgent(provider));
    expect(result.current.state).toBe('idle');
    expect(result.current.messages).toEqual([]);
    expect(result.current.currentResponseText).toBe('');
    expect(result.current.isStreaming).toBe(false);
    const first = result.current.controller;
    rerender();
    expect(result.current.controller).toBe(first);
  });

  it('returns the same state values between changes', () => {
    const { provider } = fakeAgent();
    const { result, rerender } = renderHook(() => useAgent(provider));
    const messages = result.current.messages;
    rerender();
    expect(result.current.messages).toBe(messages);
  });

  it('re-renders as a response streams and completes', async () => {
    const agent = fakeAgent();
    const { result } = renderHook(() => useAgent(agent.provider));
    await act(() => result.current.send('Hello'));
    expect(result.current.state).toBe('streaming');
    expect(result.current.isStreaming).toBe(true);
    await act(async () => agent.streams[0].push('Hi '));
    await waitFor(() => expect(result.current.currentResponseText).toBe('Hi '));
    await act(async () => {
      agent.streams[0].push('there');
      agent.streams[0].close();
    });
    await waitFor(() => expect(result.current.state).toBe('complete'));
    expect(result.current.messages.map(m => [m.role, m.content])).toEqual([
      ['user', 'Hello'],
      ['assistant', 'Hi there'],
    ]);
  });

  it('calls the callbacks from the latest render', async () => {
    const agent = fakeAgent();
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(
      ({ onResponseComplete }) => useAgent(agent.provider, { onResponseComplete }),
      { initialProps: { onResponseComplete: first } },
    );
    rerender({ onResponseComplete: second });
    await act(() => result.current.send('Hello'));
    await act(async () => {
      agent.streams[0].push('Hi');
      agent.streams[0].close();
    });
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(first).not.toHaveBeenCalled();
    expect((second.mock.calls[0][0] as AgentMessage).content).toBe('Hi');
  });

  it('calls a callback added after the first render', async () => {
    const agent = fakeAgent();
    const onStateChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ cb }: { cb?: (s: string) => void }) => useAgent(agent.provider, { onStateChange: cb }),
      { initialProps: {} },
    );
    rerender({ cb: onStateChange });
    await act(() => result.current.send('Hello'));
    expect(onStateChange).toHaveBeenCalledWith('streaming');
  });

  it('keeps the conversation and the controller when the provider changes', async () => {
    const a = fakeAgent('a');
    const b = fakeAgent('b');
    const { result, rerender } = renderHook(({ provider }) => useAgent(provider), {
      initialProps: { provider: a.provider },
    });
    const controller = result.current.controller;
    await act(() => result.current.send('One'));
    await act(async () => {
      a.streams[0].push('1');
      a.streams[0].close();
    });
    await waitFor(() => expect(result.current.state).toBe('complete'));
    rerender({ provider: b.provider });
    expect(result.current.controller).toBe(controller);
    await act(() => result.current.send('Two'));
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0].messages.map(m => m.content)).toEqual(['One', '1', 'Two']);
  });

  it('sends with the options from the latest render', async () => {
    const agent = fakeAgent();
    const { result, rerender } = renderHook(({ model }) => useAgent(agent.provider, { model }), {
      initialProps: { model: 'small' as string | undefined },
    });
    rerender({ model: 'large' });
    await act(() => result.current.send('Hello'));
    expect(agent.calls[0].options.model).toBe('large');
  });

  it('drops an option that the latest render no longer passes', async () => {
    const agent = fakeAgent();
    const { result, rerender } = renderHook(
      ({ systemPrompt }: { systemPrompt?: string }) =>
        useAgent(agent.provider, systemPrompt ? { systemPrompt } : {}),
      { initialProps: { systemPrompt: 'Be brief' } as { systemPrompt?: string } },
    );
    rerender({});
    await act(() => result.current.send('Hello'));
    expect(agent.calls[0].options.systemPrompt).toBeUndefined();
  });

  it('aborts the response in flight on unmount', async () => {
    const agent = fakeAgent();
    const { result, unmount } = renderHook(() => useAgent(agent.provider));
    await act(() => result.current.send('Hello'));
    const signal = agent.calls[0].options.signal!;
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('keeps reporting changes under StrictMode', async () => {
    const agent = fakeAgent();
    const { result } = renderHook(() => useAgent(agent.provider), { wrapper: StrictMode });
    await act(() => result.current.send('Hello'));
    await act(async () => {
      agent.streams[0].push('Hi');
      agent.streams[0].close();
    });
    await waitFor(() => expect(result.current.state).toBe('complete'));
    expect(result.current.currentResponseText).toBe('Hi');
  });

  it('exposes the controller methods bound to it', async () => {
    const agent = fakeAgent();
    const { result } = renderHook(() => useAgent(agent.provider));
    const { send, reset, setMessages } = result.current;
    act(() => setMessages([{ id: 'm1', role: 'user', content: 'Saved' }]));
    expect(result.current.messages).toHaveLength(1);
    act(() => reset());
    expect(result.current.messages).toEqual([]);
    await act(() => send('Hello'));
    expect(agent.calls).toHaveLength(1);
  });
});
