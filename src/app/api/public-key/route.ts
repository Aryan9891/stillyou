import { connection, NextResponse } from 'next/server';
import { getSigningKeys } from '@/lib/crypto';

export async function GET() {
  await connection();
  const keys = getSigningKeys();
  return NextResponse.json({
    algorithm: 'Ed25519',
    keyFingerprint: keys.keyFingerprint,
    publicKeyPem: keys.publicKeyPem,
  });
}
