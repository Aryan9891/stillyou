import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import {
  assertRecruiterAuth,
  finalizeSessionAndSignReceipt,
  getReceiptBySessionId,
} from '@/lib/session-service';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const recruiterSecret = req.headers.get('x-recruiter-secret');
    const receipt = await finalizeSessionAndSignReceipt(id, recruiterSecret);
    return NextResponse.json({ receipt });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const url = new URL(req.url);
    const recruiterSecret =
      req.headers.get('x-recruiter-secret') ?? url.searchParams.get('recruiterSecret');
    await assertRecruiterAuth(id, recruiterSecret);
    const receipt = await getReceiptBySessionId(id);
    if (!receipt) {
      return NextResponse.json({ error: 'Receipt not yet generated.' }, { status: 404 });
    }
    return NextResponse.json({ receipt });
  } catch (err) {
    return handleApiError(err);
  }
}
