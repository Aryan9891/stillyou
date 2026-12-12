import crypto from 'node:crypto';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  getDb,
  type ChallengeRow,
  type ReceiptRow,
  type SessionRow,
  type TimelineEventRow,
  type Verdict,
  type WebAuthnCredentialRow,
} from './db';
import { hashSecret, randomToken, signReceiptPayload } from './crypto';
import {
  DEFAULT_SIMILARITY_THRESHOLD,
  evaluateFaceMatch,
  generateRandomChallengeSteps,
  l2Normalize,
  type LivenessStep,
} from './face-math';
import {
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} from './webauthn';

export class ServiceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function addSecondsIso(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

export async function addTimelineEvent(params: {
  sessionId: string;
  challengeId?: string | null;
  eventType: string;
  verdict: Verdict;
  reason: string;
  evidence?: Record<string, unknown>;
}): Promise<TimelineEventRow> {
  const db = await getDb();
  const id = crypto.randomUUID();
  const createdAt = nowIso();
  const evidenceJson = params.evidence ? JSON.stringify(params.evidence) : null;

  await db.execute({
    sql: `INSERT INTO timeline_events (id, session_id, challenge_id, event_type, verdict, reason, evidence_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      params.sessionId,
      params.challengeId ?? null,
      params.eventType,
      params.verdict,
      params.reason,
      evidenceJson,
      createdAt,
    ],
  });

  return {
    id,
    session_id: params.sessionId,
    challenge_id: params.challengeId ?? null,
    event_type: params.eventType,
    verdict: params.verdict,
    reason: params.reason,
    evidence_json: evidenceJson,
    created_at: createdAt,
  };
}

export async function createSession(input: {
  title: string;
  recruiterName: string;
  candidateName: string;
  matchThreshold?: number;
}) {
  const db = await getDb();
  const id = crypto.randomUUID();
  const candidateToken = randomToken(24);
  const recruiterSecret = randomToken(24);
  const recruiterSecretHash = hashSecret(recruiterSecret);
  const threshold = input.matchThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const createdAt = nowIso();

  await db.execute({
    sql: `INSERT INTO sessions (
      id, title, recruiter_name, candidate_name, recruiter_secret_hash,
      candidate_token, status, match_threshold, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'created', ?, ?)`,
    args: [
      id,
      input.title,
      input.recruiterName,
      input.candidateName,
      recruiterSecretHash,
      candidateToken,
      threshold,
      createdAt,
    ],
  });

  await addTimelineEvent({
    sessionId: id,
    eventType: 'session_created',
    verdict: 'info',
    reason: `Session "${input.title}" created by ${input.recruiterName} for ${input.candidateName}.`,
    evidence: { matchThreshold: threshold },
  });

  return {
    id,
    title: input.title,
    recruiterName: input.recruiterName,
    candidateName: input.candidateName,
    candidateToken,
    recruiterSecret,
    matchThreshold: threshold,
    createdAt,
  };
}

export async function getSessionById(sessionId: string): Promise<SessionRow> {
  const db = await getDb();
  const res = await db.execute({
    sql: 'SELECT * FROM sessions WHERE id = ?',
    args: [sessionId],
  });
  const row = res.rows[0] as unknown as SessionRow | undefined;
  if (!row) {
    throw new ServiceError(404, 'Interview session not found.');
  }
  return row;
}

export async function assertRecruiterAuth(
  sessionId: string,
  recruiterSecret: string | null,
): Promise<SessionRow> {
  if (!recruiterSecret) {
    throw new ServiceError(401, 'Recruiter authorization secret is required.');
  }
  const session = await getSessionById(sessionId);
  const providedHash = hashSecret(recruiterSecret);
  const a = Buffer.from(providedHash, 'hex');
  const b = Buffer.from(session.recruiter_secret_hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ServiceError(403, 'Invalid recruiter authorization secret.');
  }
  return session;
}

export async function assertCandidateAuth(
  sessionId: string,
  candidateToken: string | null,
): Promise<SessionRow> {
  if (!candidateToken) {
    throw new ServiceError(401, 'Candidate session token is required.');
  }
  const session = await getSessionById(sessionId);
  if (session.status === 'deleted') {
    throw new ServiceError(410, 'This session and its biometric data have been deleted.');
  }
  const a = Buffer.from(candidateToken, 'utf8');
  const b = Buffer.from(session.candidate_token, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ServiceError(403, 'Invalid candidate session token.');
  }
  return session;
}

function assertSessionAcceptsCandidateActions(session: SessionRow): void {
  if (session.status === 'completed') {
    throw new ServiceError(409, 'This interview session has already ended.');
  }
}

export async function getSessionTimeline(sessionId: string): Promise<TimelineEventRow[]> {
  const db = await getDb();
  const res = await db.execute({
    sql: 'SELECT * FROM timeline_events WHERE session_id = ? ORDER BY created_at ASC',
    args: [sessionId],
  });
  return res.rows as unknown as TimelineEventRow[];
}

export async function recordConsent(sessionId: string, candidateToken: string) {
  const session = await assertCandidateAuth(sessionId, candidateToken);
  assertSessionAcceptsCandidateActions(session);
  const db = await getDb();
  const timestamp = nowIso();
  if (!session.consent_given_at) {
    await db.execute({
      sql: 'UPDATE sessions SET consent_given_at = ? WHERE id = ?',
      args: [timestamp, sessionId],
    });
    await addTimelineEvent({
      sessionId,
      eventType: 'consent_recorded',
      verdict: 'passed',
      reason: 'Candidate reviewed privacy disclosures and granted consent for on-device face checks and passkey binding.',
      evidence: { consentGivenAt: timestamp },
    });
  }
  return { consentGivenAt: session.consent_given_at ?? timestamp };
}

export async function startPasskeyRegistration(params: {
  sessionId: string;
  candidateToken: string;
  origin?: string | null;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  if (!session.consent_given_at) {
    throw new ServiceError(400, 'Candidate consent must be recorded before passkey registration.');
  }

  const options = await createPasskeyRegistrationOptions({
    sessionId: session.id,
    candidateName: session.candidate_name,
    origin: params.origin,
  });

  const db = await getDb();
  const challengeId = crypto.randomUUID();
  await db.execute({
    sql: `INSERT INTO challenges (id, session_id, type, nonce, steps_json, expected_code, expires_at, status, created_at)
          VALUES (?, ?, 'webauthn_reg', ?, '[]', NULL, ?, 'pending', ?)`,
    args: [challengeId, session.id, options.challenge, addSecondsIso(300), nowIso()],
  });

  return { challengeId, options };
}

export async function finishPasskeyRegistration(params: {
  sessionId: string;
  candidateToken: string;
  challengeId: string;
  response: RegistrationResponseJSON;
  origin?: string | null;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  const db = await getDb();
  const chRes = await db.execute({
    sql: 'SELECT * FROM challenges WHERE id = ? AND session_id = ? AND type = ?',
    args: [params.challengeId, session.id, 'webauthn_reg'],
  });
  const challenge = chRes.rows[0] as unknown as ChallengeRow | undefined;

  if (!challenge) {
    throw new ServiceError(404, 'Passkey registration challenge not found.');
  }
  if (challenge.used_at) {
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'passkey_registered',
      verdict: 'failed',
      reason: 'Passkey registration challenge was already used (replay rejected).',
    });
    throw new ServiceError(400, 'Passkey registration challenge has already been used.');
  }
  if (new Date(challenge.expires_at).getTime() < Date.now()) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ? AND used_at IS NULL',
      args: ['expired', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'passkey_registered',
      verdict: 'failed',
      reason: 'Passkey registration challenge expired before completion.',
    });
    throw new ServiceError(400, 'Passkey registration challenge has expired.');
  }

  // Atomically claim the challenge before verification so concurrent replays fail
  const claim = await db.execute({
    sql: 'UPDATE challenges SET used_at = ?, status = ? WHERE id = ? AND used_at IS NULL',
    args: [nowIso(), 'pending', challenge.id],
  });
  if (claim.rowsAffected !== 1) {
    throw new ServiceError(400, 'Passkey registration challenge has already been used.');
  }

  let verification;
  try {
    verification = await verifyPasskeyRegistration({
      response: params.response,
      expectedChallenge: challenge.nonce,
      origin: params.origin,
    });
  } catch (err) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ?',
      args: ['failed', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'passkey_registered',
      verdict: 'failed',
      reason: `Passkey registration failed verification: ${err instanceof Error ? err.message : 'unknown error'}.`,
    });
    throw new ServiceError(400, 'Passkey registration verification failed.');
  }

  if (!verification.verified || !verification.registrationInfo) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ?',
      args: ['failed', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'passkey_registered',
      verdict: 'failed',
      reason: 'Passkey registration attestation was not verified.',
    });
    throw new ServiceError(400, 'Passkey registration not verified.');
  }

  const { credential } = verification.registrationInfo;
  const publicKeyB64 = Buffer.from(credential.publicKey).toString('base64url');
  const transportsJson = JSON.stringify(credential.transports ?? []);

  await db.execute({
    sql: `INSERT INTO webauthn_credentials (id, session_id, public_key, counter, transports, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [credential.id, session.id, publicKeyB64, credential.counter, transportsJson, nowIso()],
  });

  await db.execute({
    sql: 'UPDATE challenges SET status = ? WHERE id = ?',
    args: ['passed', challenge.id],
  });

  await addTimelineEvent({
    sessionId: session.id,
    challengeId: challenge.id,
    eventType: 'passkey_registered',
    verdict: 'passed',
    reason: 'Candidate registered a hardware/platform passkey (WebAuthn) bound to this interview session.',
    evidence: {
      credentialIdPrefix: credential.id.slice(0, 12),
      counter: credential.counter,
      deviceType: verification.registrationInfo.credentialDeviceType,
    },
  });

  return { verified: true, credentialId: credential.id };
}

export async function enrollFaceEmbedding(params: {
  sessionId: string;
  candidateToken: string;
  embedding: number[];
  embeddingModel: string;
  faceCount: number;
  landmarksDetected: boolean;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  if (!session.consent_given_at) {
    throw new ServiceError(400, 'Consent is required before face enrollment.');
  }

  const db = await getDb();
  const pkRes = await db.execute({
    sql: 'SELECT id FROM webauthn_credentials WHERE session_id = ? LIMIT 1',
    args: [session.id],
  });
  if (pkRes.rows.length === 0) {
    throw new ServiceError(400, 'Passkey registration is required before face enrollment.');
  }

  if (params.faceCount !== 1 || !params.landmarksDetected) {
    await addTimelineEvent({
      sessionId: session.id,
      eventType: 'face_enrolled',
      verdict: 'needs_human_review',
      reason: `Face enrollment requires exactly 1 clear face with landmarks (saw faceCount=${params.faceCount}, landmarks=${params.landmarksDetected}).`,
      evidence: { faceCount: params.faceCount, landmarksDetected: params.landmarksDetected },
    });
    throw new ServiceError(400, 'Exactly one clear face is required for enrollment.');
  }

  const normalized = l2Normalize(params.embedding);
  await db.execute({
    sql: `UPDATE sessions SET face_embedding = ?, embedding_model = ?, status = 'enrolled' WHERE id = ?`,
    args: [JSON.stringify(normalized), params.embeddingModel, session.id],
  });

  await addTimelineEvent({
    sessionId: session.id,
    eventType: 'face_enrolled',
    verdict: 'passed',
    reason: `Enrolled 128-d face embedding on-device (${params.embeddingModel}); raw video discarded.`,
    evidence: {
      embeddingModel: params.embeddingModel,
      dimension: normalized.length,
      faceCount: params.faceCount,
      clientReported: true,
    },
  });

  return { enrolled: true, embeddingModel: params.embeddingModel };
}

export async function issueLivenessChallenge(params: {
  sessionId: string;
  candidateToken: string;
  type: 'liveness_initial' | 'liveness_recheck';
  ttlSeconds?: number;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  if (!session.face_embedding) {
    throw new ServiceError(400, 'Face enrollment must be completed before liveness challenges.');
  }

  const db = await getDb();
  const challengeId = crypto.randomUUID();
  const nonce = randomToken(16);
  const { steps } = generateRandomChallengeSteps();
  const ttl = params.ttlSeconds ?? 120;
  const expiresAt = addSecondsIso(ttl);

  await db.execute({
    sql: `INSERT INTO challenges (id, session_id, type, nonce, steps_json, expected_code, expires_at, status, created_at)
          VALUES (?, ?, ?, ?, ?, NULL, ?, 'pending', ?)`,
    args: [
      challengeId,
      session.id,
      params.type,
      nonce,
      JSON.stringify(steps),
      expiresAt,
      nowIso(),
    ],
  });

  if (session.status === 'enrolled') {
    await db.execute({
      sql: "UPDATE sessions SET status = 'in_progress' WHERE id = ?",
      args: [session.id],
    });
  }

  return {
    challengeId,
    type: params.type,
    nonce,
    steps,
    expiresAt,
  };
}

export async function submitLivenessChallenge(params: {
  sessionId: string;
  candidateToken: string;
  challengeId: string;
  nonce: string;
  completedSteps: string[];
  passkeyChallengeId?: string;
  embedding?: number[];
  metrics: {
    blinkCount: number;
    minEar: number;
    maxYawDelta: number;
    maxFaceCount: number;
    clientSource: string;
  };
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  const db = await getDb();

  const chRes = await db.execute({
    sql: 'SELECT * FROM challenges WHERE id = ? AND session_id = ?',
    args: [params.challengeId, session.id],
  });
  const challenge = chRes.rows[0] as unknown as ChallengeRow | undefined;

  if (!challenge || (challenge.type !== 'liveness_initial' && challenge.type !== 'liveness_recheck')) {
    throw new ServiceError(404, 'Liveness challenge not found.');
  }
  if (challenge.used_at) {
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: challenge.type === 'liveness_initial' ? 'initial_liveness' : 'recheck_liveness',
      verdict: 'failed',
      reason: 'Liveness challenge was already submitted (single-use token replay rejected).',
      evidence: { challengeId: challenge.id },
    });
    throw new ServiceError(400, 'Challenge has already been used.');
  }
  if (challenge.nonce !== params.nonce) {
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: challenge.type === 'liveness_initial' ? 'initial_liveness' : 'recheck_liveness',
      verdict: 'failed',
      reason: 'Challenge nonce mismatch.',
    });
    throw new ServiceError(400, 'Challenge nonce mismatch.');
  }
  if (new Date(challenge.expires_at).getTime() < Date.now()) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ? AND used_at IS NULL',
      args: ['expired', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: challenge.type === 'liveness_initial' ? 'initial_liveness' : 'recheck_liveness',
      verdict: 'failed',
      reason: 'Liveness challenge expired before submission.',
      evidence: { expiresAt: challenge.expires_at },
    });
    throw new ServiceError(400, 'Liveness challenge has expired.');
  }

  // Atomically claim this liveness challenge so concurrent requests cannot reuse it
  const claimLiveness = await db.execute({
    sql: 'UPDATE challenges SET used_at = ? WHERE id = ? AND used_at IS NULL',
    args: [nowIso(), challenge.id],
  });
  if (claimLiveness.rowsAffected !== 1) {
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: challenge.type === 'liveness_initial' ? 'initial_liveness' : 'recheck_liveness',
      verdict: 'failed',
      reason: 'Liveness challenge was already submitted (single-use token replay rejected).',
      evidence: { challengeId: challenge.id },
    });
    throw new ServiceError(400, 'Challenge has already been used.');
  }

  const steps = JSON.parse(challenge.steps_json) as LivenessStep[];
  const requiredKinds = steps.map((s) => s.kind);
  const missingSteps = requiredKinds.filter((k) => !params.completedSteps.includes(k));

  // Every surprise re-check atomically consumes a fresh, verified WebAuthn passkey assertion
  if (challenge.type === 'liveness_recheck') {
    if (!params.passkeyChallengeId) {
      await db.execute({
        sql: 'UPDATE challenges SET status = ? WHERE id = ?',
        args: ['failed', challenge.id],
      });
      await addTimelineEvent({
        sessionId: session.id,
        challengeId: challenge.id,
        eventType: 'recheck_liveness',
        verdict: 'failed',
        reason: 'Surprise re-check rejected: fresh passkey assertion is required.',
      });
      throw new ServiceError(400, 'A fresh passkey assertion is required for every re-check.');
    }

    const consumePk = await db.execute({
      sql: `UPDATE challenges SET expected_code = 'consumed'
            WHERE id = ? AND session_id = ? AND type = 'webauthn_auth' AND status = 'passed' AND expected_code IS NULL`,
      args: [params.passkeyChallengeId, session.id],
    });
    if (consumePk.rowsAffected !== 1) {
      await db.execute({
        sql: 'UPDATE challenges SET status = ? WHERE id = ?',
        args: ['failed', challenge.id],
      });
      await addTimelineEvent({
        sessionId: session.id,
        challengeId: challenge.id,
        eventType: 'recheck_liveness',
        verdict: 'failed',
        reason: 'Surprise re-check rejected: passkey assertion was missing, unverified, or already consumed.',
      });
      throw new ServiceError(400, 'A fresh, unconsumed passkey assertion is required for every re-check.');
    }
  }

  let verdict: Verdict = 'passed';
  const reasons: string[] = [];

  if (params.metrics.maxFaceCount > 1) {
    verdict = 'needs_human_review';
    reasons.push(`Multiple faces detected in frame (maxFaceCount=${params.metrics.maxFaceCount}).`);
  }
  if (params.metrics.maxFaceCount === 0) {
    verdict = 'failed';
    reasons.push('No face detected during liveness challenge.');
  }
  if (missingSteps.length > 0) {
    verdict = 'failed';
    reasons.push(`Missing required liveness steps: ${missingSteps.join(', ')}.`);
  }

  let faceMatch: ReturnType<typeof evaluateFaceMatch> | null = null;
  if (params.embedding && session.face_embedding) {
    const enrolled = JSON.parse(session.face_embedding) as number[];
    const probe = l2Normalize(params.embedding);
    faceMatch = evaluateFaceMatch(enrolled, probe, Number(session.match_threshold));
    if (!faceMatch.matched) {
      verdict = 'failed';
      reasons.push(
        `Face continuity mismatch (cosine similarity ${faceMatch.cosineSimilarity} < threshold ${faceMatch.threshold}).`,
      );
    }
  } else if (challenge.type === 'liveness_recheck') {
    verdict = 'needs_human_review';
    reasons.push('No face embedding supplied for re-check continuity comparison.');
  }

  if (reasons.length === 0) {
    reasons.push(
      `Passed randomized liveness (${requiredKinds.join(' -> ')})` +
        (faceMatch
          ? ` and face continuity (cosine similarity ${faceMatch.cosineSimilarity} >= ${faceMatch.threshold}).`
          : '.'),
    );
  }

  const challengeStatus =
    verdict === 'passed' ? 'passed' : verdict === 'needs_human_review' ? 'needs_human_review' : 'failed';
  await db.execute({
    sql: 'UPDATE challenges SET status = ? WHERE id = ?',
    args: [challengeStatus, challenge.id],
  });

  const eventType =
    challenge.type === 'liveness_initial' ? 'initial_liveness' : 'recheck_liveness';
  const event = await addTimelineEvent({
    sessionId: session.id,
    challengeId: challenge.id,
    eventType,
    verdict,
    reason: reasons.join(' '),
    evidence: {
      steps: requiredKinds,
      blinkCount: params.metrics.blinkCount,
      minEar: params.metrics.minEar,
      maxYawDelta: params.metrics.maxYawDelta,
      maxFaceCount: params.metrics.maxFaceCount,
      faceMatch,
      clientSource: params.metrics.clientSource,
      clientReported: true,
    },
  });

  return { verdict, reason: event.reason, faceMatch, eventId: event.id };
}

export async function startPasskeyRecheck(params: {
  sessionId: string;
  candidateToken: string;
  origin?: string | null;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  const db = await getDb();
  const credsRes = await db.execute({
    sql: 'SELECT * FROM webauthn_credentials WHERE session_id = ?',
    args: [session.id],
  });
  const creds = credsRes.rows as unknown as WebAuthnCredentialRow[];

  if (creds.length === 0) {
    throw new ServiceError(400, 'No passkey registered for this session.');
  }

  const options = await createPasskeyAuthenticationOptions({
    allowCredentialIds: creds.map((c) => ({
      id: c.id,
      transports: c.transports ? (JSON.parse(c.transports) as AuthenticatorTransport[]) : undefined,
    })),
    origin: params.origin,
  });

  const challengeId = crypto.randomUUID();
  await db.execute({
    sql: `INSERT INTO challenges (id, session_id, type, nonce, steps_json, expected_code, expires_at, status, created_at)
          VALUES (?, ?, 'webauthn_auth', ?, '[]', NULL, ?, 'pending', ?)`,
    args: [challengeId, session.id, options.challenge, addSecondsIso(180), nowIso()],
  });

  return { challengeId, options };
}

export async function finishPasskeyRecheck(params: {
  sessionId: string;
  candidateToken: string;
  challengeId: string;
  response: AuthenticationResponseJSON;
  origin?: string | null;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  const db = await getDb();

  const chRes = await db.execute({
    sql: 'SELECT * FROM challenges WHERE id = ? AND session_id = ? AND type = ?',
    args: [params.challengeId, session.id, 'webauthn_auth'],
  });
  const challenge = chRes.rows[0] as unknown as ChallengeRow | undefined;

  if (!challenge) {
    throw new ServiceError(404, 'Passkey re-check challenge not found.');
  }
  if (challenge.used_at) {
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'recheck_passkey',
      verdict: 'failed',
      reason: 'Passkey re-check challenge was already used (replay rejected).',
    });
    throw new ServiceError(400, 'Passkey re-check challenge has already been used.');
  }
  if (new Date(challenge.expires_at).getTime() < Date.now()) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ? AND used_at IS NULL',
      args: ['expired', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'recheck_passkey',
      verdict: 'failed',
      reason: 'Passkey re-check challenge expired.',
    });
    throw new ServiceError(400, 'Passkey re-check challenge has expired.');
  }

  // Atomically claim challenge before verifying assertion
  const claim = await db.execute({
    sql: 'UPDATE challenges SET used_at = ? WHERE id = ? AND used_at IS NULL',
    args: [nowIso(), challenge.id],
  });
  if (claim.rowsAffected !== 1) {
    throw new ServiceError(400, 'Passkey re-check challenge has already been used.');
  }

  const credRes = await db.execute({
    sql: 'SELECT * FROM webauthn_credentials WHERE id = ? AND session_id = ?',
    args: [params.response.id, session.id],
  });
  const cred = credRes.rows[0] as unknown as WebAuthnCredentialRow | undefined;

  if (!cred) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ?',
      args: ['failed', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'recheck_passkey',
      verdict: 'failed',
      reason: 'Presented passkey does not belong to this interview session.',
      evidence: { presentedCredentialId: params.response.id.slice(0, 12) },
    });
    throw new ServiceError(400, 'Wrong passkey for this session.');
  }

  let verification;
  try {
    const pubKeyBytes = new Uint8Array(Buffer.from(cred.public_key, 'base64url'));
    verification = await verifyPasskeyAuthentication({
      response: params.response,
      expectedChallenge: challenge.nonce,
      credentialPublicKey: pubKeyBytes as Uint8Array<ArrayBuffer>,
      credentialId: cred.id,
      counter: Number(cred.counter),
      transports: cred.transports
        ? (JSON.parse(cred.transports) as AuthenticatorTransport[])
        : undefined,
      origin: params.origin,
    });
  } catch (err) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ?',
      args: ['failed', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'recheck_passkey',
      verdict: 'failed',
      reason: `Passkey assertion failed: ${err instanceof Error ? err.message : 'invalid signature'}.`,
    });
    throw new ServiceError(400, 'Passkey verification failed.');
  }

  if (!verification.verified) {
    await db.execute({
      sql: 'UPDATE challenges SET status = ? WHERE id = ?',
      args: ['failed', challenge.id],
    });
    await addTimelineEvent({
      sessionId: session.id,
      challengeId: challenge.id,
      eventType: 'recheck_passkey',
      verdict: 'failed',
      reason: 'Passkey assertion was not verified.',
    });
    throw new ServiceError(400, 'Passkey assertion not verified.');
  }

  await db.execute({
    sql: 'UPDATE webauthn_credentials SET counter = ? WHERE id = ?',
    args: [verification.authenticationInfo.newCounter, cred.id],
  });
  await db.execute({
    sql: 'UPDATE challenges SET status = ? WHERE id = ?',
    args: ['passed', challenge.id],
  });

  await addTimelineEvent({
    sessionId: session.id,
    challengeId: challenge.id,
    eventType: 'recheck_passkey',
    verdict: 'passed',
    reason: 'Candidate re-verified possession of the enrolled passkey during the interview.',
    evidence: {
      credentialIdPrefix: cred.id.slice(0, 12),
      newCounter: verification.authenticationInfo.newCounter,
    },
  });

  return { verified: true, passkeyChallengeId: challenge.id };
}

export async function compareFaceSimilarityDebug(params: {
  sessionId: string;
  candidateToken: string;
  embedding: number[];
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  if (!session.face_embedding) {
    throw new ServiceError(400, 'No enrolled face embedding for this session.');
  }
  const enrolled = JSON.parse(session.face_embedding) as number[];
  const probe = l2Normalize(params.embedding);
  return evaluateFaceMatch(enrolled, probe, Number(session.match_threshold));
}

export async function requestHumanReview(params: {
  sessionId: string;
  candidateToken: string;
  challengeId?: string;
  reason: string;
}) {
  const session = await assertCandidateAuth(params.sessionId, params.candidateToken);
  assertSessionAcceptsCandidateActions(session);
  const db = await getDb();
  if (params.challengeId) {
    await db.execute({
      sql: `UPDATE challenges SET used_at = COALESCE(used_at, ?), status = 'needs_human_review'
            WHERE id = ? AND session_id = ?`,
      args: [nowIso(), params.challengeId, session.id],
    });
  }
  const event = await addTimelineEvent({
    sessionId: session.id,
    challengeId: params.challengeId ?? null,
    eventType: 'human_review_requested',
    verdict: 'needs_human_review',
    reason: `Candidate requested human review: ${params.reason}`,
    evidence: { accessibleFallback: true },
  });
  return { recorded: true, eventId: event.id };
}

export async function finalizeSessionAndSignReceipt(
  sessionId: string,
  recruiterSecret: string | null,
) {
  const session = await assertRecruiterAuth(sessionId, recruiterSecret);
  const db = await getDb();

  const existingRes = await db.execute({
    sql: 'SELECT * FROM receipts WHERE session_id = ?',
    args: [session.id],
  });
  const existing = existingRes.rows[0] as unknown as ReceiptRow | undefined;
  if (existing) {
    return {
      id: existing.id,
      sessionId: existing.session_id,
      payload: JSON.parse(existing.payload_json) as Record<string, unknown>,
      payloadHash: existing.payload_hash,
      signature: existing.signature,
      publicKeyPem: existing.public_key_pem,
      createdAt: existing.created_at,
    };
  }

  const endedAt = nowIso();
  await db.execute({
    sql: "UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?",
    args: [endedAt, session.id],
  });

  await addTimelineEvent({
    sessionId: session.id,
    eventType: 'session_ended',
    verdict: 'info',
    reason: 'Recruiter ended the interview session and generated a signed verification receipt.',
  });

  const timeline = await getSessionTimeline(session.id);
  const counts = {
    passed: timeline.filter((e) => e.verdict === 'passed').length,
    failed: timeline.filter((e) => e.verdict === 'failed').length,
    needsHumanReview: timeline.filter((e) => e.verdict === 'needs_human_review').length,
  };

  let overallOutcome: 'verified' | 'flagged_for_review' | 'failed_checks' = 'verified';
  if (counts.failed > 0) overallOutcome = 'failed_checks';
  else if (counts.needsHumanReview > 0) overallOutcome = 'flagged_for_review';

  const receiptId = crypto.randomUUID();
  const payload = {
    schemaVersion: '1.0',
    receiptId,
    sessionId: session.id,
    title: session.title,
    recruiterName: session.recruiter_name,
    candidateName: session.candidate_name,
    overallOutcome,
    summaryCounts: counts,
    biometricsStoredInReceipt: false,
    timeline: timeline.map((e) => ({
      id: e.id,
      eventType: e.event_type,
      verdict: e.verdict,
      reason: e.reason,
      createdAt: e.created_at,
    })),
    issuedAt: endedAt,
  };

  const signed = signReceiptPayload(payload);
  await db.execute({
    sql: `INSERT INTO receipts (id, session_id, payload_json, payload_hash, signature, public_key_pem, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      receiptId,
      session.id,
      signed.payloadJson,
      signed.payloadHash,
      signed.signature,
      signed.publicKeyPem,
      endedAt,
    ],
  });

  return {
    id: receiptId,
    sessionId: session.id,
    payload,
    payloadHash: signed.payloadHash,
    signature: signed.signature,
    publicKeyPem: signed.publicKeyPem,
    createdAt: endedAt,
  };
}

export async function deleteSessionBiometrics(
  sessionId: string,
  auth: { recruiterSecret?: string | null; candidateToken?: string | null },
) {
  let session: SessionRow;
  if (auth.recruiterSecret) {
    session = await assertRecruiterAuth(sessionId, auth.recruiterSecret);
  } else if (auth.candidateToken) {
    session = await assertCandidateAuth(sessionId, auth.candidateToken);
  } else {
    throw new ServiceError(401, 'Authorization is required to delete session data.');
  }

  const db = await getDb();
  const deletedAt = nowIso();

  await db.execute({
    sql: `UPDATE sessions SET face_embedding = NULL, status = 'deleted', deleted_at = ? WHERE id = ?`,
    args: [deletedAt, session.id],
  });
  await db.execute({
    sql: 'DELETE FROM webauthn_credentials WHERE session_id = ?',
    args: [session.id],
  });

  await addTimelineEvent({
    sessionId: session.id,
    eventType: 'data_deleted',
    verdict: 'info',
    reason: 'Face embedding and WebAuthn credential records were permanently deleted on user request.',
    evidence: { deletedAt },
  });

  return { deleted: true, deletedAt };
}

export async function getReceiptBySessionId(sessionId: string) {
  const db = await getDb();
  const res = await db.execute({
    sql: 'SELECT * FROM receipts WHERE session_id = ?',
    args: [sessionId],
  });
  const row = res.rows[0] as unknown as ReceiptRow | undefined;
  if (!row) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    payloadHash: row.payload_hash,
    signature: row.signature,
    publicKeyPem: row.public_key_pem,
    createdAt: row.created_at,
  };
}
