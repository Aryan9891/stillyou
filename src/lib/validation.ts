import { z } from 'zod';

export const createSessionSchema = z.object({
  title: z.string().trim().min(2).max(120),
  recruiterName: z.string().trim().min(2).max(80),
  candidateName: z.string().trim().min(2).max(80),
  matchThreshold: z.number().min(0.5).max(0.99).optional(),
});

export const consentSchema = z.object({
  candidateToken: z.string().min(10),
  accepted: z.literal(true),
});

export const enrollFaceSchema = z.object({
  candidateToken: z.string().min(10),
  embedding: z.array(z.number().finite()).length(128),
  embeddingModel: z.string().trim().min(2).max(80),
  faceCount: z.number().int().min(1).max(10),
  landmarksDetected: z.boolean(),
});

export const issueChallengeSchema = z.object({
  candidateToken: z.string().min(10),
  type: z.enum(['liveness_initial', 'liveness_recheck']),
});

export const submitLivenessSchema = z.object({
  candidateToken: z.string().min(10),
  challengeId: z.string().uuid(),
  nonce: z.string().min(8),
  completedSteps: z.array(z.string()).min(1).max(6),
  passkeyChallengeId: z.string().uuid().optional(),
  embedding: z.array(z.number().finite()).length(128).optional(),
  metrics: z.object({
    blinkCount: z.number().int().min(0).max(50),
    minEar: z.number().min(0).max(1),
    maxYawDelta: z.number().min(0).max(180),
    maxFaceCount: z.number().int().min(0).max(10),
    clientSource: z.string().trim().min(2).max(60),
  }),
});

export const humanReviewSchema = z.object({
  candidateToken: z.string().min(10),
  challengeId: z.string().uuid().optional(),
  reason: z.string().trim().min(4).max(300),
});

export const verifyReceiptSchema = z.object({
  receipt: z.object({
    id: z.string().min(1),
    sessionId: z.string().min(1),
    payload: z.record(z.string(), z.unknown()),
    payloadHash: z.string().min(16),
    signature: z.string().min(16),
    publicKeyPem: z.string().optional(),
  }),
});
