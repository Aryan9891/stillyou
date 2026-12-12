import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { submitLivenessChallenge } from '@/lib/session-service';
import { submitLivenessSchema } from '@/lib/validation';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = submitLivenessSchema.parse(body);
    const result = await submitLivenessChallenge({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      challengeId: parsed.challengeId,
      nonce: parsed.nonce,
      completedSteps: parsed.completedSteps,
      passkeyChallengeId: parsed.passkeyChallengeId,
      embedding: parsed.embedding,
      metrics: parsed.metrics,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
