import { useMemo, useRef, useState } from 'react';
import {
  AgentController,
  type AgentControllerOptions,
  type AgentState,
} from '@loquix/core/controllers/agent.controller';
import type {
  AgentMessage,
  AgentMessageAttachment,
  AgentProvider,
} from '@loquix/core/providers/agent-provider';
import {
  latestCallbacks,
  useControllerSnapshot,
  useDisposeOnUnmount,
  useIsomorphicLayoutEffect,
  useLatest,
} from './internal.js';

const CALLBACKS = [
  'onResponseStart',
  'onResponseChunk',
  'onResponseComplete',
  'onError',
  'onStateChange',
  'onMessagesChange',
] as const satisfies readonly (keyof AgentControllerOptions)[];

export interface UseAgentResult {
  /** Current controller state. */
  state: AgentState;
  /** Full conversation history. */
  messages: readonly AgentMessage[];
  /** Text accumulated so far in the current response. */
  currentResponseText: string;
  /** Whether a response is streaming or paused. */
  isStreaming: boolean;
  send(content: string, attachments?: AgentMessageAttachment[]): Promise<void>;
  pause(): void;
  resume(): void;
  abort(): void;
  reset(): void;
  setMessages(messages: AgentMessage[]): void;
  /** The controller itself, for anything the hook does not expose. */
  controller: AgentController;
}

function read(controller: AgentController) {
  return {
    state: controller.state,
    messages: controller.messages,
    currentResponseText: controller.currentResponseText,
    isStreaming: controller.isStreaming,
  };
}

/**
 * Run a conversation with an `AgentController` that lives as long as the
 * component. Re-renders on every state change and streamed chunk.
 *
 * - Callbacks: the latest render's are called; changing them recreates nothing.
 * - Other options (`model`, `params`, `systemPrompt`, limits, timeouts): the
 *   latest render's apply to the next `send()`.
 * - Provider: a new one is swapped in with `setProvider()`, so the
 *   conversation survives. Create it outside the component or memoize it; a
 *   new object on every render aborts a response in flight.
 * - Unmount aborts the response in flight.
 */
export function useAgent(
  provider: AgentProvider,
  options?: AgentControllerOptions,
): UseAgentResult {
  const optionsRef = useLatest(options);
  const [controller] = useState(
    () => new AgentController(provider, { ...options, ...latestCallbacks(optionsRef, CALLBACKS) }),
  );
  useDisposeOnUnmount(controller);

  useIsomorphicLayoutEffect(() => {
    controller.setProvider(provider);
  }, [controller, provider]);

  // Options follow every render. A key dropped since the last render is set
  // to undefined, which the controller reads as "use the default".
  const appliedKeys = useRef<string[]>([]);
  useIsomorphicLayoutEffect(() => {
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(options ?? {})) {
      if (!(CALLBACKS as readonly string[]).includes(key)) patch[key] = value;
    }
    for (const key of appliedKeys.current) {
      if (!(key in patch)) patch[key] = undefined;
    }
    appliedKeys.current = Object.keys(patch);
    controller.updateOptions(patch as Partial<AgentControllerOptions>);
  });

  const snapshot = useControllerSnapshot(controller, read);
  const methods = useMemo(
    () => ({
      send: (content: string, attachments?: AgentMessageAttachment[]) =>
        controller.send(content, attachments),
      pause: () => controller.pause(),
      resume: () => controller.resume(),
      abort: () => controller.abort(),
      reset: () => controller.reset(),
      setMessages: (messages: AgentMessage[]) => controller.setMessages(messages),
    }),
    [controller],
  );
  return { ...snapshot, ...methods, controller };
}
