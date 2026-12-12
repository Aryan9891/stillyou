import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { requestHumanReview } from '@/lib/session-service';
import { humanReviewSchema } from '@/lib/validation';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = humanReviewSchema.parse(body);
    const result = await requestHumanReview({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      challengeId: parsed.challengeId,
      reason: parsed.reason,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
