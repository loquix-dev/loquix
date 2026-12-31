import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type MutableRefObject,
} from 'react';

/** `useLayoutEffect` in the browser, `useEffect` on the server (no warning there). */
export const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** A ref that holds the value from the latest committed render. */
export function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  useIsomorphicLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

type AnyFunction = (...args: never[]) => unknown;

/**
 * Callbacks that forward to the ones in `ref.current` at call time. Controllers
 * read their callbacks once, at construction; passing these instead lets every
 * render's callbacks take effect without recreating the controller.
 */
export function latestCallbacks<O extends object, K extends keyof O>(
  ref: MutableRefObject<O | undefined>,
  keys: readonly K[],
): Required<Pick<O, K>> {
  const callbacks = {} as Required<Pick<O, K>>;
  for (const key of keys) {
    (callbacks as Record<K, AnyFunction>)[key] = ((...args: never[]) =>
      (ref.current?.[key] as AnyFunction | undefined)?.(...args)) as AnyFunction;
  }
  return callbacks;
}

/** Shallow equality on own keys, with `Object.is` per value. */
export function shallowEqual<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => Object.is(a[key], b[key]));
}

interface Subscribable {
  subscribe(listener: () => void): () => void;
}

/**
 * Read a controller's state as a React snapshot. `read` collects the values;
 * the previous object is returned while `isEqual` holds, so a render sees a
 * new object only after something changed. `read` must be stable (module
 * level).
 */
export function useControllerSnapshot<C extends Subscribable, S extends object>(
  controller: C,
  read: (controller: C) => S,
  isEqual: (a: S, b: S) => boolean = shallowEqual,
): S {
  const cache = useRef<{ controller: C; value: S } | null>(null);
  const getSnapshot = useCallback((): S => {
    const next = read(controller);
    const previous = cache.current;
    if (previous && previous.controller === controller && isEqual(previous.value, next)) {
      return previous.value;
    }
    cache.current = { controller, value: next };
    return next;
  }, [controller, read, isEqual]);
  return useSyncExternalStore(controller.subscribe, getSnapshot, getSnapshot);
}

/** Dispose the controller when the component unmounts or replaces it. */
export function useDisposeOnUnmount(controller: { dispose(): void }): void {
  useEffect(() => () => controller.dispose(), [controller]);
}
