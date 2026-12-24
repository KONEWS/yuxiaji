import { useCallback, useLayoutEffect, useRef } from "react";

/** A stable listener for memoized rows. Use only for events, never while rendering.
 * A pending render must not replace handlers for the currently displayed list. */
export function useEventCallback<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  const committed = useRef(handler);
  useLayoutEffect(() => {
    committed.current = handler;
  }, [handler]);
  return useCallback((...args: Args) => committed.current(...args), []);
}
