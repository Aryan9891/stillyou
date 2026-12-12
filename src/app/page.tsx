'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { VerificationTimeline, type TimelineItem } from '@/components/VerificationTimeline';

interface ActiveSession {
  id: string;
  title: string;
  recruiterName: string;
  candidateName: string;
  candidateToken: string;
  recruiterSecret: string;
  matchThreshold: number;
}

interface SessionDetail {
  id: string;
  title: string;
  recruiterName: string;
  candidateName: string;
  status: string;
  consentGivenAt: string | null;
  hasFaceEnrolled: boolean;
  embeddingModel: string | null;
  matchThreshold: number;
  createdAt: string;
  endedAt: string | null;
  deletedAt: string | null;
}

interface SignedReceipt {
  id: string;
  sessionId: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  signature: string;
  publicKeyPem: string;
  createdAt: string;
}

export default function RecruiterConsolePage() {
  const [title, setTitle] = useState('Backend Systems Interview');
  const [recruiterName, setRecruiterName] = useState('Priya Sharma');
  const [candidateName, setCandidateName] = useState('Aarav Mehta');
  const [matchThreshold, setMatchThreshold] = useState(0.86);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [active, setActive] = useState<ActiveSession | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [receipt, setReceipt] = useState<SignedReceipt | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const fetchSessionState = useCallback(async (sess: ActiveSession) => {
    try {
      const res = await fetch(`/api/sessions/${sess.id}`, {
        headers: { 'x-recruiter-secret': sess.recruiterSecret },
      });
      if (!res.ok) return;
      const data = await res.json();
      setDetail(data.session);
      setTimeline(data.timeline ?? []);
      if (data.receipt) setReceipt(data.receipt);
    } catch {
      // transient network poll error ignored
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      const saved = sessionStorage.getItem('stillyou_active_session');
      if (saved) {
        try {
          const parsed = JSON.parse(saved) as ActiveSession;
          setActive(parsed);
          void fetchSessionState(parsed);
        } catch {
          sessionStorage.removeItem('stillyou_active_session');
        }
      }
    });
  }, [fetchSessionState]);

  useEffect(() => {
    if (!active) return;
    const interval = setInterval(() => {
      fetchSessionState(active);
    }, 3000);
    return () => clearInterval(interval);
  }, [active, fetchSessionState]);

  async function handleCreateSession(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          recruiterName,
          candidateName,
          matchThreshold: Number(matchThreshold),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to create session');
      }
      setActive(data);
      setReceipt(null);
      sessionStorage.setItem('stillyou_active_session', JSON.stringify(data));
      await fetchSessionState(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create session');
    } finally {
      setCreating(false);
    }
  }

  async function handleFinalize() {
    if (!active) return;
    setFinalizing(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${active.id}/finalize`, {
        method: 'POST',
        headers: { 'x-recruiter-secret': active.recruiterSecret },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to sign receipt');
      setReceipt(data.receipt);
      await fetchSessionState(active);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to finalize session');
    } finally {
      setFinalizing(false);
    }
  }

  async function handleDeleteBiometrics() {
    if (!active) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${active.id}`, {
        method: 'DELETE',
        headers: { 'x-recruiter-secret': active.recruiterSecret },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to delete biometrics');
      await fetchSessionState(active);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete biometrics');
    } finally {
      setDeleting(false);
    }
  }

  const candidatePath = active
    ? `/session/${active.id}?token=${encodeURIComponent(active.candidateToken)}`
    : '';
  const candidateFullUrl =
    typeof window !== 'undefined' && active ? `${window.location.origin}${candidatePath}` : candidatePath;

  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Recruiter Verification Console
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
          Create a remote interview session, share the candidate verification link, and inspect the
          live evidence timeline. StillYou records passkey binding, randomized liveness checks, and
          on-device face continuity—never rejecting a candidate automatically.
        </p>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {!active ? (
        <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">New Interview Session</h2>
          <form onSubmit={handleCreateSession} className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="session-title" className="block text-sm font-medium text-slate-700">
                Interview title
              </label>
              <input
                id="session-title"
                type="text"
                required
                minLength={2}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <div>
              <label htmlFor="recruiter-name" className="block text-sm font-medium text-slate-700">
                Recruiter name
              </label>
              <input
                id="recruiter-name"
                type="text"
                required
                minLength={2}
                value={recruiterName}
                onChange={(e) => setRecruiterName(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <div>
              <label htmlFor="candidate-name" className="block text-sm font-medium text-slate-700">
                Candidate name
              </label>
              <input
                id="candidate-name"
                type="text"
                required
                minLength={2}
                value={candidateName}
                onChange={(e) => setCandidateName(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="match-threshold" className="block text-sm font-medium text-slate-700">
                Cosine similarity threshold ({matchThreshold.toFixed(2)})
              </label>
              <input
                id="match-threshold"
                type="range"
                min={0.75}
                max={0.95}
                step={0.01}
                value={matchThreshold}
                onChange={(e) => setMatchThreshold(Number(e.target.value))}
                className="mt-2 w-full accent-slate-900"
              />
              <p className="mt-1 text-xs text-slate-500">
                Default 0.86 balances lighting/pose changes while catching different-person swaps.
              </p>
            </div>

            <div className="sm:col-span-2 pt-2">
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2 disabled:opacity-50"
              >
                {creating ? 'Creating session...' : 'Create interview session'}
              </button>
            </div>
          </form>
        </section>
      ) : (
        <div className="space-y-6">
          <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold text-slate-900">{active.title}</h2>
                  <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {detail?.status ?? 'created'}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600">
                  Candidate: <span className="font-medium text-slate-900">{active.candidateName}</span>{' '}
                  &middot; Recruiter: <span className="font-medium text-slate-900">{active.recruiterName}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  sessionStorage.removeItem('stillyou_active_session');
                  setActive(null);
                  setDetail(null);
                  setTimeline([]);
                  setReceipt(null);
                }}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
              >
                Start new session
              </button>
            </div>

            <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Candidate Verification Link
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-800">
                  {candidateFullUrl}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(candidateFullUrl);
                    setCopiedLink(true);
                    setTimeout(() => setCopiedLink(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedLink ? 'Copied' : 'Copy link'}
                </button>
                <Link
                  href={candidatePath}
                  target="_blank"
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  Open candidate view
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => fetchSessionState(active)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Refresh timeline
                </button>
                <button
                  type="button"
                  onClick={handleDeleteBiometrics}
                  disabled={deleting || detail?.status === 'deleted'}
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {detail?.status === 'deleted' ? 'Biometrics deleted' : 'Delete biometric data'}
                </button>
              </div>

              <button
                type="button"
                onClick={handleFinalize}
                disabled={finalizing}
                className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {finalizing
                  ? 'Signing receipt...'
                  : receipt
                    ? 'Receipt signed'
                    : 'End session & sign receipt'}
              </button>
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Live Verification Timeline</h2>
              <span className="text-xs text-slate-500">Auto-updates every 3s</span>
            </div>
            <VerificationTimeline events={timeline} />
          </section>

          {receipt && (
            <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Signed Verification Receipt (Ed25519)
                  </h2>
                  <p className="text-xs text-slate-500">
                    SHA-256 Digest: <span className="font-mono">{receipt.payloadHash}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(JSON.stringify(receipt, null, 2));
                      setCopiedReceipt(true);
                      setTimeout(() => setCopiedReceipt(false), 2000);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {copiedReceipt ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedReceipt ? 'Copied JSON' : 'Copy receipt JSON'}
                  </button>
                  <Link
                    href={`/verify`}
                    onClick={() => {
                      sessionStorage.setItem('stillyou_verify_receipt', JSON.stringify(receipt, null, 2));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Verify on public page
                  </Link>
                </div>
              </div>
              <pre className="max-h-64 overflow-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700">
                {JSON.stringify(receipt, null, 2)}
              </pre>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
