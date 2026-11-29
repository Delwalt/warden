import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const ENVELOPE_VERSION = "v1";

function encryptionKey(): Buffer {
  const encodedKey = process.env.WARDEN_ENCRYPTION_KEY;

  if (!encodedKey || !/^[0-9a-fA-F]{64}$/.test(encodedKey)) {
    throw new Error(
      "WARDEN_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hexadecimal characters",
    );
  }

  const key = Buffer.from(encodedKey, "hex");
  if (key.length !== KEY_BYTES) {
    throw new Error("WARDEN_ENCRYPTION_KEY must decode to exactly 32 bytes");
  }

  return key;
}

/**
 * A purpose-separated key for signing short tokens, derived from
 * WARDEN_ENCRYPTION_KEY. Keep `context` distinct per use so one token's key
 * cannot verify another's. The secret never touches the database, so values
 * signed with it cannot be forged from a database leak alone.
 */
export function signingKey(context: string): Buffer {
  return createHmac("sha256", encryptionKey()).update(context).digest();
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    ENVELOPE_VERSION,
    iv.toString("base64"),
    authTag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decrypt(envelope: string): string {
  const [version, encodedIv, encodedAuthTag, encodedCiphertext, extra] =
    envelope.split(":");

  if (
    version !== ENVELOPE_VERSION ||
    !encodedIv ||
    !encodedAuthTag ||
    encodedCiphertext === undefined ||
    extra !== undefined
  ) {
    throw new Error("Invalid encrypted credential format");
  }

  const iv = decodeBase64(encodedIv, "initialization vector");
  const authTag = decodeBase64(encodedAuthTag, "authentication tag");
  const ciphertext = decodeBase64(encodedCiphertext, "ciphertext");

  if (iv.length !== IV_BYTES || authTag.length !== 16) {
    throw new Error("Invalid encrypted credential format");
  }

  const decipher = createDecipheriv(ALGORITHM, encryptionKey(), iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

function decodeBase64(value: string, field: string): Buffer {
  const decoded = Buffer.from(value, "base64");
  const normalizedInput = value.replace(/=+$/, "");
  const normalizedOutput = decoded.toString("base64").replace(/=+$/, "");

  if (normalizedInput !== normalizedOutput) {
    throw new Error(`Invalid encrypted credential ${field}`);
  }

  return decoded;
}
