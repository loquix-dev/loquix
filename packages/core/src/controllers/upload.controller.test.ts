import { expect } from '@open-wc/testing';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { UploadController } from './upload.controller.js';
import type { UploadProvider, UploadResult, UploadOptions } from '../providers/upload-provider.js';
import type { Attachment } from '../types/index.js';

// === Test helpers ===

function createMockHost(): ReactiveControllerHost {
  return {
    addController() {},
    removeController() {},
    requestUpdate() {},
    updateComplete: Promise.resolve(true),
  };
}

function createAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: `att-${Math.random().toString(36).slice(2, 8)}`,
    filename: 'test.png',
    filetype: 'image/png',
    size: 1024,
    status: 'pending',
    file: new File(['test-data'], 'test.png', { type: 'image/png' }),
    ...overrides,
  };
}

/**
 * Mock provider that resolves after a configurable delay.
 * Allows controlling behavior per-upload for testing.
 */
class MockProvider implements UploadProvider {
  readonly name = 'mock';
  uploadCalls: Array<{ file: File; options: UploadOptions }> = [];
  uploadDelay = 10;
  uploadError: Error | null = null;
  uploadResult: Partial<UploadResult> = {};
  validateFn: ((file: File) => string | undefined) | null = null;

  async upload(file: File, options: UploadOptions): Promise<UploadResult> {
    this.uploadCalls.push({ file, options });

    // Report progress in steps
    options.onProgress?.(0);

    await new Promise(r => setTimeout(r, this.uploadDelay));

    // Check abort
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (this.uploadError) {
      throw this.uploadError;
    }

    options.onProgress?.(100);

    return {
      url: 'https://cdn.example.com/test.png',
      assetId: 'asset-123',
      ...this.uploadResult,
    };
  }

  validate(file: File): string | undefined {
    return this.validateFn?.(file);
  }
}

/** Wait for all pending microtasks and timers */
function wait(ms = 50): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

// === Tests ===

describe('UploadController', () => {
  it('initializes in idle state', () => {
    const host = createMockHost();
    const provider = new MockProvider();
    const ctrl = new UploadController(host, provider);

    expect(ctrl.state).to.equal('idle');
    expect(ctrl.activeCount).to.equal(0);
    expect(ctrl.queuedCount).to.equal(0);
    expect(ctrl.results.size).to.equal(0);
  });

  it('uploads a single file successfully', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let completed: { attachment: Attachment; result: UploadResult } | null = null;

    const ctrl = new UploadController(host, provider, {
      onUploadComplete: (att, res) => {
        completed = { attachment: att, result: res };
      },
    });

    const att = createAttachment();
    ctrl.add([att]);

    await wait(100);

    expect(ctrl.state).to.equal('complete');
    expect(completed).to.not.be.null;
    expect(completed!.result.url).to.equal('https://cdn.example.com/test.png');
    expect(ctrl.results.size).to.equal(1);
    expect(ctrl.results.get(att.id)?.url).to.equal('https://cdn.example.com/test.png');
  });

  it('reports progress during upload', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    const progressValues: number[] = [];

    const ctrl = new UploadController(host, provider, {
      onAttachmentUpdate: att => {
        if (att.progress !== undefined) {
          progressValues.push(att.progress);
        }
      },
    });

    ctrl.add([createAttachment()]);
    await wait(100);

    expect(progressValues).to.include(0);
    expect(progressValues).to.include(100);
  });

  it('tracks state changes through lifecycle', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    const states: string[] = [];

    const ctrl = new UploadController(host, provider, {
      onStateChange: state => {
        states.push(state);
      },
    });

    ctrl.add([createAttachment()]);
    await wait(100);

    expect(states).to.include('uploading');
    expect(states).to.include('complete');
  });

  it('validates files before queueing', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.validateFn = file => (file.size > 500 ? 'Too large' : undefined);

    let errorAttachment: Attachment | null = null;
    const ctrl = new UploadController(host, provider, {
      onUploadError: att => {
        errorAttachment = att;
      },
    });

    const largeFile = new File(['x'.repeat(1000)], 'big.png', { type: 'image/png' });
    const att = createAttachment({ file: largeFile, size: 1000 });
    ctrl.add([att]);

    // Validation is synchronous — error should be immediate
    expect(errorAttachment).to.not.be.null;
    expect(errorAttachment!.status).to.equal('error');
    expect(errorAttachment!.error).to.equal('Too large');

    // Should not have called upload
    expect(provider.uploadCalls.length).to.equal(0);
  });

  it('handles files without a File object', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let errorAttachment: Attachment | null = null;

    const ctrl = new UploadController(host, provider, {
      onUploadError: att => {
        errorAttachment = att;
      },
    });

    const att = createAttachment({ file: undefined });
    ctrl.add([att]);

    expect(errorAttachment).to.not.be.null;
    expect(errorAttachment!.error).to.equal('No file provided');
  });

  it('respects concurrency limit', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 100;

    const ctrl = new UploadController(host, provider, { concurrency: 2 });

    ctrl.add([createAttachment(), createAttachment(), createAttachment()]);

    // Small wait for async start
    await wait(20);

    // Only 2 should be active, 1 queued
    expect(ctrl.activeCount).to.equal(2);
    expect(ctrl.queuedCount).to.equal(1);

    // Wait for all to complete
    await wait(300);
    expect(ctrl.state).to.equal('complete');
    expect(ctrl.results.size).to.equal(3);
  });

  it('retries failed uploads', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let callCount = 0;
    const originalUpload = provider.upload.bind(provider);

    provider.upload = async (file: File, options: UploadOptions) => {
      callCount++;
      if (callCount <= 2) {
        throw new Error('Transient error');
      }
      return originalUpload(file, options);
    };

    const ctrl = new UploadController(host, provider, {
      maxRetries: 2,
      retryDelay: 50,
    });

    ctrl.add([createAttachment()]);
    await wait(500);

    expect(callCount).to.equal(3); // 1 initial + 2 retries
    expect(ctrl.state).to.equal('complete');
  });

  it('reports error after all retries exhausted', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadError = new Error('Permanent failure');

    let errorMsg = '';
    const ctrl = new UploadController(host, provider, {
      maxRetries: 1,
      retryDelay: 20,
      onUploadError: (_, err) => {
        errorMsg = err.message;
      },
    });

    ctrl.add([createAttachment()]);
    await wait(300);

    expect(errorMsg).to.equal('Permanent failure');
    expect(ctrl.state).to.equal('error');
  });

  it('cancels a specific upload', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    const ctrl = new UploadController(host, provider);

    const att1 = createAttachment();
    const att2 = createAttachment();
    ctrl.add([att1, att2]);

    await wait(20);

    // Cancel first upload
    ctrl.cancel(att1.id);

    await wait(300);

    // Second should still complete
    expect(ctrl.results.has(att2.id)).to.be.true;
  });

  it('abortAll cancels everything', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    const ctrl = new UploadController(host, provider, { concurrency: 1 });

    ctrl.add([createAttachment(), createAttachment()]);
    await wait(20);

    ctrl.abortAll();

    expect(ctrl.activeCount).to.equal(0);
    expect(ctrl.queuedCount).to.equal(0);
  });

  it('reset clears everything and returns to idle', async () => {
    const host = createMockHost();
    const provider = new MockProvider();

    const ctrl = new UploadController(host, provider);
    ctrl.add([createAttachment()]);
    await wait(100);

    expect(ctrl.results.size).to.equal(1);

    ctrl.reset();

    expect(ctrl.state).to.equal('idle');
    expect(ctrl.results.size).to.equal(0);
    expect(ctrl.activeCount).to.equal(0);
    expect(ctrl.queuedCount).to.equal(0);
  });

  it('setProvider aborts active uploads and swaps provider', async () => {
    const host = createMockHost();
    const provider1 = new MockProvider();
    provider1.uploadDelay = 200;

    const ctrl = new UploadController(host, provider1);
    ctrl.add([createAttachment()]);
    await wait(20);

    expect(ctrl.activeCount).to.equal(1);

    const provider2 = new MockProvider();
    ctrl.setProvider(provider2);

    expect(ctrl.activeCount).to.equal(0);

    // New uploads should use provider2
    ctrl.add([createAttachment()]);
    await wait(100);

    expect(provider2.uploadCalls.length).to.be.greaterThan(0);
  });

  it('validates URL from provider result (rejects non-HTTPS)', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadResult = { url: 'http://insecure.example.com/file.png' };

    let errorMsg = '';
    const ctrl = new UploadController(host, provider, {
      maxRetries: 0,
      onUploadError: (_, err) => {
        errorMsg = err.message;
      },
    });

    ctrl.add([createAttachment()]);
    await wait(100);

    expect(errorMsg).to.include('HTTPS');
    expect(ctrl.state).to.equal('error');
  });

  it('validates URL from provider result (rejects malformed URL)', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadResult = { url: 'not-a-url' };

    let errorMsg = '';
    const ctrl = new UploadController(host, provider, {
      maxRetries: 0,
      onUploadError: (_, err) => {
        errorMsg = err.message;
      },
    });

    ctrl.add([createAttachment()]);
    await wait(100);

    expect(errorMsg).to.include('Invalid upload URL');
  });

  it('calls onAllComplete when queue is fully drained', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let allResults: ReadonlyMap<string, UploadResult> | null = null;

    const ctrl = new UploadController(host, provider, {
      onAllComplete: results => {
        allResults = results;
      },
    });

    const att1 = createAttachment();
    const att2 = createAttachment();
    ctrl.add([att1, att2]);

    await wait(200);

    expect(allResults).to.not.be.null;
    expect(allResults!.size).to.equal(2);
  });

  it('add while queue is draining processes new items', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 50;

    const ctrl = new UploadController(host, provider);

    ctrl.add([createAttachment()]);
    await wait(20);

    // Add more while first is in-flight
    ctrl.add([createAttachment()]);

    await wait(200);

    expect(ctrl.results.size).to.equal(2);
    expect(ctrl.state).to.equal('complete');
  });

  it('reset while uploading aborts and clears', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    const ctrl = new UploadController(host, provider);
    ctrl.add([createAttachment()]);
    await wait(20);

    expect(ctrl.state).to.equal('uploading');

    ctrl.reset();

    expect(ctrl.state).to.equal('idle');
    expect(ctrl.activeCount).to.equal(0);
    expect(ctrl.results.size).to.equal(0);
  });

  it('hostDisconnected aborts active uploads', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    const ctrl = new UploadController(host, provider);
    ctrl.add([createAttachment()]);
    await wait(20);

    expect(ctrl.activeCount).to.equal(1);

    ctrl.hostDisconnected();

    expect(ctrl.activeCount).to.equal(0);
  });

  it('manual retry re-queues a failed attachment', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let callCount = 0;

    provider.upload = async (file: File, options: UploadOptions) => {
      callCount++;
      if (callCount === 1) {
        throw new Error('First attempt fails');
      }
      options.onProgress?.(100);
      return { url: 'https://cdn.example.com/retry.png', assetId: 'asset-retry' };
    };

    let failedId = '';
    const ctrl = new UploadController(host, provider, {
      maxRetries: 0,
      onUploadError: att => {
        failedId = att.id;
      },
    });

    const att = createAttachment();
    ctrl.add([att]);
    await wait(100);

    expect(failedId).to.equal(att.id);
    expect(ctrl.state).to.equal('error');

    // Manual retry
    ctrl.retry(att.id);
    await wait(100);

    expect(ctrl.state).to.equal('complete');
    expect(ctrl.results.get(att.id)?.url).to.equal('https://cdn.example.com/retry.png');
  });

  it('retry throws for unknown attachment ID', () => {
    const host = createMockHost();
    const provider = new MockProvider();
    const ctrl = new UploadController(host, provider);

    try {
      ctrl.retry('unknown-id');
      expect.fail('Should have thrown');
    } catch (e) {
      expect((e as Error).message).to.include('cannot retry unknown attachment');
    }
  });

  it('cancel clears pending retry timer for the attachment', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let callCount = 0;

    provider.upload = async () => {
      callCount++;
      throw new Error('Always fails');
    };

    const ctrl = new UploadController(host, provider, {
      maxRetries: 3,
      retryDelay: 200,
    });

    const att = createAttachment();
    ctrl.add([att]);
    await wait(50);

    // First attempt failed, retry timer should be pending
    expect(callCount).to.equal(1);

    // Cancel before retry fires
    ctrl.cancel(att.id);

    // Wait longer than retryDelay to confirm the retry never fires
    await wait(400);
    expect(callCount).to.equal(1); // Still just the initial attempt
  });

  it('cancel of active upload drains queued items at concurrency=1', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    const ctrl = new UploadController(host, provider, { concurrency: 1 });

    const att1 = createAttachment();
    const att2 = createAttachment();
    ctrl.add([att1, att2]);

    await wait(20);

    // att1 should be active, att2 queued
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(1);

    // Cancel the active upload — should drain and start att2
    ctrl.cancel(att1.id);

    await wait(300);

    // att2 should have completed
    expect(ctrl.results.has(att2.id)).to.be.true;
    expect(ctrl.state).to.equal('complete');
  });

  it('validates concurrency >= 1', () => {
    const host = createMockHost();
    const provider = new MockProvider();

    // concurrency: 0 should be clamped to 1
    const ctrl = new UploadController(host, provider, { concurrency: 0 });
    const att = createAttachment();
    ctrl.add([att]);

    // Should not deadlock — at least 1 active
    expect(ctrl.activeCount).to.be.greaterThan(0);
  });

  it('onAllComplete is NOT called when there are errors', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    let allCompleteCalled = false;

    // First file succeeds, second fails
    let callCount = 0;
    provider.upload = async (file: File, options: UploadOptions) => {
      callCount++;
      if (callCount === 2) {
        throw new Error('Second file fails');
      }
      options.onProgress?.(100);
      return { url: 'https://cdn.example.com/ok.png' };
    };

    const ctrl = new UploadController(host, provider, {
      maxRetries: 0,
      onAllComplete: () => {
        allCompleteCalled = true;
      },
    });

    ctrl.add([createAttachment(), createAttachment()]);
    await wait(200);

    expect(allCompleteCalled).to.be.false;
    expect(ctrl.state).to.equal('error');
  });

  it('handles NaN/undefined option values gracefully', () => {
    const host = createMockHost();
    const provider = new MockProvider();

    // NaN values should fall back to defaults
    const ctrl = new UploadController(host, provider, {
      concurrency: NaN,
      maxRetries: undefined,
      uploadTimeout: Infinity,
    });

    // Should not deadlock — concurrency falls back to default (3)
    const att = createAttachment();
    ctrl.add([att]);
    expect(ctrl.activeCount).to.be.greaterThan(0);
  });

  it('retry is no-op for non-errored (completed) attachment', async () => {
    const host = createMockHost();
    const provider = new MockProvider();

    const ctrl = new UploadController(host, provider);

    const att = createAttachment();
    ctrl.add([att]);
    await wait(100);

    expect(ctrl.state).to.equal('complete');
    expect(ctrl.results.size).to.equal(1);
    expect(provider.uploadCalls.length).to.equal(1);

    // Retry on completed attachment — should be no-op
    ctrl.retry(att.id);
    await wait(100);

    // Upload should NOT have been called again
    expect(provider.uploadCalls.length).to.equal(1);
  });

  it('retry is no-op for active attachment', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    const ctrl = new UploadController(host, provider);

    const att = createAttachment();
    ctrl.add([att]);
    await wait(20);

    expect(ctrl.activeCount).to.equal(1);

    // Retry on active attachment — should be no-op
    ctrl.retry(att.id);

    // Should still have only 1 active upload (no duplicate)
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(0);

    // Cleanup
    ctrl.abortAll();
  });

  it('retry is no-op for file-less errored attachment', async () => {
    const host = createMockHost();
    const provider = new MockProvider();

    const ctrl = new UploadController(host, provider, { maxRetries: 0 });

    // Add attachment without a file — immediately errors
    const att = createAttachment({ file: undefined });
    ctrl.add([att]);

    expect(ctrl.state).to.equal('error');

    // Retry — should be no-op because there's no file
    ctrl.retry(att.id);
    await wait(50);

    // Upload should never have been called
    expect(provider.uploadCalls.length).to.equal(0);
    expect(ctrl.state).to.equal('error');
  });

  it('retry is no-op for validation-error attachment', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.validateFn = () => 'File too large';

    const ctrl = new UploadController(host, provider, { maxRetries: 0 });

    const att = createAttachment();
    ctrl.add([att]);

    expect(ctrl.state).to.equal('error');

    // Retry — should re-validate and fail again
    ctrl.retry(att.id);
    await wait(50);

    // Upload should never have been called
    expect(provider.uploadCalls.length).to.equal(0);
    expect(ctrl.state).to.equal('error');
  });

  it('fractional concurrency is floored to integer', () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 200;

    // concurrency: 1.9 should be floored to 1
    const ctrl = new UploadController(host, provider, { concurrency: 1.9 });

    ctrl.add([createAttachment(), createAttachment()]);

    // Should have exactly 1 active (floored from 1.9), 1 queued
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(1);

    ctrl.abortAll();
  });

  // === Codex-found fix tests ===

  it('cancel during upload prevents stale completion callback (1.9)', async () => {
    const host = createMockHost();
    const provider = new MockProvider();
    provider.uploadDelay = 100;

    const completedIds: string[] = [];
    const updatedStatuses: string[] = [];

    const ctrl = new UploadController(host, provider, {
      onUploadComplete: att => {
        completedIds.push(att.id);
      },
      onAttachmentUpdate: att => {
        updatedStatuses.push(`${att.id}:${att.status}`);
      },
    });

    const att = createAttachment();
    ctrl.add([att]);

    // Wait for upload to start but not finish
    await wait(30);
    expect(ctrl.activeCount).to.equal(1);

    // Cancel while upload is in-flight
    ctrl.cancel(att.id);

    // Wait long enough for the upload to have completed internally
    await wait(200);

    // The completion callback should NOT have been called
    expect(completedIds).to.not.include(att.id);

    // Verify attachment is not in results (results is a Map)
    expect(ctrl.results.has(att.id)).to.be.false;

    // Verify no status update to 'complete' occurred
    const completeStatuses = updatedStatuses.filter(s => s === `${att.id}:complete`);
    expect(completeStatuses).to.have.length(0);
  });
});

interface RecordingHost extends ReactiveControllerHost {
  updates: number;
  removed: ReactiveController[];
}

function createRecordingHost(): RecordingHost {
  return {
    updates: 0,
    removed: [],
    addController() {},
    removeController(controller: ReactiveController) {
      this.removed.push(controller);
    },
    requestUpdate() {
      this.updates++;
    },
    updateComplete: Promise.resolve(true),
  };
}

describe('UploadController host-free', () => {
  it('uploads without a host', async () => {
    const ctrl = new UploadController(new MockProvider());
    const att = createAttachment();

    ctrl.add([att]);
    await wait(100);

    expect(ctrl.state).to.equal('complete');
    expect(ctrl.results.get(att.id)?.url).to.equal('https://cdn.example.com/test.png');
  });

  it('subscribe is notified through the lifecycle', async () => {
    const ctrl = new UploadController(new MockProvider());
    const states: string[] = [];
    ctrl.subscribe(() => states.push(ctrl.state));

    ctrl.add([createAttachment()]);
    await wait(100);

    expect(states).to.include('uploading');
    expect(states[states.length - 1]).to.equal('complete');
  });

  it('with a host, notifies host and listeners', async () => {
    const host = createRecordingHost();
    const ctrl = new UploadController(host, new MockProvider());
    let calls = 0;
    ctrl.subscribe(() => calls++);

    ctrl.add([createAttachment()]);
    await wait(100);

    expect(calls).to.be.greaterThan(0);
    expect(host.updates).to.equal(calls);
  });

  it('dispose mid-flight', async () => {
    const host = createRecordingHost();
    const provider = new MockProvider();
    provider.uploadDelay = 100;
    const ctrl = new UploadController(host, provider);
    let calls = 0;
    ctrl.subscribe(() => calls++);
    ctrl.add([createAttachment()]);
    await wait(20);
    expect(ctrl.activeCount).to.equal(1);

    ctrl.dispose();
    const callsAtDispose = calls;
    await wait(150);

    expect(provider.uploadCalls[0].options.signal?.aborted).to.equal(true);
    expect(ctrl.activeCount).to.equal(0);
    expect(calls).to.equal(callsAtDispose);
    expect(host.removed).to.deep.equal([ctrl]);
  });

  it('dispose is idempotent', () => {
    const host = createRecordingHost();
    const ctrl = new UploadController(host, new MockProvider());

    ctrl.dispose();
    ctrl.dispose();

    expect(host.removed).to.deep.equal([ctrl]);
  });
});

describe('UploadController review fixes', () => {
  it('subscribe works when passed detached', async () => {
    const ctrl = new UploadController(new MockProvider());
    const { subscribe } = ctrl;
    let calls = 0;

    subscribe(() => calls++);
    ctrl.add([createAttachment()]);
    await wait(100);

    expect(calls).to.be.greaterThan(0);
  });
});

describe('UploadController notifies every getter change', () => {
  type Snapshot = { state: string; activeCount: number; queuedCount: number };

  /** Record the getters at every notification. */
  function track(ctrl: UploadController): Snapshot[] {
    const snapshots: Snapshot[] = [];
    ctrl.subscribe(() =>
      snapshots.push({
        state: ctrl.state,
        activeCount: ctrl.activeCount,
        queuedCount: ctrl.queuedCount,
      }),
    );
    return snapshots;
  }

  function current(ctrl: UploadController): Snapshot {
    return { state: ctrl.state, activeCount: ctrl.activeCount, queuedCount: ctrl.queuedCount };
  }

  it('add() notifies once when every slot is busy and the item is queued', () => {
    const provider = new MockProvider();
    provider.uploadDelay = 200;
    const ctrl = new UploadController(provider, { concurrency: 1 });
    ctrl.add([createAttachment()]);

    const snapshots = track(ctrl);
    ctrl.add([createAttachment()]);

    expect(ctrl.queuedCount).to.equal(1);
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('retry() notifies once when every slot is busy and the item is queued', async () => {
    const provider = new MockProvider();
    provider.uploadError = new Error('fail');
    const ctrl = new UploadController(provider, { concurrency: 1, maxRetries: 0 });
    const failed = createAttachment();
    ctrl.add([failed]);
    await wait(50);
    expect(ctrl.state).to.equal('error');

    provider.uploadError = null;
    provider.uploadDelay = 200;
    ctrl.add([createAttachment()]);
    expect(ctrl.activeCount).to.equal(1);

    const snapshots = track(ctrl);
    ctrl.retry(failed.id);

    expect(ctrl.queuedCount).to.equal(1);
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('notifies once when a failed attempt schedules a retry', async () => {
    const provider = new MockProvider();
    provider.uploadError = new Error('fail');
    const ctrl = new UploadController(provider, { maxRetries: 1, retryDelay: 500 });
    ctrl.add([createAttachment()]);
    expect(ctrl.activeCount).to.equal(1);

    const snapshots = track(ctrl);
    await wait(50);

    expect(ctrl.activeCount).to.equal(0);
    expect(ctrl.state).to.equal('uploading');
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('notifies when a retry timer re-queues an item while every slot is busy', async () => {
    const provider = new MockProvider();
    provider.uploadError = new Error('fail');
    const ctrl = new UploadController(provider, { concurrency: 1, maxRetries: 1, retryDelay: 60 });
    ctrl.add([createAttachment()]);
    await wait(30);
    expect(ctrl.activeCount).to.equal(0);

    // Fill the slot while the retry waits.
    provider.uploadError = null;
    provider.uploadDelay = 300;
    ctrl.add([createAttachment()]);
    expect(ctrl.activeCount).to.equal(1);

    const snapshots = track(ctrl);
    await wait(80);

    expect(ctrl.queuedCount).to.equal(1);
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });
  /**
   * Reports no progress, so every notification comes from a getter change.
   * With `failFirst`, the first upload fails fast; the others succeed after
   * `slowDelay` ms.
   */
  class QuietProvider extends MockProvider {
    failFirst = false;
    slowDelay = 300;
    async upload(file: File, options: UploadOptions): Promise<UploadResult> {
      this.uploadCalls.push({ file, options });
      if (this.failFirst && this.uploadCalls.length === 1) {
        await new Promise(r => setTimeout(r, 10));
        throw new Error('fail');
      }
      await new Promise(r => setTimeout(r, this.slowDelay));
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return { url: 'https://cdn.example.com/test.png', assetId: 'asset-123' };
    }
  }

  it('starts the next queued upload while a failed one waits to retry', async () => {
    const provider = new QuietProvider();
    provider.failFirst = true;
    const ctrl = new UploadController(provider, { concurrency: 1, maxRetries: 1, retryDelay: 60 });
    ctrl.add([createAttachment(), createAttachment()]);
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(1);

    const snapshots = track(ctrl);
    await wait(30);

    // The freed slot went to the queued upload, with one notification.
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(0);
    expect(provider.uploadCalls.length).to.equal(2);
    expect(snapshots).to.deep.equal([current(ctrl)]);

    // When the retry timer fires the slot is still busy: the retry waits in the queue.
    await wait(80);
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(1);
    expect(provider.uploadCalls.length).to.equal(2);

    // Once the slot frees up the retry runs, and the controller never exceeds concurrency.
    await wait(600);
    expect(provider.uploadCalls.length).to.equal(3);
    expect(ctrl.state).to.equal('complete');
    expect(ctrl.results.size).to.equal(2);
    expect(Math.max(...snapshots.map(s => s.activeCount))).to.equal(1);
    ctrl.dispose();
  });

  it('cancel() of the only active upload notifies once', async () => {
    const provider = new MockProvider();
    provider.uploadDelay = 200;
    const ctrl = new UploadController(provider);
    const att = createAttachment();
    ctrl.add([att]);

    const snapshots = track(ctrl);
    ctrl.cancel(att.id);

    expect(ctrl.state).to.equal('idle');
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('cancel() that frees a slot for a queued upload notifies once', () => {
    const provider = new QuietProvider();
    const ctrl = new UploadController(provider, { concurrency: 1 });
    const first = createAttachment();
    ctrl.add([first, createAttachment()]);

    const snapshots = track(ctrl);
    ctrl.cancel(first.id);

    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(0);
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('cancel() of a queued upload notifies once', () => {
    const provider = new MockProvider();
    provider.uploadDelay = 200;
    const ctrl = new UploadController(provider, { concurrency: 1 });
    const queued = createAttachment();
    ctrl.add([createAttachment(), queued]);

    const snapshots = track(ctrl);
    ctrl.cancel(queued.id);

    expect(ctrl.queuedCount).to.equal(0);
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('cancel() of an upload waiting to retry notifies once', async () => {
    const provider = new MockProvider();
    provider.uploadError = new Error('fail');
    const ctrl = new UploadController(provider, { maxRetries: 1, retryDelay: 500 });
    const att = createAttachment();
    ctrl.add([att]);
    await wait(50);
    expect(ctrl.state).to.equal('uploading');

    const snapshots = track(ctrl);
    ctrl.cancel(att.id);

    expect(ctrl.state).to.equal('idle');
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('cancel() of an unknown id does not notify', () => {
    const ctrl = new UploadController(new MockProvider());
    const snapshots = track(ctrl);

    ctrl.cancel('nope');

    expect(snapshots).to.deep.equal([]);
  });

  it('abortAll() with an active upload notifies once', () => {
    const provider = new MockProvider();
    provider.uploadDelay = 200;
    const ctrl = new UploadController(provider);
    ctrl.add([createAttachment()]);

    const snapshots = track(ctrl);
    ctrl.abortAll();

    expect(ctrl.state).to.equal('idle');
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('abortAll() with nothing running does not notify', () => {
    const ctrl = new UploadController(new MockProvider());
    const snapshots = track(ctrl);

    ctrl.abortAll();

    expect(snapshots).to.deep.equal([]);
  });

  it('reset() after a finished upload notifies once', async () => {
    const provider = new QuietProvider();
    provider.slowDelay = 10;
    const ctrl = new UploadController(provider);
    ctrl.add([createAttachment()]);
    await wait(50);
    expect(ctrl.state).to.equal('complete');

    const snapshots = track(ctrl);
    ctrl.reset();

    expect(ctrl.state).to.equal('idle');
    expect(ctrl.results.size).to.equal(0);
    expect(snapshots).to.deep.equal([current(ctrl)]);
  });

  it('the last upload succeeding notifies once', async () => {
    const provider = new QuietProvider();
    provider.slowDelay = 20;
    const ctrl = new UploadController(provider);
    ctrl.add([createAttachment()]);

    const snapshots = track(ctrl);
    await wait(60);

    expect(ctrl.state).to.equal('complete');
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });

  it('the last upload failing for good notifies once', async () => {
    const provider = new QuietProvider();
    provider.failFirst = true;
    const ctrl = new UploadController(provider, { maxRetries: 0 });
    ctrl.add([createAttachment()]);

    const snapshots = track(ctrl);
    await wait(40);

    expect(ctrl.state).to.equal('error');
    expect(snapshots).to.deep.equal([current(ctrl)]);
    ctrl.dispose();
  });
});

/** A provider whose uploads the test settles by hand. */
class ManualProvider implements UploadProvider {
  readonly name = 'manual';
  calls: Array<{
    options: UploadOptions;
    resolve: (result: UploadResult) => void;
    reject: (error: Error) => void;
  }> = [];

  upload(_file: File, options: UploadOptions): Promise<UploadResult> {
    return new Promise((resolve, reject) => this.calls.push({ options, resolve, reject }));
  }

  validate(file: File): string | undefined {
    return file.name.endsWith('.exe') ? 'Not allowed' : undefined;
  }
}

describe('UploadController remove', () => {
  it('drops a completed attachment and its result', async () => {
    const provider = new ManualProvider();
    const ctrl = new UploadController(provider);
    const att = createAttachment();
    ctrl.add([att]);
    provider.calls[0].resolve({ url: 'https://cdn.example.com/a.png' });
    await wait(0);
    expect(ctrl.state).to.equal('complete');

    let calls = 0;
    ctrl.subscribe(() => calls++);
    ctrl.remove(att.id);

    expect(ctrl.results.has(att.id)).to.equal(false);
    expect(ctrl.state).to.equal('idle');
    expect(calls).to.equal(1);
  });

  it('drops an errored attachment, so the others decide the state', async () => {
    const provider = new ManualProvider();
    const ctrl = new UploadController(provider);
    const bad = createAttachment({ file: new File(['x'], 'bad.exe') });
    const good = createAttachment();
    ctrl.add([bad, good]);
    provider.calls[0].resolve({ url: 'https://cdn.example.com/good.png' });
    await wait(0);
    expect(ctrl.state).to.equal('error');

    ctrl.remove(bad.id);

    expect(ctrl.state).to.equal('complete');
    expect(() => ctrl.retry(bad.id)).to.throw();
  });

  it('aborts an active upload and gives its slot to the next one', () => {
    const provider = new ManualProvider();
    const ctrl = new UploadController(provider, { concurrency: 1 });
    const first = createAttachment();
    ctrl.add([first, createAttachment()]);
    expect(ctrl.queuedCount).to.equal(1);

    ctrl.remove(first.id);

    expect(provider.calls[0].options.signal?.aborted).to.equal(true);
    expect(provider.calls).to.have.length(2);
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.queuedCount).to.equal(0);
  });

  it('ignores an unknown id', () => {
    const ctrl = new UploadController(new ManualProvider());
    let calls = 0;
    ctrl.subscribe(() => calls++);

    ctrl.remove('nope');

    expect(calls).to.equal(0);
    expect(ctrl.state).to.equal('idle');
  });

  it('a removed upload settling late leaves a new upload of the same id alone', async () => {
    const provider = new ManualProvider();
    const ctrl = new UploadController(provider);
    const att = createAttachment();
    ctrl.add([att]);
    ctrl.remove(att.id);
    ctrl.add([att]);
    expect(ctrl.activeCount).to.equal(1);

    provider.calls[0].resolve({ url: 'https://cdn.example.com/old.png' });
    await wait(0);
    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.state).to.equal('uploading');

    provider.calls[1].resolve({ url: 'https://cdn.example.com/new.png' });
    await wait(0);
    expect(ctrl.state).to.equal('complete');
    expect(ctrl.results.get(att.id)?.url).to.equal('https://cdn.example.com/new.png');
  });

  it('a cancelled upload failing late leaves a new upload of the same id alone', async () => {
    const provider = new ManualProvider();
    const ctrl = new UploadController(provider);
    const att = createAttachment();
    ctrl.add([att]);
    ctrl.cancel(att.id);
    ctrl.add([att]);

    provider.calls[0].reject(new DOMException('Aborted', 'AbortError') as unknown as Error);
    await wait(0);

    expect(ctrl.activeCount).to.equal(1);
    expect(ctrl.state).to.equal('uploading');
  });
});
