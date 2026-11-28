import crypto from "node:crypto";

export const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

// Fixed dummy hash used to keep unknown-email login latency constant.
const DUMMY_PASSWORD_HASH = `scrypt$${SCRYPT_N}$${"0".repeat(SALT_BYTES * 2)}$${"0".repeat(SCRYPT_KEYLEN * 2)}`;

function deriveScrypt(
  password: string,
  saltHex: string,
  costN: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      saltHex,
      SCRYPT_KEYLEN,
      { N: costN, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const saltHex = crypto.randomBytes(SALT_BYTES).toString("hex");
  const derived = await deriveScrypt(password, saltHex, SCRYPT_N);
  return `scrypt$${SCRYPT_N}$${saltHex}$${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") {
    return false;
  }
  const costN = Number(parts[1]);
  const saltHex = parts[2];
  const expectedHex = parts[3];
  if (
    !Number.isInteger(costN) ||
    costN < 1024 ||
    (costN & (costN - 1)) !== 0 ||
    !saltHex ||
    !expectedHex ||
    expectedHex.length !== SCRYPT_KEYLEN * 2 ||
    !/^[0-9a-f]+$/i.test(expectedHex)
  ) {
    return false;
  }

  const derived = await deriveScrypt(password, saltHex, costN);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_PASSWORD_HASH);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}
