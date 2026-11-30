"use client";

import { useCallback, useState } from "react";
import { errorMessage } from "@/lib/apiClient";

/**
 * One async action's busy/error state: run() sets busy, clears any prior error, awaits the caller's work, and on failure logs it (with the label as context)
 * and surfaces display text built from the thrown error (see apiClient.errorMessage).
 * Instances are independent, so a view with several actions (add/edit/delete) uses one hook call per action.
**/
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (action: () => Promise<void>, label: string, fallback: string) => {
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (err) {
        console.error(label, err);
        setError(errorMessage(err, fallback));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  return { busy, error, run };
}
