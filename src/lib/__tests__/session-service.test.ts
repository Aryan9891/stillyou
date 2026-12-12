import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '../db';
import {
  canonicalJson,
  sha256Hex,
  verifyReceiptSignature,
  verifyReceiptWithServerKey,
} from '../crypto';
import { evaluateFaceMatch, l2Normalize } from '../face-math';
import {
  assertCandidateAuth,
  assertRecruiterAuth,
  createSession,
  deleteSessionBiometrics,
  enrollFaceEmbedding,
  finalizeSessionAndSignReceipt,
  finishPasskeyRecheck,
  getSessionById,
  issueLivenessChallenge,
  recordConsent,
  requestHumanReview,
  startPasskeyRecheck,
  submitLivenessChallenge,
} from '../session-service';

function makeVector(seed: number): number[] {
  const raw = Array.from({ length: 128 }, (_, i) => Math.sin(seed * (i + 1) * 0.37));
  return l2Normalize(raw);
}

async function seedPasskey(sessionId: string, credId = 'cred-test-1') {
  const db = await getDb();
  await db.execute({
    sql: `INSERT INTO webauthn_credentials (id, session_id, public_key, counter, transports, created_at)
          VALUES (?, ?, ?, 0, '["internal"]', ?)`,
    args: [credId, sessionId, 'dGVzdC1wdWJsaWMta2V5', new Date().toISOString()],
  });
}

describe('StillYou session service & security invariants', () => {
  beforeEach(async () => {
    process.env.TURSO_DATABASE_URL = ':memory:';
    delete process.env.TURSO_AUTH_TOKEN;
    resetDbForTests();
    await getDb(':memory:');
  });

  afterEach(() => {
    resetDbForTests();
  });

  it('rejects unauthorized recruiter and candidate access', async () => {
    const created = await createSession({
      title: 'Senior Backend Interview',
      recruiterName: 'Priya',
      candidateName: 'Aarav',
    });

    await expect(assertRecruiterAuth(created.id, null)).rejects.toThrowError(/required/i);
    await expect(assertRecruiterAuth(created.id, 'wrong-secret')).rejects.toThrowError(/Invalid/i);
    await expect(assertCandidateAuth(created.id, null)).rejects.toThrowError(/required/i);
    await expect(assertCandidateAuth(created.id, 'wrong-token')).rejects.toThrowError(/Invalid/i);

    expect((await assertRecruiterAuth(created.id, created.recruiterSecret)).id).toBe(created.id);
    expect((await assertCandidateAuth(created.id, created.candidateToken)).id).toBe(created.id);
  });

  it('rejects expired and reused liveness challenges', async () => {
    const created = await createSession({
      title: 'Frontend Screen',
      recruiterName: 'Priya',
      candidateName: 'Aarav',
    });
    await recordConsent(created.id, created.candidateToken);
    await seedPasskey(created.id);
    const enrolledVec = makeVector(1);
    await enrollFaceEmbedding({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      embedding: enrolledVec,
      embeddingModel: 'face-api-resnet-128d',
      faceCount: 1,
      landmarksDetected: true,
    });

    const expired = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_initial',
      ttlSeconds: -10,
    });

    await expect(
      submitLivenessChallenge({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId: expired.challengeId,
        nonce: expired.nonce,
        completedSteps: expired.steps.map((s) => s.kind),
        embedding: enrolledVec,
        metrics: {
          blinkCount: 2,
          minEar: 0.16,
          maxYawDelta: 18,
          maxFaceCount: 1,
          clientSource: 'test',
        },
      }),
    ).rejects.toThrowError(/expired/i);

    const fresh = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_initial',
      ttlSeconds: 120,
    });

    const firstResult = await submitLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      challengeId: fresh.challengeId,
      nonce: fresh.nonce,
      completedSteps: fresh.steps.map((s) => s.kind),
      embedding: enrolledVec,
      metrics: {
        blinkCount: 2,
        minEar: 0.15,
        maxYawDelta: 20,
        maxFaceCount: 1,
        clientSource: 'test',
      },
    });
    expect(firstResult.verdict).toBe('passed');

    await expect(
      submitLivenessChallenge({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId: fresh.challengeId,
        nonce: fresh.nonce,
        completedSteps: fresh.steps.map((s) => s.kind),
        embedding: enrolledVec,
        metrics: {
          blinkCount: 2,
          minEar: 0.15,
          maxYawDelta: 20,
          maxFaceCount: 1,
          clientSource: 'test',
        },
      }),
    ).rejects.toThrowError(/already been used/i);
  });

  it('flags face continuity mismatch, multi-face frames, and enforces fresh passkey per re-check', async () => {
    const created = await createSession({
      title: 'Staff Systems Interview',
      recruiterName: 'Priya',
      candidateName: 'Aarav',
    });
    await recordConsent(created.id, created.candidateToken);
    await seedPasskey(created.id);
    const personA = makeVector(1);
    const personB = makeVector(9);

    await enrollFaceEmbedding({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      embedding: personA,
      embeddingModel: 'face-api-resnet-128d',
      faceCount: 1,
      landmarksDetected: true,
    });

    const recheck = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_recheck',
    });

    const seedPassedPasskeyAssertion = async () => {
      const pkId = crypto.randomUUID();
      const db = await getDb();
      await db.execute({
        sql: `INSERT INTO challenges (id, session_id, type, nonce, steps_json, expected_code, expires_at, used_at, status, created_at)
              VALUES (?, ?, 'webauthn_auth', 'nonce-pk', '[]', NULL, ?, ?, 'passed', ?)`,
        args: [
          pkId,
          created.id,
          new Date(Date.now() + 60_000).toISOString(),
          new Date().toISOString(),
          new Date().toISOString(),
        ],
      });
      return pkId;
    };

    await expect(
      submitLivenessChallenge({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId: recheck.challengeId,
        nonce: recheck.nonce,
        completedSteps: recheck.steps.map((s) => s.kind),
        embedding: personB,
        metrics: {
          blinkCount: 2,
          minEar: 0.14,
          maxYawDelta: 22,
          maxFaceCount: 1,
          clientSource: 'test',
        },
      }),
    ).rejects.toThrowError(/fresh passkey assertion is required/i);

    // Issue fresh recheck because previous one was atomically claimed on failed attempt
    const recheck2 = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_recheck',
    });

    const pk1 = await seedPassedPasskeyAssertion();
    const mismatch = await submitLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      challengeId: recheck2.challengeId,
      nonce: recheck2.nonce,
      completedSteps: recheck2.steps.map((s) => s.kind),
      passkeyChallengeId: pk1,
      embedding: personB,
      metrics: {
        blinkCount: 2,
        minEar: 0.14,
        maxYawDelta: 22,
        maxFaceCount: 1,
        clientSource: 'test',
      },
    });
    expect(mismatch.verdict).toBe('failed');
    expect(mismatch.reason).toMatch(/Face continuity mismatch/i);

    const multiFace = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_recheck',
    });

    await expect(
      submitLivenessChallenge({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId: multiFace.challengeId,
        nonce: multiFace.nonce,
        completedSteps: multiFace.steps.map((s) => s.kind),
        passkeyChallengeId: pk1,
        embedding: personA,
        metrics: {
          blinkCount: 2,
          minEar: 0.14,
          maxYawDelta: 22,
          maxFaceCount: 2,
          clientSource: 'test',
        },
      }),
    ).rejects.toThrowError(/fresh, unconsumed passkey assertion/i);

    const multiFace2 = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_recheck',
    });
    const pk2 = await seedPassedPasskeyAssertion();
    const multiResult = await submitLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      challengeId: multiFace2.challengeId,
      nonce: multiFace2.nonce,
      completedSteps: multiFace2.steps.map((s) => s.kind),
      passkeyChallengeId: pk2,
      embedding: personA,
      metrics: {
        blinkCount: 2,
        minEar: 0.14,
        maxYawDelta: 22,
        maxFaceCount: 2,
        clientSource: 'test',
      },
    });
    expect(multiResult.verdict).toBe('needs_human_review');
  });

  it('rejects wrong passkey during re-check', async () => {
    const created = await createSession({
      title: 'Security Engineer',
      recruiterName: 'Priya',
      candidateName: 'Aarav',
    });
    await recordConsent(created.id, created.candidateToken);
    await seedPasskey(created.id, 'cred-enrolled');

    const { challengeId } = await startPasskeyRecheck({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      origin: 'http://localhost:3000',
    });

    await expect(
      finishPasskeyRecheck({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId,
        origin: 'http://localhost:3000',
        response: {
          id: 'cred-wrong-authenticator',
          rawId: 'cred-wrong-authenticator',
          type: 'public-key',
          clientExtensionResults: {},
          response: {
            authenticatorData: 'AA',
            clientDataJSON: 'AA',
            signature: 'AA',
          },
        },
      }),
    ).rejects.toThrowError(/Wrong passkey/i);
  });

  it('signs receipt, rejects tampered/re-signed receipts, and deletes biometrics on request', async () => {
    const created = await createSession({
      title: 'Product Engineer',
      recruiterName: 'Priya',
      candidateName: 'Aarav',
    });
    await recordConsent(created.id, created.candidateToken);
    await seedPasskey(created.id);
    const vec = makeVector(3);
    await enrollFaceEmbedding({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      embedding: vec,
      embeddingModel: 'face-api-resnet-128d',
      faceCount: 1,
      landmarksDetected: true,
    });
    await requestHumanReview({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      reason: 'Neck mobility limitation',
    });

    const receipt = await finalizeSessionAndSignReceipt(created.id, created.recruiterSecret);
    const validCheck = verifyReceiptSignature({
      payload: receipt.payload,
      signature: receipt.signature,
      publicKeyPem: receipt.publicKeyPem,
    });
    expect(validCheck.valid).toBe(true);

    const tamperedPayload = {
      ...receipt.payload,
      overallOutcome: 'verified',
      candidateName: 'Impostor',
    };
    const tamperedCheck = verifyReceiptSignature({
      payload: tamperedPayload,
      signature: receipt.signature,
      publicKeyPem: receipt.publicKeyPem,
    });
    expect(tamperedCheck.valid).toBe(false);

    const attackerKeys = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const attackerCanonical = canonicalJson(tamperedPayload);
    const attackerHash = sha256Hex(attackerCanonical);
    const attackerSig = crypto
      .sign(null, Buffer.from(attackerCanonical, 'utf8'), attackerKeys.privateKey)
      .toString('base64url');
    const serverKeyCheck = verifyReceiptWithServerKey({
      payload: tamperedPayload,
      payloadHash: attackerHash,
      signature: attackerSig,
    });
    expect(serverKeyCheck.verified).toBe(false);
    expect(serverKeyCheck.signatureValid).toBe(false);

    const del = await deleteSessionBiometrics(created.id, {
      recruiterSecret: created.recruiterSecret,
    });
    expect(del.deleted).toBe(true);
    const row = await getSessionById(created.id);
    expect(row.face_embedding).toBeNull();
    expect(row.status).toBe('deleted');
  });

  it('computes accurate face match threshold math', () => {
    const a = makeVector(5);
    const b = makeVector(5);
    const c = makeVector(12);
    expect(evaluateFaceMatch(a, b).matched).toBe(true);
    expect(evaluateFaceMatch(a, b).cosineSimilarity).toBeCloseTo(1, 4);
    expect(evaluateFaceMatch(a, c).matched).toBe(false);
  });

  it('rejects enrollment, challenge, and re-check requests once a session is completed', async () => {
    const created = await createSession({
      title: 'Completed Session Guard Test',
      recruiterName: 'Priya',
      candidateName: 'Aarav',
    });
    await recordConsent(created.id, created.candidateToken);
    await seedPasskey(created.id);
    const vec = makeVector(7);
    await enrollFaceEmbedding({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      embedding: vec,
      embeddingModel: 'face-api-resnet-128d',
      faceCount: 1,
      landmarksDetected: true,
    });

    const openChallenge = await issueLivenessChallenge({
      sessionId: created.id,
      candidateToken: created.candidateToken,
      type: 'liveness_initial',
    });

    await finalizeSessionAndSignReceipt(created.id, created.recruiterSecret);

    await expect(
      enrollFaceEmbedding({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        embedding: vec,
        embeddingModel: 'face-api-resnet-128d',
        faceCount: 1,
        landmarksDetected: true,
      }),
    ).rejects.toThrowError(/already ended/i);

    await expect(
      issueLivenessChallenge({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        type: 'liveness_recheck',
      }),
    ).rejects.toThrowError(/already ended/i);

    await expect(
      submitLivenessChallenge({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId: openChallenge.challengeId,
        nonce: openChallenge.nonce,
        completedSteps: openChallenge.steps.map((s) => s.kind),
        embedding: vec,
        metrics: {
          blinkCount: 2,
          minEar: 0.15,
          maxYawDelta: 20,
          maxFaceCount: 1,
          clientSource: 'test',
        },
      }),
    ).rejects.toThrowError(/already ended/i);

    await expect(
      startPasskeyRecheck({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        origin: 'http://localhost:3000',
      }),
    ).rejects.toThrowError(/already ended/i);

    await expect(
      finishPasskeyRecheck({
        sessionId: created.id,
        candidateToken: created.candidateToken,
        challengeId: '00000000-0000-0000-0000-000000000000',
        origin: 'http://localhost:3000',
        response: {
          id: 'cred-test-1',
          rawId: 'cred-test-1',
          type: 'public-key',
          clientExtensionResults: {},
          response: {
            authenticatorData: 'AA',
            clientDataJSON: 'AA',
            signature: 'AA',
          },
        },
      }),
    ).rejects.toThrowError(/already ended/i);

    const del = await deleteSessionBiometrics(created.id, {
      candidateToken: created.candidateToken,
    });
    expect(del.deleted).toBe(true);
  });
});
