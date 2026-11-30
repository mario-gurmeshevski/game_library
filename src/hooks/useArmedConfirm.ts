"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Two-click confirmation for destructive buttons: the first click arms (the button flips to its "confirm" look), a second click on the same key fires,
 * and the arm disarms itself after `delayMs` so a stray armed button can't sit around waiting for an accidental confirming click. 
 * Keyed by an id so sibling rows can each carry their own confirm button; disarm() cancels from code (e.g. after the action ran or a sibling row was clicked).
**/
export function useArmedConfirm(delayMs = 6000) {
  const [armedKey, setArmedKey] = useState<string | number | null>(null);
  // A pending disarm must not outlive the component - it calls setState.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const arm = useCallback(
    (key: string | number) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      setArmedKey(key);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setArmedKey(null);
      }, delayMs);
    },
    [delayMs],
  );

  const disarm = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setArmedKey(null);
  }, []);

  return { armedKey, arm, disarm };
}
