/**
 * Local translation engine: quantized OPUS-MT (Marian) models served by @huggingface/transformers,
 * running fully in-process - no external translation API is ever called, so nothing rate-limits.
 *
 * Every model translates one source language -> English, occupies ~100-130 MB on disk (q8 encoder + merged decoder + tokenizer) and is cached under data/models/,
 * which persists like the SQLite database. Models are user-managed: the Settings page downloads them explicitly through downloadModel(),
 * and translateTitle() only ever reads files already on disk - a fetch run performs zero network requests for translation.
 * Titles whose language has no model (or whose model is not downloaded) are skipped uncached and translate once the model appears.
 *
 * RAM lifecycle (createTranslationEngine): exactly one model is resident at any moment. All loads and inference flow through one serial queue;
 * switching languages releases the previous model BEFORE loading the next (peak = one model, not two);
 * when the queue has been idle for idleReleaseMs the resident model is released too - load A, translate A, release A, load B. dispose() is mandatory for the native ONNX sessions
 * (they have no finalizer - GC alone never frees them), so every release path goes through disposeSafely.
 * A model whose load or inference fails is benched for the process lifetime so a broken download cannot spam errors through an entire fetch run -
 * restarting or re-downloading clears the bench.
**/

import { access, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { cwd } from "node:process";

export interface TranslationModelInfo {
  // ISO-639-1 code shared by LANGUAGE_REGIONS hints and scriptLanguageOf.
  lang: string;
  // Human label shown on the Settings page.
  label: string;
  // HuggingFace repo of the ONNX conversion (Xenova's are the canonical transformers.js ones).
  modelId: string;
  // Approximate q8 download footprint: encoder + merged decoder + tokenizer files.
  sizeBytes: number;
  // The four languages that cover most localized dat titles.
  recommended?: boolean;
}

const MB = 1_048_576;

/**
 * Every language with a usable -> English model, in Settings-page order: the recommended four first, the rest alphabetical.
 * Portuguese has no dedicated conversion - opus-mt-ROMANCE-en is the multilingual Romance model (its quality on Portuguese is serviceable for search keys);
 * French/Spanish/Italian keep their dedicated, sharper models.
**/
export const TRANSLATION_MODELS: readonly TranslationModelInfo[] = [
  { lang: "fr", label: "French", modelId: "Xenova/opus-mt-fr-en", sizeBytes: 108 * MB, recommended: true },
  { lang: "de", label: "German", modelId: "Xenova/opus-mt-de-en", sizeBytes: 106 * MB, recommended: true },
  { lang: "ru", label: "Russian", modelId: "Xenova/opus-mt-ru-en", sizeBytes: 112 * MB, recommended: true },
  { lang: "es", label: "Spanish", modelId: "Xenova/opus-mt-es-en", sizeBytes: 114 * MB, recommended: true },
  { lang: "ar", label: "Arabic", modelId: "Xenova/opus-mt-ar-en", sizeBytes: 112 * MB },
  { lang: "zh", label: "Chinese", modelId: "Xenova/opus-mt-zh-en", sizeBytes: 114 * MB },
  { lang: "cs", label: "Czech", modelId: "Xenova/opus-mt-cs-en", sizeBytes: 111 * MB },
  { lang: "da", label: "Danish", modelId: "Xenova/opus-mt-da-en", sizeBytes: 107 * MB },
  { lang: "fi", label: "Finnish", modelId: "Xenova/opus-mt-fi-en", sizeBytes: 108 * MB },
  { lang: "hu", label: "Hungarian", modelId: "Xenova/opus-mt-hu-en", sizeBytes: 111 * MB },
  { lang: "it", label: "Italian", modelId: "Xenova/opus-mt-it-en", sizeBytes: 131 * MB },
  { lang: "ja", label: "Japanese", modelId: "Xenova/opus-mt-ja-en", sizeBytes: 109 * MB },
  { lang: "ko", label: "Korean", modelId: "Xenova/opus-mt-ko-en", sizeBytes: 114 * MB },
  { lang: "nl", label: "Dutch", modelId: "Xenova/opus-mt-nl-en", sizeBytes: 116 * MB },
  { lang: "pl", label: "Polish", modelId: "Xenova/opus-mt-pl-en", sizeBytes: 112 * MB },
  { lang: "pt", label: "Portuguese", modelId: "Xenova/opus-mt-ROMANCE-en", sizeBytes: 114 * MB },
  { lang: "sv", label: "Swedish", modelId: "Xenova/opus-mt-sv-en", sizeBytes: 105 * MB },
  { lang: "th", label: "Thai", modelId: "Xenova/opus-mt-th-en", sizeBytes: 112 * MB },
  { lang: "tr", label: "Turkish", modelId: "Xenova/opus-mt-tr-en", sizeBytes: 111 * MB },
  { lang: "uk", label: "Ukrainian", modelId: "Xenova/opus-mt-uk-en", sizeBytes: 111 * MB },
];

export function modelForLang(lang: string): TranslationModelInfo | undefined {
  return TRANSLATION_MODELS.find((m) => m.lang === lang);
}

/**
 * Scripts no Latin-alphabet title ever mixes in, each mapped to its language - the deterministic replacement for remote auto-detection.
 * Kana is checked before CJK ideographs because Japanese titles usually carry both while Chinese-only titles match the ideograph ranges alone;
 * a pure-kanji Japanese title therefore reads as Chinese, the one ambiguity this mapping has. Cyrillic splits on the letters only Ukrainian uses (ї є ґ - і is shared with Belarusian).
**/
export function scriptLanguageOf(name: string): string | null {
  if (/[\u0400-\u04FF]/.test(name)) return /[їєґ]/i.test(name) ? "uk" : "ru";
  if (/[\u3040-\u30FF]/.test(name)) return "ja";
  if (/[\u3400-\u4DBF\u4E00-\u9FFF]/.test(name)) return "zh";
  if (/[\uAC00-\uD7AF]/.test(name)) return "ko";
  if (/[\u0370-\u03FF]/.test(name)) return "el";
  if (/[\u0590-\u05FF]/.test(name)) return "he";
  if (/[\u0600-\u06FF]/.test(name)) return "ar";
  if (/[\u0E00-\u0E7F]/.test(name)) return "th";
  return null;
}

/**
 * Resolved directly instead of importing platformImport's dataDir - that module sits above us in the import graph and the duplication avoids a cycle
 * (same reasoning as secretBox.ts). cwd is the project root in dev and /app in the container, so this lands on the persisted volume.
**/
export function translationModelsDir(): string {
  return join(cwd(), "data", "models");
}

/**
 * Every fs access into the model cache spells out join(cwd(), "data", "models", entry.modelId) inline (modelId keeps its "org/name" slashes - join preserves them)
 * instead of going through translationModelsDir(): Turbopack's build tracer does not evaluate across call boundaries,
 * so a path without literal "data"/"models" segments reads as opaque and the tracer pulls the whole
 * project into the standalone output (same reasoning as datfileStore.saveDatfileForSlug). Keep in sync with translationModelsDir().
**/

// Files a completed download always has; a partial one is treated as not downloaded.
const REQUIRED_MODEL_FILES = [
  "onnx/encoder_model_quantized.onnx",
  "onnx/decoder_model_merged_quantized.onnx",
  "tokenizer.json",
] as const;

export async function isModelDownloaded(lang: string): Promise<boolean> {
  const entry = modelForLang(lang);
  if (!entry) return false;
  for (const file of REQUIRED_MODEL_FILES) {
    try {
      await access(join(cwd(), "data", "models", entry.modelId, file));
    } catch {
      return false;
    }
  }
  return true;
}

// Total bytes the model occupies on disk, or null when it is not (fully) downloaded.
export async function modelDirSize(lang: string): Promise<number | null> {
  const entry = modelForLang(lang);
  if (!entry) return null;

  async function walk(dir: string): Promise<number> {
    let total = 0;
    for (const item of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, item.name);
      if (item.isDirectory()) total += await walk(p);
      else total += (await stat(p).catch(() => ({ size: 0 }))).size;
    }
    return total;
  }

  const size = await walk(join(cwd(), "data", "models", entry.modelId));
  return size > 0 ? size : null;
}

/**
 * Minimal structural type for a translation pipeline - avoids coupling to library generics. dispose() frees the ONNX sessions' native memory;
 * it is optional because the library may not attach it to every pipeline handle.
**/
export type TranslationPipeline = {
  (text: string, options: Record<string, unknown>): Promise<{ translation_text: string }[]>;
  dispose?: () => Promise<void>;
};

/** A resident model: the pipeline plus the model id the slot is keyed on. */
interface ModelSlot {
  modelId: string;
  pipeline: TranslationPipeline;
}

let transformersPromise: Promise<typeof import("@huggingface/transformers")> | null = null;

function getTransformers() {
  transformersPromise ??= import("@huggingface/transformers").then((mod) => {
    mod.env.cacheDir = translationModelsDir();
    // Inference is local-only: translateTitle() must never touch the network. downloadModel() loads with allowRemote, and the queue serializes the two paths so the flag never races.
    mod.env.allowRemoteModels = false;
    mod.env.allowLocalModels = true;
    // Marian tokenizers warn "not yet supported by fast tokenizers" on every single load - permanent library state, not actionable; errors are the useful level for a headless service.
    mod.env.logLevel = mod.LogLevel.ERROR;
    return mod;
  });
  return transformersPromise;
}

// The real pipeline loader. allowRemote is true only for the Settings-page download path - it flips the library's remote flag around the load so inference loads stay offline.
async function defaultLoadPipeline(
  modelId: string,
  opts: { allowRemote: boolean },
): Promise<TranslationPipeline> {
  const { pipeline, env } = await getTransformers();
  if (opts.allowRemote) env.allowRemoteModels = true;
  try {
    return (await pipeline("translation", modelId, {
      dtype: "q8",
    })) as unknown as TranslationPipeline;
  } finally {
    if (opts.allowRemote) env.allowRemoteModels = false;
  }
}

const warnedOnce = new Set<string>();

function warnOnce(message: string): void {
  if (warnedOnce.has(message)) return;
  warnedOnce.add(message);
  console.warn(message);
}

/**
 * Releases a model's native ONNX sessions. dispose() is the only way that memory ever comes back (the sessions carry no finalizer),
 * so every release path funnels through here - and a throwing dispose (broken pipeline) must still leave the slot cleared, hence the catch.
**/
async function disposeSafely(model: ModelSlot | null): Promise<void> {
  if (!model) return;
  try {
    await model.pipeline.dispose?.();
  } catch (err) {
    console.error(
      `Disposing translation model ${model.modelId} failed - it is dropped anyway (re-download or restart heals it):`,
      err instanceof Error ? err.message : err,
    );
  }
}

// How long the resident model idle-waits after the last queued job before it is released.
const DEFAULT_IDLE_RELEASE_MS = 10_000;

export interface TranslationEngineDeps {
  // Pipeline loader - injectable so lifecycle tests need no transformers or network.
  loadPipeline?: (modelId: string, opts: { allowRemote: boolean }) => Promise<TranslationPipeline>;
  // Disk-state check - injectable for the same reason as loadPipeline.
  isDownloaded?: (lang: string) => Promise<boolean>;
  // Idle window before the resident model is released (tests shrink it).
  idleReleaseMs?: number;
}

export interface TranslationEngine {
  // One title -> English via the language's local model; null = leave uncached (see header).
  translateTitle: (lang: string, text: string) => Promise<string | null>;
  // Download one model into data/models/; throws with actionable text on failure.
  downloadModel: (lang: string) => Promise<{ sizeOnDisk: number }>;
}

/**
 * Builds a translation engine with its private lifecycle state: one serial queue, one modelslot, a per-language bench, and the idle-release timer.
 * The module exports a defaultsingleton; tests construct isolated instances with fake loaders and tiny idle windows.
**/
export function createTranslationEngine(
  deps: TranslationEngineDeps = {},
): TranslationEngine {
  const loadPipeline = deps.loadPipeline ?? defaultLoadPipeline;
  const isDownloaded = deps.isDownloaded ?? isModelDownloaded;
  const idleReleaseMs = deps.idleReleaseMs ?? DEFAULT_IDLE_RELEASE_MS;

  // Everything that loads a model or runs inference flows through this queue: one at a time keeps peak memory at a single model and makes the slot and env flags race-free
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let slot: ModelSlot | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  const deadModels = new Set<string>();

  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    // New work always cancels a pending idle release; settle() reschedules it when the queue drains again.
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    pending++;
    const run = queue.then(job, job);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    const settle = () => {
      pending--;
      if (pending === 0) scheduleIdleRelease();
    };
    void run.then(settle, settle);
    return run;
  }

  /**
   * The resident model is released once no job has run for idleReleaseMs: after a fetch run's translation burst ends,
   * RAM drops back instead of holding the last model until the next process restart.
   * The timer only enqueues the disposal - the queue itself guarantees the release cannot interleave with an in-flight translation.
  **/
  function scheduleIdleRelease(): void {
    if (slot === null || idleReleaseMs <= 0) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void enqueue(async () => {
        // Work queued behind this job means activity resumed meanwhile - keep the model and let that job's settle() reschedule. Nothing resident (or nothing to free) - done.
        if (pending > 1 || slot === null) return;
        const current = slot;
        slot = null;
        console.log(
          `Releasing the idle translation model (${current.modelId}) to free its RAM - the next translation reloads it from the local cache.`,
        );
        await disposeSafely(current);
      });
    }, idleReleaseMs);
    // Never hold the process open just to free an idle model.
    idleTimer.unref();
  }

  async function getPipeline(modelId: string): Promise<TranslationPipeline> {
    if (slot?.modelId === modelId) return slot.pipeline;
    /**
     * Release the previous model BEFORE loading the next so a language switch peaks at one resident model instead of two.
     * A failed load loses the warm previous model - acceptable, because the failing language is benched immediately after anyway.
    **/
    const previous = slot;
    slot = null;
    await disposeSafely(previous);
    const created = await loadPipeline(modelId, { allowRemote: false });
    slot = { modelId, pipeline: created };
    return created;
  }

  async function translateTitle(lang: string, text: string): Promise<string | null> {
    const entry = modelForLang(lang);
    if (!entry) {
      warnOnce(`No -> English translation model exists for "${lang}" - its titles stay untranslated.`);
      return null;
    }
    if (deadModels.has(entry.modelId)) return null;
    if (!(await isDownloaded(lang))) {
      warnOnce(
        `The ${entry.label} translation model is not downloaded - its titles are skipped for now (download it on the Settings page).`,
      );
      return null;
    }
    return enqueue(async () => {
      try {
        const pipe = await getPipeline(entry.modelId);
        const out = await pipe(text, {
          // Titles are short; the cap stops the runaway token repetition small models occasionally fall into, and a mild penalty discourages it without harming normal output.
          max_new_tokens: 96,
          repetition_penalty: 1.2,
        });
        return out[0]?.translation_text?.trim() || null;
      } catch (err) {
        deadModels.add(entry.modelId);
        /**
         * An inference failure leaves the broken model in the slot - dispose it. A loadfailure already released the slot in getPipeline (dispose-first swap),
         * so there isnothing further to drop; the guard keeps the two cases apart.
        **/
        if (slot?.modelId === entry.modelId) {
          const failed = slot;
          slot = null;
          await disposeSafely(failed);
        }
        console.error(
          `The ${entry.label} translation model (${entry.modelId}) failed and is benched until restart or re-download:`,
          err instanceof Error ? err.message : err,
        );
        return null;
      }
    });
  }

  async function downloadModel(lang: string): Promise<{ sizeOnDisk: number }> {
    const entry = modelForLang(lang);
    if (!entry) throw new Error(`Unknown translation language: ${lang}`);
    if (await isDownloaded(lang)) {
      return { sizeOnDisk: (await modelDirSize(lang)) ?? 0 };
    }
    return enqueue(async () => {
      console.log(
        `Downloading the ${entry.label} translation model (${entry.modelId}, ~${Math.round(entry.sizeBytes / MB)} MB, one-time)...`,
      );
      const created = await loadPipeline(entry.modelId, { allowRemote: true });
      // The pipeline only existed to force the download - release it right away; the translate path reloads from the local cache on demand.
      await disposeSafely({ modelId: entry.modelId, pipeline: created });
      deadModels.delete(entry.modelId);
      return { sizeOnDisk: (await modelDirSize(lang)) ?? 0 };
    });
  }

  return { translateTitle, downloadModel };
}

const defaultEngine = createTranslationEngine();

export const translateTitle = defaultEngine.translateTitle;
export const downloadModel = defaultEngine.downloadModel;
