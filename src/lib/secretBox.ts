/**
 * Encrypted-at-rest storage for secret setting values (the AI API key).
 *
 * The Setting table lives in the SQLite file inside the data/ directory, which gets backed up and copied around,
 * a master key held in a separate 0600 file (data/ai-secret.key) means a leaked database alone does not expose the secret.
 * This is deliberately NOT protection against an attacker with the whole data directory,
 * there is no user passphrase to derive a key from without turning every container start into a prompt. It raises the bar for the accidental-share case.
 *
 * Stored format: `enc:v1:<iv-b64>:<tag-b64>:<ciphertext-b64>`.
 * The prefix lets decryption stay transparent (plaintext values pass through unchanged) and versions the scheme in case the algorithm ever needs rotating.
 *
 * The key path is resolved here instead of importing dataDir() from platformImport - that module pulls in the whole import pipeline (bulkMatch → igdb → settings),
 * which would cycle back into this file's consumer.
**/

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const KEY_FILE = "ai-secret.key";
const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const KEY_BYTES = 32;

function keyFilePath(): string {
  /**
   * Same <cwd>/data anchoring as dataDir() in platformImport, resolved locally because that module pulls in the whole import pipeline (bulkMatch → igdb → settings),
   * which would cycle back into this file's consumer.
  **/
  return path.join(process.cwd(), "data", KEY_FILE);
}

/**
 * Read the master key, creating it on first use. Module-level promise so the file is touched exactly once per process (the norm for this app's single-process caches).
 * The `wx` flag makes a concurrent first-creation race-safe: the loser gets EEXIST and re-reads the winner's key instead of silently forking a second one.
**/
let masterKey: Promise<Buffer> | null = null;

function loadMasterKey(): Promise<Buffer> {
  masterKey ??= (async () => {
    const file = keyFilePath();
    try {
      return await readKeyFile(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const generated = randomBytes(KEY_BYTES);
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, generated.toString("base64"), {
        mode: 0o600,
        flag: "wx",
      });
      return generated;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      return readKeyFile(file);
    }
  })().catch((err) => {
    // A failed init must not poison the cache.
    masterKey = null;
    throw err;
  });
  return masterKey;
}

async function readKeyFile(file: string): Promise<Buffer> {
  const key = Buffer.from(await readFile(file, "utf8"), "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `Master key file ${file} is ${key.length} bytes, expected ${KEY_BYTES} - regenerate or restore it`,
    );
  }
  return key;
}

function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

export async function encryptSecret(plain: string): Promise<string> {
  const key = await loadMasterKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
  ]);
  return `${PREFIX}${iv.toString("base64")}:${cipher
    .getAuthTag()
    .toString("base64")}:${ciphertext.toString("base64")}`;
}

export async function decryptSecret(stored: string): Promise<string> {
  if (!isEncrypted(stored)) return stored;
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Encrypted setting value is malformed");
  }
  const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, "base64"));
  const key = await loadMasterKey();
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Most often the master key file was deleted or regenerated after the value was saved.
    throw new Error(
      "Setting value could not be decrypted - the data/ai-secret.key master key changed or is missing",
    );
  }
}
