/**
 * Browser-side credential vault.
 *
 * - AES-GCM encryption with a non-extractable CryptoKey generated per browser.
 * - The key and ciphertext live in IndexedDB; nothing is sent to the server
 *   for storage and nothing is written to project files.
 * - This protects against casual inspection of site data. It does not protect
 *   against XSS running on the same origin, which can ask Web Crypto to
 *   decrypt on its behalf; keep third-party scripts out of the page.
 */

export type LLMCredentials = {
  base_url: string;
  api_key: string;
  model: string;
};

const DB_NAME = "applypilot-vault";
const STORE = "kv";
const KEY_ID = "vault-key";
const DATA_ID = "llm-credentials";
const RESUME_ID = "resume-text";
const LEGACY_KEY = "applypilot.llm";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getValue<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  return requestResult(tx.objectStore(STORE).get(key) as IDBRequest<T | undefined>);
}

async function setValue(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  await requestResult(tx.objectStore(STORE).put(value, key));
}

async function deleteValue(key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  await requestResult(tx.objectStore(STORE).delete(key));
}

async function getOrCreateKey(): Promise<CryptoKey> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前浏览器不支持 Web Crypto，无法加密保存");
  }
  const existing = await getValue<CryptoKey>(KEY_ID);
  if (existing) return existing;
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false, // non-extractable: JS cannot export the raw key bytes
    ["encrypt", "decrypt"],
  );
  await setValue(KEY_ID, key);
  return key;
}

async function saveEncrypted(key: string, value: unknown): Promise<void> {
  const cryptoKey = await getOrCreateKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    plaintext,
  );
  await setValue(key, {
    version: 1,
    iv: Array.from(iv),
    ciphertext: Array.from(new Uint8Array(ciphertext)),
  });
}

async function loadEncrypted<T>(key: string): Promise<T | null> {
  try {
    if (!globalThis.crypto?.subtle) return null;
    const blob = await getValue<{
      version: number;
      iv: number[];
      ciphertext: number[];
    }>(key);
    if (!blob) return null;
    const cryptoKey = await getValue<CryptoKey>(KEY_ID);
    if (!cryptoKey) return null;
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(blob.iv) },
      cryptoKey,
      new Uint8Array(blob.ciphertext),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
  } catch {
    return null;
  }
}

export async function saveCredentials(credentials: LLMCredentials): Promise<void> {
  await saveEncrypted(DATA_ID, credentials);
}

export async function loadCredentials(): Promise<LLMCredentials | null> {
  const parsed = await loadEncrypted<LLMCredentials>(DATA_ID);
  return parsed?.api_key ? parsed : null;
}

export async function clearCredentials(): Promise<void> {
  // Keep the vault key: the resume may still be encrypted with it.
  await deleteValue(DATA_ID);
}

export async function saveResume(text: string): Promise<void> {
  await saveEncrypted(RESUME_ID, { text });
}

export async function loadResume(): Promise<string | null> {
  const parsed = await loadEncrypted<{ text: string }>(RESUME_ID);
  return parsed?.text?.trim() ? parsed.text : null;
}

export async function clearResume(): Promise<void> {
  await deleteValue(RESUME_ID);
}

/** Move the old plaintext localStorage entry into the encrypted vault. */
export async function migrateLegacyCredentials(): Promise<LLMCredentials | null> {
  try {
    const raw = window.localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LLMCredentials>;
    if (!parsed.api_key) {
      window.localStorage.removeItem(LEGACY_KEY);
      return null;
    }
    const credentials: LLMCredentials = {
      base_url: parsed.base_url ?? "",
      api_key: parsed.api_key,
      model: parsed.model ?? "",
    };
    // Only drop the plaintext copy after the encrypted copy is durable.
    await saveCredentials(credentials);
    window.localStorage.removeItem(LEGACY_KEY);
    return credentials;
  } catch {
    return null;
  }
}
