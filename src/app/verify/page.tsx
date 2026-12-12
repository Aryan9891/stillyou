'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, FileWarning, XCircle } from 'lucide-react';
import { VerificationTimeline, type TimelineItem } from '@/components/VerificationTimeline';

interface VerifyResponse {
  verified: boolean;
  signatureValid: boolean;
  hashMatches: boolean;
  computedHash: string;
  claimedHash: string;
  reason: string;
}

export default function VerifyReceiptPage() {
  const [rawJson, setRawJson] = useState('');
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [parsedTimeline, setParsedTimeline] = useState<TimelineItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  async function runVerify(jsonText: string) {
    setError(null);
    setResult(null);
    setParsedTimeline([]);
    setVerifying(true);
    try {
      const receipt = JSON.parse(jsonText);
      const res = await fetch('/api/receipts/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ receipt }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Receipt verification request failed');
      }
      setResult(data);
      const tl = receipt?.payload?.timeline;
      if (Array.isArray(tl)) {
        setParsedTimeline(
          tl.map((item: Record<string, unknown>) => ({
            id: String(item.id ?? Math.random()),
            challengeId: null,
            eventType: String(item.eventType ?? 'event'),
            verdict: (item.verdict as TimelineItem['verdict']) ?? 'info',
            reason: String(item.reason ?? ''),
            evidence: null,
            createdAt: String(item.createdAt ?? new Date().toISOString()),
          })),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid receipt JSON');
    } finally {
      setVerifying(false);
    }
  }

  useEffect(() => {
    queueMicrotask(() => {
      const saved = sessionStorage.getItem('stillyou_verify_receipt');
      if (saved) {
        setRawJson(saved);
        void runVerify(saved);
      }
    });
  }, []);

  function handleTamperTest() {
    try {
      const obj = JSON.parse(rawJson);
      if (obj && obj.payload && typeof obj.payload === 'object') {
        obj.payload.overallOutcome = 'verified';
        obj.payload.candidateName = `${obj.payload.candidateName ?? 'Candidate'} (Edited)`;
        const edited = JSON.stringify(obj, null, 2);
        setRawJson(edited);
        runVerify(edited);
      }
    } catch {
      setError('Paste a valid receipt JSON before running the tamper test.');
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Public Receipt Verifier
        </h1>
        <p className="max-w-2xl text-sm text-slate-600">
          Paste any StillYou verification receipt below to check its Ed25519 signature and SHA-256
          payload digest. Editing even a single character in the receipt will cause verification to
          fail.
        </p>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <label htmlFor="receipt-json" className="block text-sm font-medium text-slate-700">
          Signed Receipt JSON
        </label>
        <textarea
          id="receipt-json"
          rows={10}
          value={rawJson}
          onChange={(e) => setRawJson(e.target.value)}
          placeholder='{"id": "...", "sessionId": "...", "payload": {...}, "payloadHash": "...", "signature": "...", "publicKeyPem": "..."}'
          className="w-full rounded-md border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
        />

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={verifying || !rawJson.trim()}
            onClick={() => runVerify(rawJson)}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {verifying ? 'Verifying...' : 'Verify receipt'}
          </button>
          <button
            type="button"
            disabled={!rawJson.trim()}
            onClick={handleTamperTest}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <FileWarning className="h-4 w-4 text-amber-700" aria-hidden="true" />
            Tamper test: edit 1 field
          </button>
        </div>
      </section>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {result && (
        <section
          aria-live="polite"
          className={`rounded-lg border p-6 space-y-3 ${
            result.verified
              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
              : 'border-rose-200 bg-rose-50 text-rose-950'
          }`}
        >
          <div className="flex items-center gap-2">
            {result.verified ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-700" aria-hidden="true" />
            ) : (
              <XCircle className="h-5 w-5 text-rose-700" aria-hidden="true" />
            )}
            <h2 className="text-base font-semibold">
              {result.verified ? 'Receipt Verified' : 'Receipt Verification Failed'}
            </h2>
          </div>
          <p className="text-sm">{result.reason}</p>
          <dl className="grid gap-2 pt-2 font-mono text-xs sm:grid-cols-2">
            <div>
              <dt className="text-slate-600">Computed SHA-256</dt>
              <dd className="break-all">{result.computedHash}</dd>
            </div>
            <div>
              <dt className="text-slate-600">Claimed SHA-256</dt>
              <dd className="break-all">{result.claimedHash}</dd>
            </div>
          </dl>
        </section>
      )}

      {parsedTimeline.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Receipt Timeline</h2>
          <VerificationTimeline events={parsedTimeline} />
        </section>
      )}
    </div>
  );
}
