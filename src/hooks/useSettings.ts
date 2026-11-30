"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, getJson, postJson, sendJson } from "@/lib/apiClient";
import type {
  CredentialSource,
  SettingsResponse,
  SettingsTestResponse,
} from "@/lib/types";

type Fields = Record<string, string>;

/** Per-key string comparison for the autosave's "did anything change mid-flight" check. */
function shallowEqual(a: Fields, b: Fields): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => a[k] === b[k]);
}

function applyResponse(data: SettingsResponse): {
  fields: Fields;
  baseline: Fields;
  sources: Record<string, CredentialSource>;
} {
  const fields: Fields = {};
  const baseline: Fields = {};
  const sources: Record<string, CredentialSource> = {};
  for (const [key, field] of Object.entries(data.fields)) {
    /**
     * Saved values only ever arrive masked ("••••"), so an untouched input equals its baseline and is omitted from PUT/test - the server keeps the real value.
     * Clearing the input sends "" which deletes the override.
    **/
    fields[key] = field.masked;
    baseline[key] = field.masked;
    sources[key] = field.source;
  }
  return { fields, baseline, sources };
}

// State and data flow for the Settings page: load/save/test credentials and the masked-value reveal toggle. The view (SettingsView.tsx) is purely presentational on top of this.
export function useSettings() {
  const [fields, setFields] = useState<Fields | null>(null);
  const [baseline, setBaseline] = useState<Fields>({});
  const [sources, setSources] = useState<Record<string, CredentialSource>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [test, setTest] = useState<SettingsTestResponse | null>(null);
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [revealed, setRevealed] = useState<Fields | null>(null);

  // A slow /api/settings response must not setState after the view unmounts mid-flight.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await getJson<SettingsResponse>("/api/settings");
        if (cancelled) return;
        const applied = applyResponse(data);
        setFields(applied.fields);
        setBaseline(applied.baseline);
        setSources(applied.sources);
      } catch (err) {
        console.error("Failed to load settings", err);
        if (!cancelled)
          setStatus({ ok: false, message: errorMessage(err, "Failed to load settings") });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Only send fields that differ from the effective values last seen from the server, so untouched fields don't get rewritten on every save.
   *  Memoized: the dirty check renders per keystroke and save/test read the  same snapshot.
  **/
  const changed = useMemo(() => {
    if (!fields) return {};
    const changed: Partial<Record<string, string>> = {};
    for (const key of Object.keys(fields)) {
      const value = fields[key] ?? "";
      if (value === (baseline[key] ?? "")) continue;
      /**
       * A field showing its revealed real value differs from the masked baseline only because the reveal toggle swapped it in - not a user edit,
       * and the server already holds that value. Editing it (or hiding it again) breaks the equality and marks it changed.
      **/
      if (visible[key] && value === (revealed?.[key] ?? "")) continue;
      changed[key] = value.trim();
    }
    return changed;
  }, [fields, baseline, visible, revealed]);

  // Stable identity for the memoized CredentialField rows - a new fn per render would defeat their memo.
  const setField = useCallback((key: string, value: string) => {
    setFields((f) => (f === null ? f : { ...f, [key]: value }));
  }, []);

  /**
   * Latest-ref mirrors read by toggleReveal. Syncing them in an effect (instead of depending on the values directly)
   * keeps the callback's identity stable - it is passed to every memoized CredentialField row, so churn there would re-render all of them on each reveal click.
  **/
  const revealRef = useRef({ revealed, visible, baseline });
  useEffect(() => {
    revealRef.current = { revealed, visible, baseline };
  });

  /**
   * Unhide swaps the mask for the real saved value (fetched once via ?reveal=1) so the field shows actual credentials, not the bullet placeholder;
   * hide puts the mask back. Fields the user has already edited keep their edit in both directions.
  **/
  const toggleReveal = useCallback(async (key: string): Promise<void> => {
    const { revealed, visible, baseline } = revealRef.current;
    let values = revealed;
    if (!visible[key] && values === null) {
      try {
        const data = await getJson<SettingsResponse>("/api/settings?reveal=1");
        values = data.values ?? {};
        setRevealed(values);
      } catch (err) {
        console.error("Failed to reveal credential", err);
        setStatus({ ok: false, message: "Could not load the saved values" });
        return;
      }
    }
    const real = values ?? {};
    const show = !visible[key];
    setVisible((v) => ({ ...v, [key]: show }));
    setFields((f) => {
      if (f === null) return f;
      const current = f[key] ?? "";
      if (show) {
        if (current === (baseline[key] ?? "")) return { ...f, [key]: real[key] ?? "" };
      } else if (current === (real[key] ?? "")) {
        return { ...f, [key]: baseline[key] ?? "" };
      }
      return f;
    });
  }, []);

  // Latest fields mirror - the save callback must compare against what was typed since it was built, not the render-time snapshot its closure captured.
  const fieldsRef = useRef<Fields>({});
  useEffect(() => {
    // fields is null only before the initial load completes - no edits (and no saves) exist yet.
    fieldsRef.current = fields ?? {};
  });

  /**
   * Auto-save: edits settle after this window without another keystroke and save themselves - the Settings page has no Save button.
   * Each new edit restarts the window, so a typing burst costs one PUT.
  **/
  const AUTOSAVE_DEBOUNCE_MS = 800;

  const save = useCallback(async () => {
    if (Object.keys(changed).length === 0) return;
    // Snapshot for the in-flight check below: whatever the user types while this PUT is out must survive the response.
    const sent = { ...fields };
    setSaving(true);
    setStatus(null);
    try {
      const data = await sendJson<SettingsResponse>("/api/settings", {
        method: "PUT",
        body: { fields: changed },
      });
      const applied = applyResponse(data);
      setSources(applied.sources);
      setBaseline(applied.baseline);
      /**
       * The response is masked, so field values are only refreshed when nothing was typed since the save began - newer edits stay on screen,
       * remain dirty against the fresh baseline, and save on the next settle. Refreshing also rehides (a "visible" field would otherwise display the bullet placeholder as text);
       * keeping the edits leaves the reveal state alone.
      **/
      if (shallowEqual(fieldsRef.current, sent)) {
        setFields(applied.fields);
        setVisible({});
        setRevealed(null);
      }
      setStatus({ ok: true, message: "Saved - values are already active." });
    } catch (err) {
      console.error("Failed to save settings", err);
      setStatus({ ok: false, message: errorMessage(err, "Failed to save settings") });
    } finally {
      setSaving(false);
    }
  }, [changed, fields]);

  useEffect(() => {
    if (Object.keys(changed).length === 0) return;
    const timer = setTimeout(() => void save(), AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [changed, save]);

  async function runTest() {
    setTesting(true);
    setStatus(null);
    try {
      const data = await postJson<SettingsTestResponse>("/api/settings/test", {
        fields: changed,
      });
      setTest(data);
    } catch (err) {
      console.error("Failed to test credentials", err);
      setStatus({ ok: false, message: errorMessage(err, "Failed to test credentials") });
    } finally {
      setTesting(false);
    }
  }

  return {
    fields,
    sources,
    visible,
    saving,
    testing,
    status,
    test,
    dirty: Object.keys(changed).length > 0,
    setField,
    toggleReveal,
    save,
    runTest,
  };
}
