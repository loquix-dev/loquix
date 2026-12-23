import { expect } from '@open-wc/testing';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { ChangeNotifier, isControllerHost } from './change-notifier.js';

interface CountingHost extends ReactiveControllerHost {
  updates: number;
}

function createCountingHost(): CountingHost {
  return {
    updates: 0,
    addController(_controller: ReactiveController) {},
    removeController(_controller: ReactiveController) {},
    requestUpdate() {
      this.updates++;
    },
    updateComplete: Promise.resolve(true),
  };
}

/**
 * Capture errors rethrown asynchronously (queueMicrotask) while `fn` runs.
 * Mocha installs its own window.onerror; swap it out for the duration.
 */
async function captureAsyncErrors(fn: () => void): Promise<unknown[]> {
  const errors: unknown[] = [];
  const previous = window.onerror;
  window.onerror = (_message, _source, _line, _column, error) => {
    errors.push(error);
    return true;
  };
  try {
    fn();
    await new Promise(r => setTimeout(r, 0));
  } finally {
    window.onerror = previous;
  }
  return errors;
}

describe('ChangeNotifier', () => {
  it('notifies the host and every listener', () => {
    const host = createCountingHost();
    const notifier = new ChangeNotifier(host);
    let a = 0;
    let b = 0;
    notifier.subscribe(() => a++);
    notifier.subscribe(() => b++);

    notifier.notify();
    notifier.notify();

    expect(host.updates).to.equal(2);
    expect(a).to.equal(2);
    expect(b).to.equal(2);
  });

  it('works without a host', () => {
    const notifier = new ChangeNotifier();
    let calls = 0;
    notifier.subscribe(() => calls++);

    notifier.notify();

    expect(calls).to.equal(1);
  });

  it('does not call a listener on subscribe', () => {
    const notifier = new ChangeNotifier();
    let calls = 0;
    notifier.subscribe(() => calls++);

    expect(calls).to.equal(0);
  });

  it('unsubscribe stops calls and is safe to call twice', () => {
    const notifier = new ChangeNotifier();
    let calls = 0;
    const unsubscribe = notifier.subscribe(() => calls++);

    unsubscribe();
    unsubscribe();
    notifier.notify();

    expect(calls).to.equal(0);
  });

  it('removal during notify', () => {
    const notifier = new ChangeNotifier();
    const order: string[] = [];
    let unsubscribeB: () => void = () => {};
    notifier.subscribe(() => {
      order.push('a');
      unsubscribeB();
      notifier.subscribe(() => order.push('late'));
    });
    unsubscribeB = notifier.subscribe(() => order.push('b'));
    notifier.subscribe(() => order.push('c'));

    notifier.notify();

    expect(order).to.deep.equal(['a', 'c']);
  });

  it('isolates listener errors', async () => {
    const notifier = new ChangeNotifier();
    const boom = new Error('listener failed');
    let second = 0;
    notifier.subscribe(() => {
      throw boom;
    });
    notifier.subscribe(() => second++);

    const errors = await captureAsyncErrors(() => {
      expect(() => notifier.notify()).not.to.throw();
    });

    expect(second).to.equal(1);
    expect(errors).to.deep.equal([boom]);
  });

  it('clear() drops all listeners but keeps the host', () => {
    const host = createCountingHost();
    const notifier = new ChangeNotifier(host);
    let calls = 0;
    notifier.subscribe(() => calls++);

    notifier.clear();
    notifier.notify();

    expect(calls).to.equal(0);
    expect(host.updates).to.equal(1);
  });
});

describe('isControllerHost', () => {
  it('recognises a host and rejects options objects, providers, null', () => {
    expect(isControllerHost(createCountingHost())).to.equal(true);
    expect(isControllerHost({ onChunk: () => {} })).to.equal(false);
    expect(isControllerHost({ name: 'p', send: async () => ({}) })).to.equal(false);
    expect(isControllerHost({ addController: 'nope' })).to.equal(false);
    expect(isControllerHost(null)).to.equal(false);
    expect(isControllerHost(undefined)).to.equal(false);
  });
});
