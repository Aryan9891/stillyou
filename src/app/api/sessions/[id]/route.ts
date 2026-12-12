import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import {
  assertCandidateAuth,
  assertRecruiterAuth,
  deleteSessionBiometrics,
  getReceiptBySessionId,
  getSessionTimeline,
} from '@/lib/session-service';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const url = new URL(req.url);
    const recruiterSecret =
      req.headers.get('x-recruiter-secret') ?? url.searchParams.get('recruiterSecret');
    const candidateToken =
      req.headers.get('x-candidate-token') ?? url.searchParams.get('token');

    const session = recruiterSecret
      ? await assertRecruiterAuth(id, recruiterSecret)
      : await assertCandidateAuth(id, candidateToken);

    const timeline = (await getSessionTimeline(session.id)).map((e) => ({
      id: e.id,
      challengeId: e.challenge_id,
      eventType: e.event_type,
      verdict: e.verdict,
      reason: e.reason,
      evidence: e.evidence_json ? (JSON.parse(e.evidence_json) as Record<string, unknown>) : null,
      createdAt: e.created_at,
    }));

    const receipt = recruiterSecret ? await getReceiptBySessionId(session.id) : null;

    return NextResponse.json({
      session: {
        id: session.id,
        title: session.title,
        recruiterName: session.recruiter_name,
        candidateName: session.candidate_name,
        status: session.status,
        consentGivenAt: session.consent_given_at,
        hasFaceEnrolled: Boolean(session.face_embedding),
        embeddingModel: session.embedding_model,
        matchThreshold: session.match_threshold,
        createdAt: session.created_at,
        endedAt: session.ended_at,
        deletedAt: session.deleted_at,
      },
      timeline,
      receipt,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const url = new URL(req.url);
    const recruiterSecret =
      req.headers.get('x-recruiter-secret') ?? url.searchParams.get('recruiterSecret');
    const candidateToken =
      req.headers.get('x-candidate-token') ?? url.searchParams.get('token');

    const result = await deleteSessionBiometrics(id, { recruiterSecret, candidateToken });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
