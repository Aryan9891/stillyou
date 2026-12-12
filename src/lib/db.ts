import fs from 'node:fs';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';

export type SessionStatus = 'created' | 'enrolled' | 'in_progress' | 'completed' | 'deleted';

export type ChallengeType =
  | 'webauthn_reg'
  | 'webauthn_auth'
  | 'liveness_initial'
  | 'liveness_recheck';

export type ChallengeStatus =
  | 'pending'
  | 'passed'
  | 'failed'
  | 'needs_human_review'
  | 'expired';

export type Verdict = 'passed' | 'failed' | 'needs_human_review' | 'info';

export interface SessionRow {
  id: string;
  title: string;
  recruiter_name: string;
  candidate_name: string;
  recruiter_secret_hash: string;
  candidate_token: string;
  status: SessionStatus;
  consent_given_at: string | null;
  face_embedding: string | null;
  embedding_model: string | null;
  match_threshold: number;
  created_at: string;
  ended_at: string | null;
  deleted_at: string | null;
}

export interface WebAuthnCredentialRow {
  id: string;
  session_id: string;
  public_key: string;
  counter: number;
  transports: string | null;
  created_at: string;
}

export interface ChallengeRow {
  id: string;
  session_id: string;
  type: ChallengeType;
  nonce: string;
  steps_json: string;
  expected_code: string | null;
  expires_at: string;
  used_at: string | null;
  status: ChallengeStatus;
  created_at: string;
}

export interface TimelineEventRow {
  id: string;
  session_id: string;
  challenge_id: string | null;
  event_type: string;
  verdict: Verdict;
  reason: string;
  evidence_json: string | null;
  created_at: string;
}

export interface ReceiptRow {
  id: string;
  session_id: string;
  payload_json: string;
  payload_hash: string;
  signature: string;
  public_key_pem: string;
  created_at: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  recruiter_name TEXT NOT NULL,
  candidate_name TEXT NOT NULL,
  recruiter_secret_hash TEXT NOT NULL,
  candidate_token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'created',
  consent_given_at TEXT,
  face_embedding TEXT,
  embedding_model TEXT,
  match_threshold REAL NOT NULL DEFAULT 0.86,
  created_at TEXT NOT NULL,
  ended_at TEXT,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  type TEXT NOT NULL,
  nonce TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  expected_code TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS timeline_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  challenge_id TEXT,
  event_type TEXT NOT NULL,
  verdict TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  public_key_pem TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_timeline_session ON timeline_events(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_challenges_session ON challenges(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_creds_session ON webauthn_credentials(session_id);
`;

let clientInstance: Client | null = null;
let currentUrl: string | null = null;
let schemaReadyPromise: Promise<void> | null = null;

function resolveDbConfig(customUrl?: string): { url: string; authToken?: string } {
  const isProd = process.env.NODE_ENV === 'production';
  const envUrl = customUrl ?? process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;

  if (isProd) {
    if (!envUrl || !authToken) {
      throw new Error(
        'Database configuration error: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set in production.',
      );
    }
    return { url: envUrl, authToken };
  }

  const devUrl = envUrl ?? 'file:.data/stillyou.db';
  if (devUrl.startsWith('file:') && devUrl !== 'file::memory:') {
    const filePath = devUrl.slice('file:'.length);
    const dir = path.dirname(path.resolve(process.cwd(), filePath));
    if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
    }
  }
  return { url: devUrl, authToken };
}

export async function getDb(customUrl?: string): Promise<Client> {
  const { url, authToken } = resolveDbConfig(customUrl);
  if (!clientInstance || currentUrl !== url) {
    clientInstance = createClient({ url, authToken });
    currentUrl = url;
    schemaReadyPromise = (async () => {
      await clientInstance!.execute('PRAGMA foreign_keys = ON;');
      await clientInstance!.executeMultiple(SCHEMA_SQL);
    })();
  }
  await schemaReadyPromise;
  return clientInstance;
}

export function resetDbForTests(): void {
  if (clientInstance) {
    try {
      clientInstance.close();
    } catch {
      // ignore close errors during test teardown
    }
  }
  clientInstance = null;
  currentUrl = null;
  schemaReadyPromise = null;
}
