import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { StreamingController, sanitizeTimeoutMs } from './streaming.controller.js';
import { ChangeNotifier, isControllerHost } from '../utility/change-notifier.js';
import type {
  AgentProvider,
  AgentMessage,
  AgentMessageAttachment,
  AgentResponse,
} from '../providers/agent-provider.js';

export type AgentState = 'idle' | 'sending' | 'streaming' | 'paused' | 'complete' | 'error';

export interface AgentControllerOptions {
  /** Model identifier (e.g. "claude-sonnet-4-20250514") */
  model?: string;
  /** Inference parameters (temperature, top_p, max_tokens, etc.) */
  params?: Record<string, unknown>;
  /** System prompt to prepend to every send */
  systemPrompt?: string;

  /**
   * Timeout for provider.send() promise resolution in ms. Default: 60_000.
   * This is the time until the ReadableStream is returned, NOT until first chunk.
   *
   * Once `provider.send()` resolves, this timeout has no further effect —
   * it does NOT bound the total duration of the response stream. A stream
   * that runs longer than `sendTimeout` after it has started is left alone;
   * use `streamIdleTimeout` to bound silence within an already-started stream.
   *
   * Enforced by aborting the signal passed to `provider.send()` — it is
   * advisory, not a guarantee. A provider that ignores that signal (never
   * checks it, never forwards it to whatever it wraps) simply resolves late;
   * the timeout fires and has nothing left to enforce.
   *
   * Set 0 or `±Infinity` to disable. A negative value also disables it. A
   * `NaN` value (the usual cause is arithmetic on a missing config value)
   * falls back to the default instead — see `sanitizeTimeoutMs`. None of
   * these throw.
   */
  sendTimeout?: number;

  /**
   * Abort the response stream if no chunk arrives within this many ms.
   * Default: 60_000. Resets on every chunk, so a long but healthy stream is
   * never punished — only silence is. A paused stream does not count as idle.
   *
   * Set 0 or `±Infinity` to disable. A negative value also disables it. A
   * `NaN` value falls back to the default instead, for the same reason as
   * `sendTimeout` above — see `sanitizeTimeoutMs`. None of these throw.
   */
  streamIdleTimeout?: number;

  /** Maximum character length for a single message content. Default: 100_000 */
  maxMessageLength?: number;
  /** Maximum number of messages in conversation. Default: 200 */
  maxMessages?: number;

  // --- Callbacks ---

  /** Called when the response stream begins */
  onResponseStart?: (messageId: string) => void;
  /** Called for each text chunk */
  onResponseChunk?: (chunk: string, accumulated: string) => void;
  /** Called when the full response is received */
  onResponseComplete?: (message: AgentMessage) => void;
  /** Called on error */
  onError?: (error: Error) => void;
  /** Called when the controller state changes */
  onStateChange?: (state: AgentState) => void;
  /** Called when the messages array changes (for external sync/persistence) */
  onMessagesChange?: (messages: readonly AgentMessage[]) => void;
}

let _nextMsgId = 0;
function generateMessageId(): string {
  return `msg-${Date.now()}-${++_nextMsgId}`;
}

/**
 * AgentController — orchestrates AI/LLM conversations via an AgentProvider.
 *
 * Composes StreamingController internally for response streaming. Manages
 * conversation history, send lifecycle, abort, pause/resume, and payload limits.
 *
 * The Lit host is optional. Without one, listen with `subscribe()` and clean
 * up with `dispose()`:
 *
 * ```ts
 * const agent = new AgentController(new MyAIProvider());
 * const unsubscribe = agent.subscribe(() => {
 *   render(agent.messages, agent.currentResponseText);
 * });
 * // Resolves once the response starts streaming, not when it finishes.
 * await agent.send('Hello');
 *
 * // Later, when the UI goes away: aborts any response still streaming.
 * agent.dispose();
 * ```
 *
 * Inside a `LitElement`, pass the element first and it re-renders on every
 * change:
 *
 * @example
 * ```ts
 * import { AgentController } from '@loquix/core/controllers/agent.controller';
 * import { MyAIProvider } from './my-ai-provider';
 *
 * class MyChat extends LitElement {
 *   private _agent = new AgentController(this, new MyAIProvider(), {
 *     model: 'claude-sonnet-4-20250514',
 *     onResponseComplete: (msg) => { ... },
 *   });
 *
 *   async handleSend(text: string) {
 *     await this._agent.send(text);
 *   }
 * }
 * ```
 */
export class AgentController implements ReactiveController {
  private _host: ReactiveControllerHost | undefined;
  private _notifier: ChangeNotifier;
  private _provider: AgentProvider;
  private _streaming: StreamingController;
  private _options: AgentControllerOptions;

  private _state: AgentState = 'idle';
  private _messages: AgentMessage[] = [];
  private _abortController: AbortController | null = null;
  private _currentResponseId: string | null = null;
  private _currentResponse: AgentResponse | null = null;
  /**
   * The `sendTimeout` timer for the in-flight `send()` cycle, if any. A
   * field (mirroring a `send()` local of the same name) rather than a
   * `send()` local alone, so `abort()` (and `reset()`/`hostDisconnected()`,
   * which both route through it) can clear it even though it's only
   * otherwise cleared once the provider's promise settles — a provider that
   * ignores its abort signal and never resolves would otherwise leave this
   * pending for the full duration, keeping a discarded controller (and, in
   * Node/SSR, the event loop) alive.
   *
   * Because it's shared, `send()`'s own settle paths must not clear it
   * unconditionally: if this cycle settles late — its abort rejection lands
   * as a microtask after `abort()` already returned — a *later* `send()`
   * cycle may have already armed its own timer and written it here first.
   * Each settle path clears its own local timer id unconditionally, and
   * only nulls this field when it still points at that same id.
   */
  private _sendTimeoutId: ReturnType<typeof setTimeout> | undefined = undefined;

  constructor(provider: AgentProvider, options?: AgentControllerOptions);
  constructor(
    host: ReactiveControllerHost,
    provider: AgentProvider,
    options?: AgentControllerOptions,
  );
  constructor(
    hostOrProvider: ReactiveControllerHost | AgentProvider,
    providerOrOptions?: AgentProvider | AgentControllerOptions,
    maybeOptions?: AgentControllerOptions,
  ) {
    const host = isControllerHost(hostOrProvider) ? hostOrProvider : undefined;
    const provider = host
      ? (providerOrOptions as AgentProvider)
      : (hostOrProvider as AgentProvider);
    const options = (host ? maybeOptions : (providerOrOptions as AgentControllerOptions)) ?? {};
    this._host = host;
    this._notifier = new ChangeNotifier(host);
    this._provider = provider;
    this._options = {
      sendTimeout: 60_000,
      streamIdleTimeout: 60_000,
      maxMessageLength: 100_000,
      maxMessages: 200,
      ...options,
    };

    // Compose StreamingController — delegates stream consumption
    // Built host-free: its changes reach the host and listeners through this
    // controller's own notifier, subscribed below.
    this._streaming = new StreamingController({
      onChunk: (chunk, accumulated) => {
        this._options.onResponseChunk?.(chunk, accumulated);
      },
      onComplete: fullText => {
        this._handleStreamComplete(fullText);
      },
      onError: error => {
        this._setState('error');
        this._options.onError?.(error);
      },
      onStateChange: streamState => {
        // Map streaming controller states → agent states
        if (streamState === 'streaming') {
          this._setState('streaming');
        } else if (streamState === 'paused') {
          this._setState('paused');
        }
        // 'complete' and 'error' are handled in onComplete/onError callbacks
      },
    });
    this._streaming.subscribe(() => this._notifier.notify());

    host?.addController(this);
  }

  /**
   * Listen for changes. The listener is called with no arguments after every
   * state change and streamed chunk, not on subscribe. Returns an unsubscribe
   * function. Bound to the instance, so it can be passed on directly
   * (e.g. to `useSyncExternalStore`).
   */
  readonly subscribe = (listener: () => void): (() => void) => this._notifier.subscribe(listener);

  /**
   * Abort any in-flight send, drop every listener and detach from the host, if
   * any.
   * Safe to call more than once. Without a host the controller stays usable:
   * subscribe again and it streams as before, which React StrictMode's
   * mount, cleanup, mount cycle relies on. With a host, treat it as final: the
   * controller is detached and no longer follows the host's lifecycle.
   */
  dispose(): void {
    this.abort();
    // abort(), not dispose(): disposing the inner stream would drop the
    // forwarding listener wired in the constructor, and a reused agent would
    // stop reporting chunks.
    this._streaming.abort();
    this._notifier.clear();
    this._host?.removeController(this);
    this._host = undefined;
  }

  hostConnected(): void {
    // No-op; conversations are started explicitly via send()
  }

  hostDisconnected(): void {
    this.abort();
  }

  // === Public getters ===

  /** Current controller state */
  get state(): AgentState {
    return this._state;
  }

  /** Full conversation history */
  get messages(): readonly AgentMessage[] {
    return this._messages;
  }

  /** Text accumulated so far in the current response */
  get currentResponseText(): string {
    return this._streaming.text;
  }

  /** Whether the controller is currently streaming a response */
  get isStreaming(): boolean {
    return this._state === 'streaming' || this._state === 'paused';
  }

  // === Public methods ===

  /**
   * Send a user message and start streaming the assistant's response.
   *
   * @param content - User message text
   * @param attachments - Optional file attachments
   * @throws Error if called while already streaming (must abort first)
   */
  async send(content: string, attachments?: AgentMessageAttachment[]): Promise<void> {
    // Guard: cannot send while streaming
    if (this._state === 'sending' || this._state === 'streaming' || this._state === 'paused') {
      throw new Error(
        `AgentController: cannot send() while in "${this._state}" state. Call abort() first.`,
      );
    }

    // Payload limits
    const maxLen = this._options.maxMessageLength ?? 100_000;
    if (content.length > maxLen) {
      throw new Error(
        `AgentController: message content exceeds maxMessageLength (${content.length} > ${maxLen})`,
      );
    }

    // Each send() adds a user message + assistant response = 2 messages.
    // Check that there is room for at least 2 more messages.
    const maxMsgs = this._options.maxMessages ?? 200;
    if (this._messages.length + 2 > maxMsgs) {
      throw new Error(
        `AgentController: conversation would exceed maxMessages (${this._messages.length} + 2 > ${maxMsgs})`,
      );
    }

    // Create and append user message
    const userMessage: AgentMessage = {
      id: generateMessageId(),
      role: 'user',
      content,
      attachments,
    };
    this._messages = [...this._messages, userMessage];
    this._options.onMessagesChange?.(this._messages);
    this._notifier.notify();

    // Create abort controller for this send cycle.
    // Capture local signal ref — abort() nulls _abortController, but the catch
    // block still needs to check if abort was the cause.
    this._abortController = new AbortController();
    const localSignal = this._abortController.signal;
    this._setState('sending');

    // Bound only the wait for provider.send() to resolve with a stream — NOT
    // the stream itself. Built from an own AbortController + setTimeout
    // (rather than AbortSignal.timeout) so the timer can be cleared the
    // instant provider.send() settles, leaving no lingering effect on
    // whatever the returned stream goes on to do.
    const sendTimeoutMs = sanitizeTimeoutMs(this._options.sendTimeout, 60_000);
    // Local to this send() cycle — `this._sendTimeoutId` is a shared field so
    // abort() can clear a still-pending timer from outside, but if THIS
    // cycle settles late (its own abort rejection lands as a microtask after
    // abort() has already returned) after a *later* send() cycle has already
    // armed its own timer and written it to the field, clearing the field
    // unconditionally here would disarm that later cycle's timer instead of
    // this one. Clear the local unconditionally, but only touch the shared
    // field when it still points at this cycle's own timer.
    let sendTimeoutId: ReturnType<typeof setTimeout> | undefined;

    try {
      // Compose timeout signal with user abort signal
      const signals: AbortSignal[] = [localSignal];
      if (sendTimeoutMs > 0) {
        const sendTimeoutController = new AbortController();
        sendTimeoutId = setTimeout(() => {
          sendTimeoutController.abort(
            new DOMException(
              'AgentController: sendTimeout exceeded before provider.send() resolved',
              'TimeoutError',
            ),
          );
        }, sendTimeoutMs);
        this._sendTimeoutId = sendTimeoutId;
        signals.push(sendTimeoutController.signal);
      }
      const composedSignal = AbortSignal.any(signals);

      // Call provider
      const response = await this._provider.send([...this._messages], {
        signal: composedSignal,
        model: this._options.model,
        params: this._options.params,
        systemPrompt: this._options.systemPrompt,
      });

      // provider.send() has resolved — sendTimeout no longer applies.
      clearTimeout(sendTimeoutId);
      if (this._sendTimeoutId === sendTimeoutId) {
        this._sendTimeoutId = undefined;
      }

      // The provider settled at (or after) the same instant sendTimeout
      // fired: composedSignal is aborted for the timeout reason even though
      // provider.send() actually resolved (a provider that doesn't check its
      // signal before returning has exactly this shape). Surface the
      // timeout rather than a response that will never produce a byte — an
      // app that opens a message bubble on onResponseStart would otherwise
      // flash an empty one for a response that's already dead.
      if (composedSignal.aborted && !localSignal.aborted) {
        throw composedSignal.reason;
      }

      // If aborted while awaiting send(), bail out
      if (localSignal.aborted) {
        return;
      }

      this._currentResponse = response;
      this._currentResponseId = response.id;

      // Notify response start
      this._options.onResponseStart?.(response.id);

      // Delegate stream consumption to StreamingController
      // Note: connect() is async and runs the read loop, but we don't await it here.
      // StreamingController manages its own lifecycle via callbacks.
      this._streaming.connect(response.stream, {
        // `StreamingController.connect()` itself defaults to no idle timeout
        // (0) — only `AgentController` opts into a 60s default, and it must
        // resolve that default here rather than lean on connect()'s own,
        // since `this._options.streamIdleTimeout` can be a literal
        // `undefined` (e.g. a caller spreading in an unset config value)
        // even though the constructor merge normally fills it in.
        idleTimeout: sanitizeTimeoutMs(this._options.streamIdleTimeout, 60_000),
      });
    } catch (error) {
      clearTimeout(sendTimeoutId);
      if (this._sendTimeoutId === sendTimeoutId) {
        this._sendTimeoutId = undefined;
      }

      // If aborted, silently return to idle (abort() already set state)
      if (localSignal.aborted) {
        // abort() already set state to 'idle', so just return
        return;
      }

      this._setState('error');
      this._options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Pause the response stream */
  pause(): void {
    this._streaming.pause();
  }

  /** Resume the response stream */
  resume(): void {
    this._streaming.resume();
  }

  /**
   * Abort the current request or stream.
   *
   * - During 'sending': cancels the provider.send() promise
   * - During 'streaming'/'paused': cancels the stream reader
   * - During 'idle'/'complete': no-op
   */
  abort(): void {
    // Clear the sendTimeout timer even if the provider's promise never
    // settles on its own (a provider that ignores the abort signal has
    // exactly this shape) — otherwise it fires up to `sendTimeout` later on
    // a discarded controller. reset() and hostDisconnected() both route
    // through abort() and inherit this.
    clearTimeout(this._sendTimeoutId);
    this._sendTimeoutId = undefined;

    // Signal the abort to cancel provider.send() if still in-flight
    this._abortController?.abort();
    this._abortController = null;

    // Cancel the stream reader if streaming
    if (this._state === 'streaming' || this._state === 'paused') {
      this._streaming.abort();
    }

    this._currentResponseId = null;
    this._currentResponse = null;

    if (this._state !== 'idle' && this._state !== 'complete') {
      this._setState('idle');
    }
  }

  /**
   * Reset: abort, clear messages, return to idle.
   */
  reset(): void {
    this.abort();
    this._messages = [];
    this._streaming.reset();
    this._options.onMessagesChange?.(this._messages);
    this._setState('idle');
    this._notifier.notify();
  }

  /**
   * Restore conversation from persistence.
   * Must be called while idle.
   */
  setMessages(messages: AgentMessage[]): void {
    if (this._state === 'sending' || this._state === 'streaming' || this._state === 'paused') {
      throw new Error(
        `AgentController: cannot setMessages() while in "${this._state}" state. Call abort() first.`,
      );
    }
    this._messages = [...messages];
    this._options.onMessagesChange?.(this._messages);
    this._notifier.notify();
  }

  /**
   * Swap the agent provider. Aborts in-flight requests if any.
   */
  setProvider(provider: AgentProvider): void {
    if (this._state !== 'idle' && this._state !== 'complete') {
      console.warn(
        `[AgentController] setProvider() called while in "${this._state}" state. Aborting.`,
      );
      this.abort();
    }
    this._provider = provider;
  }

  /**
   * Update options (model, params, systemPrompt, etc.) without swapping provider.
   */
  updateOptions(partial: Partial<AgentControllerOptions>): void {
    this._options = { ...this._options, ...partial };
  }

  // === Private methods ===

  /** Called by StreamingController when the stream completes */
  private _handleStreamComplete(fullText: string): void {
    // Guard: if abort() was called, the reader.cancel() may still resolve with
    // done=true, triggering StreamingController's onComplete. Ignore it.
    if (this._state === 'idle' || this._state === 'error') {
      return;
    }

    const assistantMessage: AgentMessage = {
      id: this._currentResponseId || generateMessageId(),
      role: 'assistant',
      content: fullText,
      metadata: this._currentResponse?.metadata,
    };

    this._messages = [...this._messages, assistantMessage];
    this._currentResponseId = null;
    this._currentResponse = null;
    this._abortController = null;

    this._setState('complete');
    this._options.onResponseComplete?.(assistantMessage);
    this._options.onMessagesChange?.(this._messages);
    this._notifier.notify();
  }

  private _setState(state: AgentState): void {
    if (this._state !== state) {
      this._state = state;
      this._options.onStateChange?.(state);
      this._notifier.notify();
    }
  }
}
