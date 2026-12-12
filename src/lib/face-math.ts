export const DEFAULT_SIMILARITY_THRESHOLD = 0.86;
export const DEFAULT_DISTANCE_THRESHOLD = 0.52;
export const EMBEDDING_DIMENSION = 128;

export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec.slice();
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) {
    throw new Error(`Embedding dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) {
    throw new Error(`Embedding dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function evaluateFaceMatch(
  enrolled: number[],
  probe: number[],
  similarityThreshold = DEFAULT_SIMILARITY_THRESHOLD,
): {
  matched: boolean;
  cosineSimilarity: number;
  euclideanDistance: number;
  threshold: number;
} {
  const sim = cosineSimilarity(enrolled, probe);
  const dist = euclideanDistance(enrolled, probe);
  return {
    matched: sim >= similarityThreshold,
    cosineSimilarity: Number(sim.toFixed(4)),
    euclideanDistance: Number(dist.toFixed(4)),
    threshold: similarityThreshold,
  };
}

export type LivenessStepKind = 'turn_left' | 'turn_right' | 'blink';

export interface LivenessStep {
  id: string;
  kind: LivenessStepKind;
  instruction: string;
}

export function generateRandomChallengeSteps(
  rng: () => number = Math.random,
): { steps: LivenessStep[] } {
  const turnKind: LivenessStepKind = rng() < 0.5 ? 'turn_left' : 'turn_right';
  const pool: LivenessStep[] = [
    {
      id: turnKind,
      kind: turnKind,
      instruction:
        turnKind === 'turn_left'
          ? 'Turn your head slightly to the left, then look back at the camera.'
          : 'Turn your head slightly to the right, then look back at the camera.',
    },
    {
      id: 'blink',
      kind: 'blink',
      instruction: 'Blink naturally twice while facing the camera.',
    },
  ];

  // Fisher-Yates shuffle
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  return { steps: pool };
}
