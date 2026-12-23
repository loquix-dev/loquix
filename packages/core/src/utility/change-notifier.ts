import type { ReactiveControllerHost } from 'lit';

/**
 * Whether `value` is a Lit `ReactiveControllerHost`, recognised by having an
 * `addController` function. Providers and options objects have none, which is
 * what lets controllers accept an optional host as their first argument.
 */
export function isControllerHost(value: unknown): value is ReactiveControllerHost {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { addController?: unknown }).addController === 'function'
  );
}

/**
 * Change notification shared by the controllers: requests an update from the
 * host, when there is one, and calls every subscribed listener.
 *
 * Listeners are called with no arguments, after the controller's state has
 * changed. A listener that throws does not stop the others; its error is
 * rethrown asynchronously so it still reaches the console.
 */
export class ChangeNotifier {
  private readonly _host: ReactiveControllerHost | undefined;
  private readonly _listeners = new Set<() => void>();

  constructor(host?: ReactiveControllerHost) {
    this._host = host;
  }

  notify(): void {
    this._host?.requestUpdate();
    for (const listener of [...this._listeners]) {
      // Skip a listener unsubscribed earlier in this same pass.
      if (!this._listeners.has(listener)) continue;
      try {
        listener();
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  clear(): void {
    this._listeners.clear();
  }
}
