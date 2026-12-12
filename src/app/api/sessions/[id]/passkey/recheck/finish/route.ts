import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { getOriginFromRequest, handleApiError } from '@/lib/api-helpers';
import { finishPasskeyRecheck } from '@/lib/session-service';

const schema = z.object({
  candidateToken: z.string().min(10),
  challengeId: z.string().uuid(),
  response: z.record(z.string(), z.unknown()),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = schema.parse(body);
    const result = await finishPasskeyRecheck({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      challengeId: parsed.challengeId,
      response: parsed.response as unknown as AuthenticationResponseJSON,
      origin: getOriginFromRequest(req),
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
