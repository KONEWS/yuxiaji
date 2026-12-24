// Shared by the Worker and the deploy-time guard. Never log a secret, key, or envelope.
const prefix = "totp:v1:";
const encoder = new TextEncoder();
const unavailable = () => new Error("TOTP key or encrypted record unavailable");

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(input: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) throw unavailable();
  const raw = atob(input.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(input.length / 4) * 4, "="));
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (encode(bytes) !== input) throw unavailable();
  return bytes;
}

export type TotpKey = { id: string; key: CryptoKey };

export async function totpKeys(setting?: string): Promise<TotpKey[]> {
  const parts = setting?.split(",");
  if (!parts || parts.length > 2 || new Set(parts).size !== parts.length) throw unavailable();
  return Promise.all(parts.map(async part => {
    if (part.length !== 43) throw unavailable();
    const bytes = decode(part);
    if (bytes.byteLength !== 32) throw unavailable();
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const id = Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, "0")).join("");
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { id, key };
  }));
}

// The existing generator encodes exactly 20 bytes as 32 uppercase Base32 characters.
// No invalid or unknown envelope can fall through to the permissive OTP decoder.
export function isTotpSeed(value: string) {
  return /^[A-Z2-7]{32}$/.test(value);
}

export function totpPrefix(key: TotpKey) {
  return prefix + key.id + ":";
}

function parameters(accountId: number, key: TotpKey, iv: Uint8Array<ArrayBuffer>) {
  if (!Number.isSafeInteger(accountId) || accountId < 1 || iv.byteLength !== 12) throw unavailable();
  const additionalData = encoder.encode("yuexiaji:admin_account:" + accountId + ":" + totpPrefix(key));
  return { name: "AES-GCM", iv, additionalData, tagLength: 128 };
}

export async function sealTotp(accountId: number, seed: string, active: TotpKey) {
  if (!isTotpSeed(seed)) throw unavailable();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(parameters(accountId, active, iv), active.key, encoder.encode(seed));
  return totpPrefix(active) + encode(iv) + ":" + encode(new Uint8Array(sealed));
}

export async function openTotp(accountId: number, stored: string, keys: TotpKey[]) {
  if (isTotpSeed(stored)) return stored;
  const key = keys.find(item => stored.startsWith(totpPrefix(item)));
  if (!key) throw unavailable();
  const rest = stored.slice(totpPrefix(key).length);
  if (!/^[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{64}$/.test(rest)) throw unavailable();
  const [nonce, ciphertext] = rest.split(":");
  const clear = await crypto.subtle.decrypt(parameters(accountId, key, decode(nonce)), key.key, decode(ciphertext));
  const seed = new TextDecoder("utf-8", { fatal: true }).decode(clear);
  if (!isTotpSeed(seed)) throw unavailable();
  return seed;
}
