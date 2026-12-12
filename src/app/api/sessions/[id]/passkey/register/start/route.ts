import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getOriginFromRequest, handleApiError } from '@/lib/api-helpers';
import { startPasskeyRegistration } from '@/lib/session-service';

const schema = z.object({ candidateToken: z.string().min(10) });

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = schema.parse(body);
    const result = await startPasskeyRegistration({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      origin: getOriginFromRequest(req),
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
