import { useMemo, useState } from 'react';
import {
  UploadController,
  type UploadControllerOptions,
  type UploadState,
} from '@loquix/core/controllers/upload.controller';
import type { UploadProvider, UploadResult } from '@loquix/core/providers/upload-provider';
import type { Attachment } from '@loquix/core';
import {
  latestCallbacks,
  useControllerSnapshot,
  useDisposeOnUnmount,
  useIsomorphicLayoutEffect,
  useLatest,
} from './internal.js';

const CALLBACKS = [
  'onAttachmentUpdate',
  'onUploadComplete',
  'onUploadError',
  'onAllComplete',
  'onStateChange',
] as const satisfies readonly (keyof UploadControllerOptions)[];

export interface UseUploadsResult {
  /**
   * Every attachment passed to `add()` and not removed, in order, with its
   * latest status and progress. Ready to bind to an attachment panel.
   */
  attachments: Attachment[];
  /** Completed upload results keyed by attachment id. A new Map on every change. */
  results: ReadonlyMap<string, UploadResult>;
  state: UploadState;
  /** Number of uploads in flight. */
  activeCount: number;
  /** Number of uploads waiting for a slot. */
  queuedCount: number;
  /**
   * List the attachments and queue them for upload. An attachment whose id is
   * already listed replaces it, and its upload starts over.
   */
  add(attachments: Attachment[]): void;
  /** Stop the attachment's upload, forget its result or error, and unlist it. */
  remove(attachmentId: string): void;
  retry(attachmentId: string): void;
  /** Stop every upload and unlist the attachments that had not finished. */
  abortAll(): void;
  /** Abort every upload, clear the results and empty the list. */
  reset(): void;
  /** The controller itself, for anything the hook does not expose. */
  controller: UploadController;
}

interface Snapshot {
  state: UploadState;
  activeCount: number;
  queuedCount: number;
  results: ReadonlyMap<string, UploadResult>;
}

function read(controller: UploadController): Snapshot {
  return {
    state: controller.state,
    activeCount: controller.activeCount,
    queuedCount: controller.queuedCount,
    // The controller updates one Map in place; a copy can change identity.
    results: new Map(controller.results),
  };
}

function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  if (a.state !== b.state || a.activeCount !== b.activeCount || a.queuedCount !== b.queuedCount) {
    return false;
  }
  if (a.results.size !== b.results.size) return false;
  for (const [id, result] of a.results) {
    if (b.results.get(id) !== result) return false;
  }
  return true;
}

/** Keep the attachments that finished, either way. */
function settled(list: Attachment[]): Attachment[] {
  const kept = list.filter(a => a.status === 'complete' || a.status === 'error');
  return kept.length === list.length ? list : kept;
}

/** Replace the attachment with the same id, or return the list unchanged. */
function replace(list: Attachment[], attachment: Attachment): Attachment[] {
  const index = list.findIndex(a => a.id === attachment.id);
  if (index === -1) return list;
  const next = list.slice();
  next[index] = attachment;
  return next;
}

/**
 * Upload files through an `UploadController` that lives as long as the
 * component, and keep the list of attachments an attachment panel shows.
 * Re-renders on every status, progress and queue change.
 *
 * - Callbacks: the latest render's are called; changing them recreates nothing.
 * - Other options (`concurrency`, retries, timeout): read when the controller
 *   is created.
 * - Provider: a new one is swapped in with `setProvider()`; finished
 *   attachments and results survive, uploads in flight are aborted and
 *   unlisted. Create it outside the component or memoize it.
 * - Unmount aborts every upload.
 */
export function useUploads(
  provider: UploadProvider,
  options?: UploadControllerOptions,
): UseUploadsResult {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const optionsRef = useLatest(options);
  const [controller] = useState(() => {
    const callbacks = latestCallbacks(optionsRef, CALLBACKS);
    return new UploadController(provider, {
      ...options,
      ...callbacks,
      onAttachmentUpdate: attachment => {
        setAttachments(list => replace(list, attachment));
        callbacks.onAttachmentUpdate(attachment);
      },
    });
  });
  useDisposeOnUnmount(controller);

  useIsomorphicLayoutEffect(() => {
    // setProvider() aborts uploads in flight; unlist them as abortAll() does.
    const aborts = controller.state === 'uploading';
    controller.setProvider(provider);
    if (aborts) setAttachments(settled);
  }, [controller, provider]);

  const snapshot = useControllerSnapshot(controller, read, sameSnapshot);
  const methods = useMemo(
    () => ({
      add: (added: Attachment[]) => {
        setAttachments(list => {
          let next = list;
          for (const attachment of added) {
            const replaced = replace(next, attachment);
            next = replaced === next ? [...next, attachment] : replaced;
          }
          return next;
        });
        // A listed id starts over: stop its upload and forget its outcome.
        for (const attachment of added) controller.remove(attachment.id);
        controller.add(added);
      },
      remove: (attachmentId: string) => {
        controller.remove(attachmentId);
        setAttachments(list => list.filter(a => a.id !== attachmentId));
      },
      retry: (attachmentId: string) => controller.retry(attachmentId),
      abortAll: () => {
        controller.abortAll();
        setAttachments(settled);
      },
      reset: () => {
        controller.reset();
        setAttachments([]);
      },
    }),
    [controller],
  );
  return { attachments, ...snapshot, ...methods, controller };
}
