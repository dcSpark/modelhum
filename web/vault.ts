import { newWebState, WebError, type WebState } from "../client/src/web.ts";

interface RecordV1 {
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

type Save = () => Promise<void>;
export type WithState = <T>(run: (state: WebState, save: Save) => Promise<T>) => Promise<T>;

const encode = (s: string) => new TextEncoder().encode(s);
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function derive(passphrase: string, salt: RecordV1["salt"]) {
  const password = await crypto.subtle.importKey("raw", encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" }, password,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("modelhum-web", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("agents");
    open.onerror = open.onblocked = () => reject(new WebError("storage"));
    open.onsuccess = () => resolve(open.result);
  });
}

export async function vault(account: string, resource: string) {
  if (!window.isSecureContext || !navigator.locks || !window.indexedDB) throw new WebError("storage");
  const id = JSON.stringify(["modelhum web v1", account, resource]);
  const additionalData = encode(id);
  const db = await database();
  db.onversionchange = () => db.close();

  function record(write?: RecordV1) {
    return new Promise<RecordV1 | undefined>((resolve, reject) => {
      const transaction = db.transaction("agents", write ? "readwrite" : "readonly");
      const store = transaction.objectStore("agents");
      const read = write ? undefined : store.get(id);
      if (write) store.put(write, id);
      transaction.oncomplete = () => resolve(read?.result);
      transaction.onabort = () => reject(new WebError("storage"));
    });
  }

  const exists = !!await record();
  async function unlock(passphrase: string): Promise<WithState> {
    const key = await navigator.locks.request(id, async () => {
      const current = await record();
      if (!!current !== exists) throw new WebError("reload");
      const salt = current?.salt ?? random(16);
      const key = await derive(passphrase, salt);
      if (!current) await save(newWebState(account, resource), key, salt);
      return key;
    });
    return async (run) => await navigator.locks.request(id, async () => {
      const current = await record();
      if (!current) throw new WebError("storage");
      const { salt, iv, data } = current;
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, data)
        .catch(() => { throw new WebError("unlock"); });
      const state: WebState = JSON.parse(new TextDecoder().decode(plain));
      if (state.account !== account || state.resource !== resource) throw new WebError("wrong_account");
      return run(state, () => save(state, key, salt));
    });
  }

  async function save(state: WebState, key: CryptoKey, salt: RecordV1["salt"]) {
    const iv = random(12);
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, encode(JSON.stringify(state)));
    await record({ salt, iv, data });
  }

  return { exists, unlock, close: () => db.close() };
}
