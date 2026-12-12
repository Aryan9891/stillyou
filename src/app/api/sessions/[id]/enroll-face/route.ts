import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { enrollFaceEmbedding } from '@/lib/session-service';
import { enrollFaceSchema } from '@/lib/validation';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = enrollFaceSchema.parse(body);
    const result = await enrollFaceEmbedding({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      embedding: parsed.embedding,
      embeddingModel: parsed.embeddingModel,
      faceCount: parsed.faceCount,
      landmarksDetected: parsed.landmarksDetected,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
