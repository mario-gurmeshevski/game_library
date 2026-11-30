"use client";

import { memo, useState } from "react";
import { LuEye, LuEyeOff } from "react-icons/lu";
import type { CredentialKey } from "@/lib/settings";
import type {
  CredentialSource,
  SettingsTestResponse,
} from "@/lib/types";
import { inputClass, ringNeutralSoft } from "@/lib/ui";
import { APP_VERSION } from "@/lib/version";
import { useSettings } from "@/hooks/useSettings";
import IgdbSignupNote from "./IgdbSignupNote";
import TranslationModels from "./TranslationModels";
import { ONBOARDING_RESTART_EVENT } from "./onboarding/tourSteps";

const KEYS: { key: CredentialKey; label: string; secret?: boolean }[] = [
  { key: "IGDB_CLIENT_ID", label: "Client ID" },
  { key: "IGDB_CLIENT_SECRET", label: "Client secret", secret: true },
  /**
   * "Username", not "User": the API's ssid only accepts the site username - the website login also takes the email,
   * which is exactly how a working browser login ends up 403ing every API request (see providers.md).
  **/
  { key: "SCREENSCRAPER_USER", label: "Username" },
  { key: "SCREENSCRAPER_PASSWORD", label: "Password", secret: true },
  { key: "SCREENSCRAPER_DEVID", label: "Dev ID" },
  { key: "SCREENSCRAPER_DEV_PASSWORD", label: "Dev password", secret: true },
  { key: "RAWG_API_KEY", label: "API key", secret: true },
  { key: "AI_ENDPOINT_URL", label: "Endpoint URL" },
  { key: "AI_MODEL", label: "Model" },
  { key: "AI_API_KEY", label: "API key (stored encrypted)", secret: true },
];

/**
 * The enabled state is a Setting row like any other ("true"/"false" through setField),
 * so it rides the existing dirty/save machinery unchanged; absent row means enabled - the switch is the "fully disable" kill-switch.
**/
function EnabledToggle({
  on,
  onToggle,
  note,
  label,
}: {
  on: boolean;
  onToggle: () => void;
  // What "on" means for this feature, shown next to the switch.
  note: string;
  label: string;
}) {
  return (
    <div className="mt-3 flex items-center justify-between gap-3">
      <span className="text-xs text-zinc-400">{note}</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          on ? "bg-emerald-500/70" : "bg-zinc-700"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-zinc-100 transition-transform ${
            on ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </button>
    </div>
  );
}

/**
 * Per section, `fields` is KEYS filtered by `keys` - precomputed at module scope instead of re-filtered per section on every render.
 * `toggle` marks the section that carries the AI kill-switch above its fields.
**/
const SECTIONS = (
  [
    {
      title: "IGDB",
      tourId: "igdb",
      keys: ["IGDB_CLIENT_ID", "IGDB_CLIENT_SECRET"],
      description: (
        <>
          Primary genre source
          <IgdbSignupNote trailing=", then paste the client id and secret here." />
        </>
      ),
    },
    {
      title: "ScreenScraper",
      tourId: "screenscraper",
      keys: [
        "SCREENSCRAPER_USER",
        "SCREENSCRAPER_PASSWORD",
        "SCREENSCRAPER_DEVID",
        "SCREENSCRAPER_DEV_PASSWORD",
      ],
      description: (
        <>
          Fallback for titles IGDB misses (Japanese and pre-2000 releases). Register a free account
          at
          <a
            href="https://www.screenscraper.fr/membreinscription.php"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-400 hover:underline"
          >
            screenscraper.fr
          </a>
          and request developer credentials from the site - the API rejects requests without the
          dev pair even when the user credentials are valid.
        </>
      ),
    },
    {
      title: "RAWG",
      tourId: "rawg",
      keys: ["RAWG_API_KEY"],
      description: (
        <>
          Third source for titles IGDB and ScreenScraper both miss. Create a free account at
          <a
            href="https://rawg.io/apidocs"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-400 hover:underline"
          >
            rawg.io/apidocs
          </a>
          and copy the API key here. The free plan allows ~20,000 requests per month; the fetch
          paces itself under its ~1,000/hour throttle and only queries RAWG for titles IGDB and
          ScreenScraper both miss, so a full pass stays far inside the allowance.
        </>
      ),
    },
    {
      title: "AI Assistant",
      tourId: "ai",
      keys: ["AI_ENDPOINT_URL", "AI_MODEL", "AI_API_KEY"],
      toggle: "AI_ENABLED",
      toggleNote: "Enabled - shows the chat circle in the bottom-right corner",
      toggleLabel: "AI assistant enabled",
      description: (
        <>
          Chat assistant that recommends games from your library. Any OpenAI-compatible endpoint
          works: a local server (Ollama at
          <code className="text-emerald-400/90">http://localhost:11434/v1</code>, or
          <code className="text-emerald-400/90">http://host.docker.internal:11434/v1</code> from
          inside the container (on Linux only after adding it under
          <code className="text-emerald-400/90">extra_hosts</code> - see the Configuration docs),
          LM Studio) or a hosted API (
          <code className="text-emerald-400/90">https://api.openai.com/v1</code>, OpenRouter,
          Groq). The API key is optional for local servers and is stored encrypted in the database.
        </>
      ),
    },
  ] satisfies {
    title: string;
    tourId: string;
    keys: readonly CredentialKey[];
    description: React.ReactNode;
    toggle?: CredentialKey;
    toggleNote?: string;
    toggleLabel?: string;
  }[]
).map((section) => ({
  ...section,
  fields: KEYS.filter(({ key }) => section.keys.some((k) => k === key)),
}));

/**
 * The Settings page's tabs: the provider/AI accounts, the translation models, and display preferences.
 * Every section card keeps its own data-tour id; the tab buttons carry settings-tab-* ids the onboarding tour activates (aria-guarded) before spotlighting a card.
**/
type Tab = "accounts" | "translation" | "preferences";

const TABS: { id: Tab; label: string }[] = [
  { id: "accounts", label: "Accounts" },
  { id: "translation", label: "Translation" },
  { id: "preferences", label: "Preferences" },
];

const SOURCE_LABELS: Record<CredentialSource, { text: string; className: string }> = {
  settings: { text: "saved", className: "text-emerald-400/80" },
  none: { text: "not set", className: "text-zinc-600" },
};

// One labeled credential input with its saved/not-set badge and password toggle. Memoized so a keystroke in one field doesn't re-render the other six.
const CredentialField = memo(function CredentialField({
  field: { key, label, secret },
  value,
  source,
  visible,
  onChange,
  onToggleReveal,
}: {
  field: { key: CredentialKey; label: string; secret?: boolean };
  value: string;
  source: CredentialSource;
  visible: boolean;
  onChange: (key: string, value: string) => void;
  onToggleReveal: (key: string) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-zinc-300">{label}</span>
        <span className={`text-[11px] ${SOURCE_LABELS[source].className}`}>
          {SOURCE_LABELS[source].text}
        </span>
      </span>
      <span className="relative mt-1 block">
        <input
          type={secret && !visible ? "password" : "text"}
          value={value}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onChange(key, e.target.value)}
          className={`${inputClass}${secret ? " pr-10" : ""}`}
        />
        {secret && (
          <button
            type="button"
            onClick={() => onToggleReveal(key)}
            aria-label={visible ? `Hide ${label}` : `Show ${label}`}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 transition-colors hover:text-zinc-200"
          >
            {visible ? <LuEyeOff size={16} aria-hidden /> : <LuEye size={16} aria-hidden />}
          </button>
        )}
      </span>
    </label>
  );
});

export default function SettingsView() {
  const {
    fields,
    sources,
    visible,
    saving,
    testing,
    status,
    test,
    setField,
    toggleReveal,
    runTest,
  } = useSettings();
  const [tab, setTab] = useState<Tab>("accounts");

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-lg font-semibold text-zinc-100">Settings</h1>
        <span className="text-xs text-zinc-600">Game Library v{APP_VERSION}</span>
      </div>
      <p className="mt-1 text-sm text-zinc-500">
        Three tabs: <span className="text-zinc-400">Accounts</span> holds the credentials for the
        genre lookup providers and the AI assistant,
        <span className="text-zinc-400">Translation</span> the local translation models, and
        <span className="text-zinc-400">Preferences</span> display toggles. Values saved here are
        stored in the database and used immediately - no restart needed. Clearing a field disables
        that provider until you fill it in again.
      </p>

      {fields === null ? (
        <p className="mt-6 text-sm text-zinc-500">Loading…</p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Settings">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                data-tour={`settings-tab-${t.id}`}
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`h-9 rounded-lg px-3 text-sm transition-colors ${
                  tab === t.id
                    ? "bg-emerald-500/20 font-medium text-emerald-300 ring-1 ring-emerald-500/40"
                    : "text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className={tab === "accounts" ? "" : "hidden"}>
            {SECTIONS.map((section) => (
              <section
                key={section.title}
                data-tour={`settings-card-${section.tourId}`}
                className="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4"
              >
                <h2 className="text-sm font-medium text-zinc-200">{section.title}</h2>
                <p className="mt-0.5 text-xs text-zinc-500">{section.description}</p>
                {section.toggle && (
                  <EnabledToggle
                    // Absent row = enabled: the switch exists to turn the feature fully off.
                    on={(fields[section.toggle] ?? "") !== "false"}
                    note={section.toggleNote}
                    label={section.toggleLabel}
                    onToggle={() => {
                      const key = section.toggle;
                      if (!key) return;
                      setField(key, (fields[key] ?? "") === "false" ? "true" : "false");
                    }}
                  />
                )}
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {section.fields.map((field) => (
                    <CredentialField
                      key={field.key}
                      field={field}
                      value={fields[field.key] ?? ""}
                      source={sources[field.key] ?? "none"}
                      visible={!!visible[field.key]}
                      onChange={setField}
                      onToggleReveal={toggleReveal}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>

          <div className={tab === "translation" ? "" : "hidden"}>
            <section
              data-tour="settings-card-translation"
              className="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4"
            >
              <h2 className="text-sm font-medium text-zinc-200">Title Translation</h2>
              <p className="mt-0.5 text-xs text-zinc-500">
                Local translation models translate localized dat titles to English once, cached
                in the database, so IGDB, ScreenScraper and RAWG can find them under their
                English name - everything runs on this machine, no external service to
                rate-limit. Download the languages your dats contain (French, German, Russian
                and Spanish cover most libraries), then flip the switch and it saves itself. The displayed game name is never changed.
              </p>
              <EnabledToggle
                on={(fields.TRANSLATE_ENABLED ?? "") === "true"}
                note="Off by default - download a model, then flip the switch - it saves itself"
                label="Title translation enabled"
                onToggle={() =>
                  setField(
                    "TRANSLATE_ENABLED",
                    (fields.TRANSLATE_ENABLED ?? "") === "true" ? "false" : "true",
                  )
                }
              />
              <TranslationModels />
            </section>
          </div>

          <div className={tab === "preferences" ? "" : "hidden"}>
            <section
              data-tour="settings-card-preferences"
              className="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4"
            >
              <h2 className="text-sm font-medium text-zinc-200">Game List</h2>
              <p className="mt-0.5 text-xs text-zinc-500">
                Display options for the games browser. These only change what is shown - never
                what is stored or fetched.
              </p>
              <EnabledToggle
                // Opt-in like every display switch: absent row = off.
                on={(fields.SHOW_ENGLISH_NAME ?? "") === "true"}
                note="Show a localized title's cached English translation in a row's expanded view"
                label="Show English names"
                onToggle={() =>
                  setField(
                    "SHOW_ENGLISH_NAME",
                    (fields.SHOW_ENGLISH_NAME ?? "") === "true" ? "false" : "true",
                  )
                }
              />
              <p className="mt-2 text-xs text-zinc-500">
                Only rows whose dat title was translated for provider matching carry an English
                name - click a game&apos;s name to expand the row and see it above the
                description. The displayed game name itself never changes.
              </p>
            </section>
          </div>

          <div data-tour="settings-actions" className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testing}
              onClick={runTest}
              className={`h-11 rounded-lg px-4 text-sm transition-colors active:bg-zinc-800 disabled:opacity-50 md:h-9 md:px-3 ${ringNeutralSoft}`}
            >
              {testing ? "Testing…" : "Test connection"}
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event(ONBOARDING_RESTART_EVENT))}
              className={`h-11 rounded-lg px-4 text-sm transition-colors active:bg-zinc-800 md:h-9 md:px-3 ${ringNeutralSoft}`}
            >
              Replay onboarding
            </button>
            {saving ? (
              <p className="text-xs text-zinc-500">Saving…</p>
            ) : status ? (
              <p className={`text-xs ${status.ok ? "text-emerald-300/80" : "text-red-400"}`}>
                {status.message}
              </p>
            ) : null}
          </div>

          {test && (
            <div className="mt-3 space-y-1 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-xs">
              <ProviderResult name="IGDB" providerKey="igdb" test={test} />
              <ProviderResult name="ScreenScraper" providerKey="screenscraper" test={test} />
              <ProviderResult name="RAWG" providerKey="rawg" test={test} />
              <ProviderResult name="AI Assistant" providerKey="ai" test={test} />
              <p className="pt-1 text-zinc-600">
                Test uses what&apos;s currently typed (saved values where untouched) and doesn&apos;t
                save anything.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ProviderResult({
  name,
  providerKey,
  test,
}: {
  name: string;
  providerKey: "igdb" | "screenscraper" | "rawg" | "ai";
  test: SettingsTestResponse;
}) {
  const result = test[providerKey];
  return (
    <p>
      <span className="inline-block w-32 font-medium text-zinc-300">{name}</span>
      {result.ok ? (
        <span className="text-emerald-300/80">✓ working</span>
      ) : result.skipped ? (
        <span className="text-zinc-500">- {result.error}</span>
      ) : (
        <span className="text-red-400">✗ {result.error}</span>
      )}
    </p>
  );
}
