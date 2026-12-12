import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api-helpers';
import { createSession } from '@/lib/session-service';
import { createSessionSchema } from '@/lib/validation';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = createSessionSchema.parse(body);
    const created = await createSession(parsed);
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
