import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { verifyReceiptWithServerKey } from '@/lib/crypto';
import { verifyReceiptSchema } from '@/lib/validation';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = verifyReceiptSchema.parse(body);
    const { receipt } = parsed;

    const result = verifyReceiptWithServerKey({
      payload: receipt.payload,
      payloadHash: receipt.payloadHash,
      signature: receipt.signature,
    });

    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
