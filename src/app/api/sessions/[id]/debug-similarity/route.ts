import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError } from '@/lib/api-helpers';
import { compareFaceSimilarityDebug } from '@/lib/session-service';

const schema = z.object({
  candidateToken: z.string().min(10),
  embedding: z.array(z.number().finite()).length(128),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'Not available in production.' }, { status: 404 });
  }
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = schema.parse(body);
    const result = await compareFaceSimilarityDebug({
      sessionId: id,
      candidateToken: parsed.candidateToken,
      embedding: parsed.embedding,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
