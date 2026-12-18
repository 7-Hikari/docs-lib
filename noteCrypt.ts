import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const KEY_LENGTH = 32; // 256-bit
const IV_LENGTH = 12; // standar rekomendasi GCM
const SALT_LENGTH = 16;

const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
} as const;

export interface EncryptedPayload {
  v: 1;
  alg: typeof ALGORITHM;
  kdf: "scrypt";
  kdfParams: typeof SCRYPT_PARAMS;
  salt: string; // base64
  iv: string; // base64
  tag: string; // base64
  ciphertext: string; // base64
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase, salt, KEY_LENGTH, SCRYPT_PARAMS);
}

/**
 * Mengenkripsi konten HTML plaintext menjadi string JSON (EncryptedPayload).
 */
export function encryptHtml(htmlContent: string, passphrase: string): string {
  if (!passphrase) {
    throw new Error("Passphrase tidak boleh kosong.");
  }

  const salt = crypto.randomBytes(SALT_LENGTH);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = deriveKey(passphrase, salt);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(htmlContent, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const payload: EncryptedPayload = {
    v: 1,
    alg: ALGORITHM,
    kdf: "scrypt",
    kdfParams: SCRYPT_PARAMS,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };

  return JSON.stringify(payload);
}

/**
 * Mendekripsi string JSON (EncryptedPayload) kembali menjadi konten HTML plaintext.
 * Akan melempar error jika passphrase salah atau data telah berubah/rusak.
 */
export function decryptHtml(encryptedJson: string, passphrase: string): string {
  if (!passphrase) {
    throw new Error("Passphrase tidak boleh kosong.");
  }

  const payload = JSON.parse(encryptedJson) as EncryptedPayload;

  if (payload.v !== 1 || payload.alg !== ALGORITHM || payload.kdf !== "scrypt") {
    throw new Error("Format payload enkripsi tidak didukung.");
  }

  const salt = Buffer.from(payload.salt, "base64");
  const iv = Buffer.from(payload.iv, "base64");
  const tag = Buffer.from(payload.tag, "base64");
  const ciphertext = Buffer.from(payload.ciphertext, "base64");

  const key = crypto.scryptSync(passphrase, salt, KEY_LENGTH, payload.kdfParams);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}
