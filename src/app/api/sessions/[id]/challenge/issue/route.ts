import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { issueLivenessChallenge } from '@/lib/session-service';
import { issueChallengeSchema } from '@/lib/validation';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = issueChallengeSchema.parse(body);
    const result = await issueLivenessChallenge({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      type: parsed.type,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
