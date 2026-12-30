import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { ChangeNotifier, isControllerHost } from '../utility/change-notifier.js';
import type { Attachment } from '../types/index.js';
import type { UploadProvider, UploadResult } from '../providers/upload-provider.js';

export type UploadState = 'idle' | 'uploading' | 'complete' | 'error';

export interface UploadControllerOptions {
  /** Maximum number of concurrent uploads. Default: 3 */
  concurrency?: number;
  /** Maximum retry attempts per file. Default: 2 */
  maxRetries?: number;
  /** Delay between retries in ms. Default: 1000 */
  retryDelay?: number;
  /** Per-file upload timeout in ms. Default: 300_000 (5 min) */
  uploadTimeout?: number;

  // --- Callbacks ---

  /** Called when an attachment's status or progress changes */
  onAttachmentUpdate?: (attachment: Attachment) => void;
  /** Called when a single file upload completes */
  onUploadComplete?: (attachment: Attachment, result: UploadResult) => void;
  /** Called when a single file upload fails (all retries exhausted) */
  onUploadError?: (attachment: Attachment, error: Error) => void;
  /**
   * Called when the entire queue is drained with zero errors.
   * Only fires when ALL queued files complete successfully.
   * If any file errored, this callback is NOT fired.
   */
  onAllComplete?: (results: ReadonlyMap<string, UploadResult>) => void;
  /** Called when the controller state changes */
  onStateChange?: (state: UploadState) => void;
}

/** Internal item in the upload queue */
interface QueueItem {
  attachment: Attachment;
  retryCount: number;
  abortController: AbortController;
}

/**
 * Sanitize a numeric option: return the value (floored to integer) if it's a
 * finite number >= min, otherwise return the default.
 * Prevents NaN/undefined/Infinity/fractional values from sneaking in.
 */
function _sanitizeInt(value: number | undefined, defaultValue: number, min: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(min, Math.floor(value));
  }
  return defaultValue;
}

/**
 * UploadController — orchestrates file uploads via an UploadProvider.
 *
 * Manages queue, concurrency, retry, abort, progress tracking, and URL validation.
 * Follows the same ReactiveController pattern as StreamingController.
 *
 * The Lit host is optional. Without one, listen with `subscribe()` and clean
 * up with `dispose()`:
 *
 * ```ts
 * const uploads = new UploadController(new MyUploadProvider());
 * const unsubscribe = uploads.subscribe(() => render(uploads.state, uploads.activeCount));
 * uploads.add(attachments);
 * uploads.dispose();
 * ```
 *
 * `results` is a `Map` updated in place, so it keeps the same identity as
 * uploads finish: it is not a valid snapshot for React `useSyncExternalStore`.
 * Read `state`, `activeCount` or `queuedCount` there, or track attachments
 * with `onAttachmentUpdate`.
 *
 * Inside a `LitElement`, pass the element first:
 *
 * @example
 * ```ts
 * import { UploadController } from '@loquix/core/controllers/upload.controller';
 * import { MyUploadProvider } from './my-upload-provider';
 *
 * class MyHost extends LitElement {
 *   private _upload = new UploadController(this, new MyUploadProvider(), {
 *     concurrency: 3,
 *     onUploadComplete: (attachment, result) => { ... },
 *   });
 * }
 * ```
 */
export class UploadController implements ReactiveController {
  private _host: ReactiveControllerHost | undefined;
  private _notifier: ChangeNotifier;
  private _provider: UploadProvider;
  private _options: Required<
    Pick<UploadControllerOptions, 'concurrency' | 'maxRetries' | 'retryDelay' | 'uploadTimeout'>
  > &
    UploadControllerOptions;

  private _state: UploadState = 'idle';
  private _queue: QueueItem[] = [];
  private _active: Map<string, QueueItem> = new Map();
  private _results: Map<string, UploadResult> = new Map();
  /** Retry timers keyed by attachment ID for per-attachment cancellation */
  private _retryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private _erroredIds: Set<string> = new Set();
  /** Tracks the latest known state of every attachment that passed through the controller */
  private _trackedAttachments: Map<string, Attachment> = new Map();

  constructor(provider: UploadProvider, options?: UploadControllerOptions);
  constructor(
    host: ReactiveControllerHost,
    provider: UploadProvider,
    options?: UploadControllerOptions,
  );
  constructor(
    hostOrProvider: ReactiveControllerHost | UploadProvider,
    providerOrOptions?: UploadProvider | UploadControllerOptions,
    maybeOptions?: UploadControllerOptions,
  ) {
    const host = isControllerHost(hostOrProvider) ? hostOrProvider : undefined;
    const provider = host
      ? (providerOrOptions as UploadProvider)
      : (hostOrProvider as UploadProvider);
    const options = (host ? maybeOptions : (providerOrOptions as UploadControllerOptions)) ?? {};
    this._host = host;
    this._notifier = new ChangeNotifier(host);
    this._provider = provider;
    this._options = {
      ...options,
      // Sanitize numeric options: use finite values or defaults.
      // Must come AFTER spread so sanitized values overwrite any raw options.
      concurrency: _sanitizeInt(options.concurrency, 3, 1),
      maxRetries: _sanitizeInt(options.maxRetries, 2, 0),
      retryDelay: _sanitizeInt(options.retryDelay, 1000, 0),
      uploadTimeout: _sanitizeInt(options.uploadTimeout, 300_000, 1000),
    };

    host?.addController(this);
  }

  /**
   * Listen for changes. The listener is called with no arguments after every
   * state, progress and queue change, not on subscribe. Returns an
   * unsubscribe function. Bound to the instance, so it can be passed on
   * directly (e.g. to `useSyncExternalStore`).
   */
  readonly subscribe = (listener: () => void): (() => void) => this._notifier.subscribe(listener);

  /**
   * Abort every upload, drop every listener and detach from the host, if any.
   * Safe to call more than once. Without a host the controller stays usable:
   * subscribe again and it works as before, which React StrictMode's
   * mount, cleanup, mount cycle relies on. With a host, treat it as final: the
   * controller is detached and no longer follows the host's lifecycle.
   */
  dispose(): void {
    this.abortAll();
    this._notifier.clear();
    this._host?.removeController(this);
    this._host = undefined;
  }

  hostConnected(): void {
    // No-op; uploads are started explicitly via add()
  }

  hostDisconnected(): void {
    this.abortAll();
  }

  // === Public getters ===

  /** Current controller state */
  get state(): UploadState {
    return this._state;
  }

  /** Completed upload results keyed by attachment ID */
  get results(): ReadonlyMap<string, UploadResult> {
    return this._results;
  }

  /** Number of currently in-flight uploads */
  get activeCount(): number {
    return this._active.size;
  }

  /** Number of items waiting in the queue */
  get queuedCount(): number {
    return this._queue.length;
  }

  // === Public methods ===

  /**
   * Queue attachments for upload.
   *
   * Each attachment is validated synchronously via `provider.validate()`.
   * Invalid files get `status: 'error'` immediately and are not queued.
   * Valid files are queued and processing begins immediately.
   */
  add(attachments: Attachment[]): void {
    let queued = false;
    for (const attachment of attachments) {
      // Track every attachment that passes through the controller
      this._trackedAttachments.set(attachment.id, attachment);

      // Skip if no File object
      if (!attachment.file) {
        const updated = { ...attachment, status: 'error' as const, error: 'No file provided' };
        this._trackedAttachments.set(attachment.id, updated);
        this._options.onAttachmentUpdate?.(updated);
        this._options.onUploadError?.(updated, new Error('No file provided'));
        this._erroredIds.add(attachment.id);
        continue;
      }

      // Synchronous validation via provider
      if (this._provider.validate) {
        const validationError = this._provider.validate(attachment.file);
        if (validationError) {
          const updated = { ...attachment, status: 'error' as const, error: validationError };
          this._trackedAttachments.set(attachment.id, updated);
          this._options.onAttachmentUpdate?.(updated);
          this._options.onUploadError?.(updated, new Error(validationError));
          this._erroredIds.add(attachment.id);
          continue;
        }
      }

      const item: QueueItem = {
        attachment: { ...attachment, status: 'pending', progress: 0 },
        retryCount: 0,
        abortController: new AbortController(),
      };

      this._queue.push(item);
      queued = true;
    }

    // With every slot busy nothing starts and the state stays 'uploading', so
    // the longer queue still needs its own notification.
    if (!this._drain() && queued) this._notifier.notify();
  }

  /**
   * Retry a failed attachment by re-queuing it.
   * Resets its retry count and status.
   *
   * Only errored attachments can be retried. Retrying an active, queued,
   * or already-completed attachment is a no-op to prevent duplicate uploads.
   *
   * @throws Error if attachmentId is unknown (never passed through the controller)
   */
  retry(attachmentId: string): void {
    const existing = this._findAttachmentById(attachmentId);
    if (!existing) {
      throw new Error(
        `UploadController: cannot retry unknown attachment "${attachmentId}". ` +
          `Only attachments previously passed to add() can be retried.`,
      );
    }

    // Only allow retrying errored attachments — prevent duplicate uploads
    if (!this._erroredIds.has(attachmentId)) {
      return; // No-op for active, queued, or completed attachments
    }

    // Don't retry if the attachment has no file (e.g., no-file or validation error)
    if (!existing.file) {
      return; // Keep errored state — file-less attachments can't be uploaded
    }

    // Re-run provider validation if available
    if (this._provider.validate) {
      const validationError = this._provider.validate(existing.file);
      if (validationError) {
        return; // Keep errored state — still fails validation
      }
    }

    const item: QueueItem = {
      attachment: {
        ...existing,
        status: 'pending',
        progress: 0,
        error: undefined,
      },
      retryCount: 0,
      abortController: new AbortController(),
    };

    // Remove from results and error tracking
    this._results.delete(attachmentId);
    this._erroredIds.delete(attachmentId);
    this._queue.push(item);
    if (!this._drain()) this._notifier.notify();
  }

  /**
   * Cancel a specific in-flight or queued upload.
   * Also clears any pending retry timer for this attachment.
   */
  cancel(attachmentId: string): void {
    if (!this._stop(attachmentId)) return;
    // Drain queue in case cancellation freed a concurrency slot. Notify only
    // if neither a started upload nor a state change already did.
    if (!this._drain()) this._notifier.notify();
  }

  /**
   * Forget an attachment: stop its upload if it is queued, active or waiting
   * on a retry, and drop its result and its error, so `results` and `state`
   * no longer count it. Use it when the user takes the attachment out of the
   * list; `cancel()` leaves a completed or errored attachment in place. An
   * unknown ID is a silent no-op.
   */
  remove(attachmentId: string): void {
    if (!this._trackedAttachments.has(attachmentId)) return;
    this._stop(attachmentId);
    this._trackedAttachments.delete(attachmentId);
    this._results.delete(attachmentId);
    this._erroredIds.delete(attachmentId);
    if (!this._drain()) this._notifier.notify();
  }

  /**
   * Abort all in-flight and queued uploads.
   * Clears retry timers. Does NOT clear results.
   */
  abortAll(): void {
    const stopped = this._stopAll();
    // One notification: the state change's, or the counts' if the state held.
    if (!this._updateState() && stopped) this._notifier.notify();
  }

  /**
   * Abort all uploads, clear results, and reset to idle.
   */
  reset(): void {
    const stopped = this._stopAll();
    const hadResults = this._results.size > 0;
    this._results.clear();
    this._erroredIds.clear();
    this._trackedAttachments.clear();
    if (!this._setState('idle') && (stopped || hadResults)) this._notifier.notify();
  }

  /**
   * Swap the upload provider. Aborts in-flight uploads if any.
   */
  setProvider(provider: UploadProvider): void {
    if (this._state === 'uploading') {
      console.warn(
        `[UploadController] setProvider() called while uploading. ` +
          `Aborting ${this._active.size} active upload(s).`,
      );
      this.abortAll();
    }
    this._provider = provider;
  }

  // === Private methods ===

  /**
   * Take the attachment out of the queue, clear its retry timer and abort it
   * if active, without notifying. Returns whether any of that applied.
   */
  private _stop(attachmentId: string): boolean {
    let removed = false;
    const queueIdx = this._queue.findIndex(item => item.attachment.id === attachmentId);
    if (queueIdx !== -1) {
      this._queue.splice(queueIdx, 1);
      removed = true;
    }
    const retryTimer = this._retryTimers.get(attachmentId);
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      this._retryTimers.delete(attachmentId);
      removed = true;
    }
    const activeItem = this._active.get(attachmentId);
    if (activeItem) {
      activeItem.abortController.abort();
      this._active.delete(attachmentId);
      removed = true;
    }
    return removed;
  }

  /**
   * Drop the item from the active uploads, unless a newer upload of the same
   * attachment took its place after it was cancelled or removed.
   */
  private _settle(id: string, item: QueueItem): void {
    if (this._active.get(id) === item) this._active.delete(id);
  }

  /**
   * Clear retry timers and the queue and abort every active upload, without
   * notifying. Returns whether anything was running or waiting.
   */
  private _stopAll(): boolean {
    const stopped = this._retryTimers.size > 0 || this._queue.length > 0 || this._active.size > 0;
    for (const [, timer] of this._retryTimers) {
      clearTimeout(timer);
    }
    this._retryTimers.clear();
    this._queue = [];
    for (const [, item] of this._active) {
      item.abortController.abort();
    }
    this._active.clear();
    return stopped;
  }

  /**
   * Start uploading queued items up to concurrency limit.
   * Returns whether it notified: an upload started or the state changed.
   */
  private _drain(): boolean {
    let started = false;
    while (this._queue.length > 0 && this._active.size < this._options.concurrency) {
      const item = this._queue.shift()!;
      this._startUpload(item);
      started = true;
    }
    return this._updateState() || started;
  }

  /** Execute a single upload */
  private async _startUpload(item: QueueItem): Promise<void> {
    const { attachment, abortController } = item;
    const id = attachment.id;

    this._active.set(id, item);

    // Update attachment status
    const uploading: Attachment = { ...attachment, status: 'uploading', progress: 0 };
    item.attachment = uploading;
    this._trackedAttachments.set(id, uploading);
    this._options.onAttachmentUpdate?.(uploading);
    this._notifier.notify();

    try {
      // Compose timeout signal with the per-file abort signal
      const timeoutSignal = AbortSignal.timeout(this._options.uploadTimeout);
      const composedSignal = AbortSignal.any([abortController.signal, timeoutSignal]);

      const result = await this._provider.upload(attachment.file!, {
        signal: composedSignal,
        onProgress: progress => {
          // Guard: skip progress updates if upload was cancelled
          if (abortController.signal.aborted) return;
          const updated: Attachment = { ...item.attachment, progress };
          item.attachment = updated;
          this._options.onAttachmentUpdate?.(updated);
          this._notifier.notify();
        },
      });

      // Guard: if cancelled while awaiting upload, discard the result
      if (abortController.signal.aborted) {
        this._settle(id, item);
        this._drain();
        return;
      }

      // URL validation: parse and check protocol
      this._validateUrl(result.url);

      // Success
      this._settle(id, item);
      this._results.set(id, result);

      const completed: Attachment = {
        ...item.attachment,
        status: 'complete',
        progress: 100,
        url: result.url,
      };
      item.attachment = completed;
      this._trackedAttachments.set(id, completed);
      this._options.onAttachmentUpdate?.(completed);
      this._options.onUploadComplete?.(completed, result);
    } catch (error) {
      this._settle(id, item);
      const err = error instanceof Error ? error : new Error(String(error));

      // Don't retry if aborted
      if (abortController.signal.aborted) {
        this._updateState();
        return;
      }

      // Retry if attempts remaining
      if (item.retryCount < this._options.maxRetries) {
        item.retryCount++;
        item.abortController = new AbortController(); // Fresh controller for retry

        const timer = setTimeout(() => {
          this._retryTimers.delete(id);
          this._queue.unshift(item); // Re-queue to front
          if (!this._drain()) this._notifier.notify();
        }, this._options.retryDelay);

        this._retryTimers.set(id, timer);
        // Give the freed slot to the next queued upload while this one waits.
        // The pending timer keeps the state 'uploading', so if nothing starts,
        // the drop in activeCount still needs its own notification.
        if (!this._drain()) this._notifier.notify();
        return;
      }

      // All retries exhausted
      this._erroredIds.add(id);
      const errored: Attachment = {
        ...item.attachment,
        status: 'error',
        error: err.message,
      };
      item.attachment = errored;
      this._trackedAttachments.set(id, errored);
      this._options.onAttachmentUpdate?.(errored);
      this._options.onUploadError?.(errored, err);
    }

    // After each upload settles (success or error), start the next one. One
    // notification covers the settled upload and whatever that changes.
    if (!this._drain()) this._notifier.notify();

    // Check if everything is done
    if (this._active.size === 0 && this._queue.length === 0 && this._retryTimers.size === 0) {
      // Only fire onAllComplete when there are zero errors
      if (this._erroredIds.size === 0) {
        this._options.onAllComplete?.(this._results);
      }
    }
  }

  /**
   * Validate a URL returned by the provider.
   * Throws if the URL is malformed or not HTTPS.
   */
  private _validateUrl(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`Invalid upload URL: ${url}`);
    }

    if (parsed.protocol !== 'https:') {
      throw new Error(`Upload URL must use HTTPS, got: ${parsed.protocol}`);
    }
  }

  /**
   * Derive controller state from current queue/active state.
   * Returns whether the state changed (and so notified).
   */
  private _updateState(): boolean {
    if (this._active.size > 0 || this._queue.length > 0 || this._retryTimers.size > 0) {
      return this._setState('uploading');
    } else if (this._erroredIds.size > 0) {
      return this._setState('error');
    } else if (this._results.size > 0) {
      return this._setState('complete');
    } else {
      return this._setState('idle');
    }
  }

  /** Set the state, notifying if it changed. Returns whether it changed. */
  private _setState(state: UploadState): boolean {
    if (this._state === state) return false;
    this._state = state;
    this._options.onStateChange?.(state);
    this._notifier.notify();
    return true;
  }

  /** Find an attachment by ID across queue, active, and tracked history */
  private _findAttachmentById(id: string): Attachment | undefined {
    const queued = this._queue.find(item => item.attachment.id === id);
    if (queued) return queued.attachment;

    const active = this._active.get(id);
    if (active) return active.attachment;

    // Check tracked attachments (includes errored/completed items)
    return this._trackedAttachments.get(id);
  }
}
