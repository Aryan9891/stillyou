import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { recordConsent } from '@/lib/session-service';
import { consentSchema } from '@/lib/validation';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = consentSchema.parse(body);
    const result = await recordConsent(id, parsed.candidateToken);
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
