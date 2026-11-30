"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { LuExternalLink } from "react-icons/lu";
import type { UsefulLinkDTO } from "@/lib/types";
import { LINK_CATEGORIES, LINK_CATEGORY_DEFAULT, type LinkCategory } from "@/lib/links";
import { getJson, postJson, sendJson } from "@/lib/apiClient";
import { useAction } from "@/hooks/useAction";
import { useArmedConfirm } from "@/hooks/useArmedConfirm";
import { ghostButtonClass, inputClass, ringDanger, ringEmerald, ringNeutral } from "@/lib/ui";

interface FormState {
  title: string;
  url: string;
  category: string;
  description: string;
}

const EMPTY_FORM: FormState = { title: "", url: "", category: LINK_CATEGORY_DEFAULT, description: "" };

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function LinkFormFields({
  form,
  onChange,
}: {
  form: FormState;
  onChange: (patch: Partial<FormState>) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <input
        type="text"
        value={form.title}
        onChange={(e) => onChange({ title: e.target.value })}
        placeholder="Title (e.g. Redump)"
        aria-label="Title"
        className={inputClass}
        required
      />
      <input
        type="url"
        value={form.url}
        onChange={(e) => onChange({ url: e.target.value })}
        placeholder="https://…"
        aria-label="URL"
        className={inputClass}
        required
      />
      <select
        value={form.category}
        onChange={(e) => onChange({ category: e.target.value as LinkCategory })}
        aria-label="Category"
        className={inputClass}
      >
        {LINK_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <input
        type="text"
        value={form.description}
        onChange={(e) => onChange({ description: e.target.value })}
        placeholder="Description (optional)"
        aria-label="Description"
        className={`${inputClass} sm:col-span-2`}
      />
    </div>
  );
}

export default function LinksView() {
  const [links, setLinks] = useState<UsefulLinkDTO[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<FormState>(EMPTY_FORM);
  // One action state per mutation; the deleting row is the armed one (only it can fire), so busy + armedKey identify it in the JSX.
  const addAction = useAction();
  const editAction = useAction();
  const deleteAction = useAction();
  // Two-click delete confirm, keyed by row id (6s auto-disarm).
  const { armedKey: armedId, arm, disarm } = useArmedConfirm();

  const loadLinks = useCallback(async () => {
    try {
      const data = await getJson<{ links: UsefulLinkDTO[] }>("/api/links");
      setLinks(data.links);
      setLoadError(false);
    } catch (err) {
      console.error("Failed to load links", err);
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    /**
     * Fetch-on-mount is what effects are for; awaiting the loader inside an async IIFE keeps every setState in the async continuation,
     * react-hooks/set-state-in-effect flags a bare loader call.
    **/
    (async () => {
      await loadLinks();
    })();
  }, [loadLinks]);

  function addLink(event: FormEvent) {
    event.preventDefault();
    void addAction.run(async () => {
      await postJson("/api/links", form);
      setForm(EMPTY_FORM);
      await loadLinks();
    }, "Failed to add link", "Something went wrong - try again.");
  }

  function startEdit(link: UsefulLinkDTO) {
    disarm();
    setEditingId(link.id);
    setEditForm({
      title: link.title,
      url: link.url,
      category: link.category,
      description: link.description ?? "",
    });
  }

  function saveEdit(id: number) {
    void editAction.run(async () => {
      await sendJson(`/api/links/${id}`, { method: "PATCH", body: editForm });
      setEditingId(null);
      await loadLinks();
    }, "Failed to save link", "Something went wrong - try again.");
  }

  function removeLink(id: number) {
    void deleteAction.run(async () => {
      await sendJson(`/api/links/${id}`, { method: "DELETE" });
      disarm();
      await loadLinks();
    }, "Failed to delete link", "Delete failed - try again.");
  }

  const groups = useMemo(
    () =>
      LINK_CATEGORIES.map((category) => ({
        category,
        items: (links ?? []).filter((l) => l.category === category),
      })).filter((g) => g.items.length > 0),
    [links],
  );

  return (
    <div>
      <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Links</h1>
      <p className="mt-1 text-sm text-zinc-500">Useful sites and resources, one tap away.</p>

      <form data-tour="links-form" onSubmit={addLink} className="mt-6 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
        <h2 className="text-sm font-medium text-zinc-200">Add a link</h2>
        <div className="mt-3">
          <LinkFormFields
            form={form}
            onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
          />
        </div>
        {addAction.error && <p className="mt-2 text-xs text-red-400">{addAction.error}</p>}
        <button
          type="submit"
          disabled={addAction.busy}
          className={`mt-3 inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium transition-colors disabled:opacity-50 ${ringEmerald}`}
        >
          {addAction.busy ? "Adding…" : "Add link"}
        </button>
      </form>

      <div data-tour="links-list" className="mt-8">
        {links === null && loadError ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-zinc-800 py-16 text-sm">
            <p className="text-red-400">Could not load links - the server may be unreachable.</p>
            <button
              type="button"
              onClick={loadLinks}
              className="rounded-lg px-4 py-2 text-sm text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
            >
              Retry
            </button>
          </div>
        ) : links === null ? (
          <div className="rounded-xl border border-zinc-800 py-16 text-center text-sm text-zinc-500">
            Loading links…
          </div>
        ) : links.length === 0 ? (
          <div className="rounded-xl border border-zinc-800 py-16 text-center text-sm text-zinc-500">
            No links yet - add your first useful link above.
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.category} className="mt-6 first:mt-0">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                {group.category}
              </h2>
              <div className="mt-2 divide-y divide-zinc-800/70 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/60">
                {group.items.map((link) =>
                  editingId === link.id ? (
                    <div key={link.id} className="p-4">
                      <LinkFormFields
                        form={editForm}
                        onChange={(patch) => setEditForm((f) => ({ ...f, ...patch }))}
                      />
                      {editAction.error && <p className="mt-2 text-xs text-red-400">{editAction.error}</p>}
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={editAction.busy}
                          onClick={() => saveEdit(link.id)}
                          className={`inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium transition-colors disabled:opacity-50 ${ringEmerald}`}
                        >
                          {editAction.busy ? "Saving…" : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex h-9 items-center rounded-lg px-4 text-sm text-zinc-400 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div key={link.id} className="flex items-center gap-3 px-4 py-3">
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group min-w-0 flex-1 py-1"
                      >
                        <p className="flex items-center gap-1.5 text-sm font-medium text-zinc-200 transition-colors group-hover:text-emerald-300">
                          <span className="truncate">{link.title}</span>
                          <LuExternalLink className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden />
                        </p>
                        {link.description && (
                          <p className="mt-0.5 truncate text-xs text-zinc-500">{link.description}</p>
                        )}
                        <p className="mt-0.5 truncate text-xs text-zinc-600">{hostOf(link.url)}</p>
                      </a>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button type="button" onClick={() => startEdit(link)} className={ghostButtonClass}>
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={deleteAction.busy}
                          onClick={() => (armedId === link.id ? removeLink(link.id) : arm(link.id))}
                          className={`rounded-md px-3 py-2 text-xs font-medium transition-colors disabled:opacity-50 md:py-1.5 ${
                            armedId === link.id ? ringDanger : ringNeutral
                          }`}
                        >
                          {deleteAction.busy && armedId === link.id
                            ? "Deleting…"
                            : armedId === link.id
                              ? "Confirm"
                              : "Delete"}
                        </button>
                      </div>
                    </div>
                  ),
                )}
              </div>
            </section>
          ))
        )}
        {links !== null && loadError && (
          <p className="mt-3 text-xs text-red-400">
            Could not refresh links - the list may be out of date
            <button
              type="button"
              onClick={loadLinks}
              className="rounded-md px-2 py-1 text-xs text-zinc-300 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800"
            >
              Retry
            </button>
          </p>
        )}
        {deleteAction.error && <p className="mt-3 text-xs text-red-400">{deleteAction.error}</p>}
      </div>
    </div>
  );
}
