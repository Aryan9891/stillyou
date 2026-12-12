import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SigningKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
  keyFingerprint: string;
}

let cachedKeys: SigningKeyPair | null = null;

function computeFingerprint(publicKeyPem: string): string {
  return crypto.createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 16);
}

export function getSigningKeys(): SigningKeyPair {
  if (cachedKeys) return cachedKeys;

  const envPriv = process.env.STILLYOU_SIGNING_PRIVATE_KEY;
  const envPub = process.env.STILLYOU_SIGNING_PUBLIC_KEY;

  if (envPriv && envPub) {
    const privateKeyPem = envPriv.replace(/\\n/g, '\n');
    const publicKeyPem = envPub.replace(/\\n/g, '\n');
    cachedKeys = {
      privateKeyPem,
      publicKeyPem,
      keyFingerprint: computeFingerprint(publicKeyPem),
    };
    return cachedKeys;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Signing key configuration error: STILLYOU_SIGNING_PRIVATE_KEY and STILLYOU_SIGNING_PUBLIC_KEY must be set in production.',
    );
  }

  const keyFile =
    process.env.STILLYOU_KEY_FILE ??
    path.join(process.cwd(), '.data', 'signing-key.json');

  if (fs.existsSync(/*turbopackIgnore: true*/ keyFile)) {
    const raw = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ keyFile, 'utf8')) as {
      publicKeyPem: string;
      privateKeyPem: string;
    };
    cachedKeys = {
      publicKeyPem: raw.publicKeyPem,
      privateKeyPem: raw.privateKeyPem,
      keyFingerprint: computeFingerprint(raw.publicKeyPem),
    };
    return cachedKeys;
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const dir = path.dirname(keyFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(
    keyFile,
    JSON.stringify({ publicKeyPem: publicKey, privateKeyPem: privateKey }, null, 2),
    { encoding: 'utf8', mode: 0o600 },
  );

  cachedKeys = {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    keyFingerprint: computeFingerprint(publicKey),
  };
  return cachedKeys;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${parts.join(',')}}`;
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function randomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function signReceiptPayload(payload: Record<string, unknown>): {
  payloadJson: string;
  payloadHash: string;
  signature: string;
  publicKeyPem: string;
  keyFingerprint: string;
} {
  const keys = getSigningKeys();
  const payloadJson = canonicalJson(payload);
  const payloadHash = sha256Hex(payloadJson);
  const sig = crypto.sign(null, Buffer.from(payloadJson, 'utf8'), keys.privateKeyPem);
  return {
    payloadJson,
    payloadHash,
    signature: sig.toString('base64url'),
    publicKeyPem: keys.publicKeyPem,
    keyFingerprint: keys.keyFingerprint,
  };
}

export function verifyReceiptSignature(params: {
  payload: Record<string, unknown>;
  signature: string;
  publicKeyPem: string;
}): { valid: boolean; payloadHash: string; expectedHash: string } {
  const canonical = canonicalJson(params.payload);
  const payloadHash = sha256Hex(canonical);
  try {
    const sigBuf = Buffer.from(params.signature, 'base64url');
    const ok = crypto.verify(
      null,
      Buffer.from(canonical, 'utf8'),
      params.publicKeyPem,
      sigBuf,
    );
    return { valid: ok, payloadHash, expectedHash: payloadHash };
  } catch {
    return { valid: false, payloadHash, expectedHash: payloadHash };
  }
}

export function verifyReceiptWithServerKey(params: {
  payload: Record<string, unknown>;
  payloadHash: string;
  signature: string;
}): {
  verified: boolean;
  signatureValid: boolean;
  hashMatches: boolean;
  computedHash: string;
  claimedHash: string;
  keyFingerprint: string;
  reason: string;
} {
  const keys = getSigningKeys();
  const check = verifyReceiptSignature({
    payload: params.payload,
    signature: params.signature,
    publicKeyPem: keys.publicKeyPem,
  });
  const hashMatches = check.payloadHash === params.payloadHash;
  const verified = check.valid && hashMatches;

  let reason = `Ed25519 signature (server key ${keys.keyFingerprint}) and SHA-256 digest verified.`;
  if (!hashMatches) {
    reason = 'Payload digest mismatch: receipt contents were modified after hashing.';
  } else if (!check.valid) {
    reason = `Ed25519 signature verification failed against server public key (${keys.keyFingerprint}): receipt was altered or signed by an untrusted key.`;
  }

  return {
    verified,
    signatureValid: check.valid,
    hashMatches,
    computedHash: check.payloadHash,
    claimedHash: params.payloadHash,
    keyFingerprint: keys.keyFingerprint,
    reason,
  };
}
