'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  KeyRound,
  ShieldAlert,
  Trash2,
  UserCheck,
} from 'lucide-react';
import {
  analyzeLandmarks,
  extractFaceEmbeddingFromVideo,
  formatCameraError,
  getFaceApi,
  getFaceLandmarker,
  type FrameVisionState,
} from '@/lib/vision-client';

interface ChallengePayload {
  challengeId: string;
  type: 'liveness_initial' | 'liveness_recheck';
  nonce: string;
  steps: { id: string; kind: string; instruction: string }[];
  expiresAt: string;
}

type StepStage =
  | 'loading'
  | 'consent'
  | 'passkey'
  | 'enroll_face'
  | 'initial_liveness'
  | 'active'
  | 'completed'
  | 'deleted';

export default function CandidateWorkspace({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: sessionId } = use(params);
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [stage, setStage] = useState<StepStage>('loading');
  const [sessionTitle, setSessionTitle] = useState('');
  const [candidateName, setCandidateName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [consentChecked, setConsentChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelsReady, setModelsReady] = useState(false);
  const [visionState, setVisionState] = useState<FrameVisionState>({
    faceCount: 0,
    landmarksDetected: false,
    ear: 0,
    yawOffset: 0,
  });

  const [challenge, setChallenge] = useState<ChallengePayload | null>(null);
  const [completedSteps, setCompletedSteps] = useState<string[]>([]);
  const [blinkCount, setBlinkCount] = useState(0);
  const [minEar, setMinEar] = useState(1);
  const [maxYawDelta, setMaxYawDelta] = useState(0);
  const [maxFaceCount, setMaxFaceCount] = useState(0);
  const eyeClosedRef = useRef(false);
  const baselineYawRef = useRef<number | null>(null);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewReason, setReviewReason] = useState('');

  const [recheckStage, setRecheckStage] = useState<'idle' | 'passkey' | 'liveness'>('idle');
  const [pendingPasskeyChallengeId, setPendingPasskeyChallengeId] = useState<string | null>(null);
  const [rechecksCompleted, setRechecksCompleted] = useState(0);
  const [debugScore, setDebugScore] = useState<{
    cosineSimilarity: number;
    euclideanDistance: number;
    threshold: number;
    matched: boolean;
  } | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const loadSession = useCallback(async () => {
    if (!token) {
      setError('Missing candidate token in URL. Ask your recruiter for the full verification link.');
      setStage('consent');
      return;
    }
    try {
      const res = await fetch(`/api/sessions/${sessionId}?token=${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 410) {
          stopCamera();
          setStage('deleted');
          return;
        }
        throw new Error(data.error ?? 'Unable to load session');
      }
      setSessionTitle(data.session.title);
      setCandidateName(data.session.candidateName);
      if (data.session.status === 'deleted') {
        stopCamera();
        setStage('deleted');
      } else if (data.session.status === 'completed') {
        stopCamera();
        setChallenge(null);
        setRecheckStage('idle');
        setReviewOpen(false);
        setStage('completed');
      } else if (!data.session.consentGivenAt) {
        setStage('consent');
      } else if (!data.session.hasFaceEnrolled) {
        const hasPasskey = (data.timeline as { eventType: string; verdict: string }[]).some(
          (e) => e.eventType === 'passkey_registered' && e.verdict === 'passed',
        );
        setStage(hasPasskey ? 'enroll_face' : 'passkey');
      } else {
        const hasInitial = (data.timeline as { eventType: string; verdict: string }[]).some(
          (e) => e.eventType === 'initial_liveness' && e.verdict === 'passed',
        );
        setStage(hasInitial ? 'active' : 'initial_liveness');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load session');
      setStage('consent');
    }
  }, [sessionId, token, stopCamera]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadSession();
    });
  }, [loadSession]);

  // Poll session status every 3s so the candidate view ends as soon as the recruiter signs the receipt
  useEffect(() => {
    if (!token || stage === 'completed' || stage === 'deleted') return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/sessions/${sessionId}?token=${encodeURIComponent(token)}`);
        if (res.status === 410) {
          stopCamera();
          setStage('deleted');
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (data.session?.status === 'completed') {
          stopCamera();
          setChallenge(null);
          setRecheckStage('idle');
          setReviewOpen(false);
          setStage('completed');
        } else if (data.session?.status === 'deleted') {
          stopCamera();
          setStage('deleted');
        }
      } catch {
        // ignore transient poll error
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [sessionId, token, stage, stopCamera]);

  const startCamera = useCallback(async () => {
    if (streamRef.current) return;
    setCameraError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);

      await Promise.all([getFaceLandmarker(), getFaceApi()]);
      setModelsReady(true);
    } catch (err) {
      setCameraError(formatCameraError(err));
    }
  }, []);

  useEffect(() => {
    if (stage === 'enroll_face' || stage === 'initial_liveness' || stage === 'active') {
      queueMicrotask(() => {
        void startCamera();
      });
    } else if (stage === 'completed' || stage === 'deleted') {
      queueMicrotask(() => {
        stopCamera();
      });
    }
  }, [stage, startCamera, stopCamera]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  useEffect(() => {
    if (!cameraReady || !modelsReady || stage === 'completed' || stage === 'deleted') return;
    let cancelled = false;
    let rafId = 0;
    let lastTimestamp = -1;

    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('INFO: Created TensorFlow Lite')) {
        return;
      }
      originalConsoleError.apply(console, args);
    };

    const tick = async () => {
      if (cancelled) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        try {
          const landmarker = await getFaceLandmarker();
          const nowMs = performance.now();
          if (nowMs > lastTimestamp) {
            lastTimestamp = nowMs;
            const result = landmarker.detectForVideo(video, nowMs);
            const state = analyzeLandmarks(result.faceLandmarks);
            setVisionState(state);

            if (challenge) {
              setMaxFaceCount((prev) => Math.max(prev, state.faceCount));
              if (state.landmarksDetected) {
                setMinEar((prev) => Math.min(prev, state.ear));
                if (state.ear < 0.21) {
                  eyeClosedRef.current = true;
                } else if (eyeClosedRef.current && state.ear > 0.24) {
                  eyeClosedRef.current = false;
                  setBlinkCount((c) => {
                    const next = c + 1;
                    if (next >= 2) {
                      setCompletedSteps((prev) =>
                        prev.includes('blink') ? prev : [...prev, 'blink'],
                      );
                    }
                    return next;
                  });
                }

                if (baselineYawRef.current === null) {
                  baselineYawRef.current = state.yawOffset;
                }
                const delta = Math.abs(state.yawOffset - (baselineYawRef.current ?? 0));
                setMaxYawDelta((prev) => Math.max(prev, Number(delta.toFixed(3))));
                const signedDelta = state.yawOffset - (baselineYawRef.current ?? 0);

                if (signedDelta <= -0.11 || delta >= 0.14) {
                  setCompletedSteps((prev) =>
                    prev.includes('turn_left') ? prev : [...prev, 'turn_left'],
                  );
                }
                if (signedDelta >= 0.11 || delta >= 0.14) {
                  setCompletedSteps((prev) =>
                    prev.includes('turn_right') ? prev : [...prev, 'turn_right'],
                  );
                }
              }
            }
          }
        } catch {
          // ignore transient detection frame errors
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      console.error = originalConsoleError;
    };
  }, [cameraReady, modelsReady, challenge]);

  async function handleConsent() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/consent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateToken: token, accepted: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to record consent');
      setStage('passkey');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Consent failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterPasskey() {
    setBusy(true);
    setError(null);
    try {
      const startRes = await fetch(`/api/sessions/${sessionId}/passkey/register/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateToken: token }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) throw new Error(startData.error ?? 'Unable to start passkey registration');

      const attResp = await startRegistration({ optionsJSON: startData.options });

      const finishRes = await fetch(`/api/sessions/${sessionId}/passkey/register/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken: token,
          challengeId: startData.challengeId,
          response: attResp,
        }),
      });
      const finishData = await finishRes.json();
      if (!finishRes.ok) throw new Error(finishData.error ?? 'Passkey verification failed');

      setStatusNote('Passkey registered and bound to this session.');
      setStage('enroll_face');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passkey registration cancelled or failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrollFace() {
    if (!videoRef.current) return;
    setBusy(true);
    setError(null);
    try {
      const extracted = await extractFaceEmbeddingFromVideo(videoRef.current);
      const res = await fetch(`/api/sessions/${sessionId}/enroll-face`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken: token,
          embedding: extracted.embedding,
          embeddingModel: extracted.model,
          faceCount: extracted.faceCount,
          landmarksDetected: visionState.landmarksDetected,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Face enrollment failed');
      setStatusNote('Face embedding enrolled on-device. Starting initial liveness check.');
      setStage('initial_liveness');
      await beginLivenessChallenge('liveness_initial');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Face enrollment failed');
    } finally {
      setBusy(false);
    }
  }

  async function beginLivenessChallenge(type: 'liveness_initial' | 'liveness_recheck') {
    setError(null);
    setCompletedSteps([]);
    setBlinkCount(0);
    setMinEar(1);
    setMaxYawDelta(0);
    setMaxFaceCount(visionState.faceCount);
    eyeClosedRef.current = false;
    baselineYawRef.current = visionState.yawOffset;

    const res = await fetch(`/api/sessions/${sessionId}/challenge/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidateToken: token, type }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? 'Unable to issue liveness challenge');
      return;
    }
    setChallenge(data);
    if (type === 'liveness_recheck') {
      setRecheckStage('liveness');
    }
  }

  async function handleSubmitLiveness() {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      let embedding: number[] | undefined;
      if (videoRef.current && cameraReady) {
        const extracted = await extractFaceEmbeddingFromVideo(videoRef.current);
        embedding = extracted.embedding;
      }

      const res = await fetch(`/api/sessions/${sessionId}/challenge/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken: token,
          challengeId: challenge.challengeId,
          nonce: challenge.nonce,
          completedSteps,
          passkeyChallengeId:
            challenge.type === 'liveness_recheck' ? pendingPasskeyChallengeId ?? undefined : undefined,
          embedding,
          metrics: {
            blinkCount,
            minEar: Number(minEar.toFixed(3)),
            maxYawDelta: Number((maxYawDelta * 100).toFixed(1)),
            maxFaceCount: Math.max(maxFaceCount, visionState.faceCount),
            clientSource: 'mediapipe-face-landmarker+face-api',
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Challenge submission failed');

      setStatusNote(data.reason);
      setChallenge(null);

      if (challenge.type === 'liveness_initial') {
        setStage('active');
      } else {
        setPendingPasskeyChallengeId(null);
        setRechecksCompleted((n) => n + 1);
        setRecheckStage('idle');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit liveness check');
    } finally {
      setBusy(false);
    }
  }

  async function handlePasskeyRecheck() {
    setBusy(true);
    setError(null);
    try {
      const startRes = await fetch(`/api/sessions/${sessionId}/passkey/recheck/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateToken: token }),
      });
      const startData = await startRes.json();
      if (!startRes.ok) throw new Error(startData.error ?? 'Unable to start passkey re-check');

      const authResp = await startAuthentication({ optionsJSON: startData.options });

      const finishRes = await fetch(`/api/sessions/${sessionId}/passkey/recheck/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken: token,
          challengeId: startData.challengeId,
          response: authResp,
        }),
      });
      const finishData = await finishRes.json();
      if (!finishRes.ok) throw new Error(finishData.error ?? 'Passkey re-check failed');

      setPendingPasskeyChallengeId(finishData.passkeyChallengeId);
      setStatusNote('Passkey verified. Now complete the randomized liveness & face check.');
      await beginLivenessChallenge('liveness_recheck');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Passkey re-check failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDebugSimilarity() {
    if (!videoRef.current) return;
    setError(null);
    try {
      const extracted = await extractFaceEmbeddingFromVideo(videoRef.current);
      const res = await fetch(`/api/sessions/${sessionId}/debug-similarity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken: token,
          embedding: extracted.embedding,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Debug similarity check failed');
      setDebugScore(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compute similarity');
    }
  }

  async function handleHumanReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/human-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken: token,
          challengeId: challenge?.challengeId,
          reason: reviewReason,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Unable to submit human review request');
      setReviewOpen(false);
      setReviewReason('');
      setChallenge(null);
      setRecheckStage('idle');
      setStatusNote('Human review requested. Your recruiter has been notified on the timeline.');
      if (stage === 'initial_liveness' || stage === 'enroll_face') {
        setStage('active');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMyData() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}?token=${encodeURIComponent(token)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to delete biometric data');
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setStage('deleted');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deletion failed');
    } finally {
      setBusy(false);
    }
  }

  if (stage === 'deleted') {
    return (
      <div className="mx-auto max-w-xl rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-3">
        <h1 className="text-lg font-semibold text-slate-900">Biometric Data Deleted</h1>
        <p className="text-sm text-slate-600">
          Your face embedding and passkey credential records for this interview session have been
          permanently deleted from the server.
        </p>
      </div>
    );
  }

  if (stage === 'completed') {
    return (
      <div className="mx-auto max-w-xl space-y-6">
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-emerald-700" aria-hidden="true" />
            <h1 className="text-lg font-semibold text-slate-900">Interview ended</h1>
          </div>
          <p className="text-sm text-slate-600">
            The recruiter has ended <span className="font-medium text-slate-900">{sessionTitle || 'this interview session'}</span>{' '}
            and signed the verification receipt. Camera monitoring has stopped and no further
            checks can be run.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            No video was stored. One 128-d face embedding remains on the server until deleted.
          </span>
          {token && (
            <button
              type="button"
              disabled={busy}
              onClick={handleDeleteMyData}
              className="inline-flex items-center gap-1 font-medium text-rose-700 hover:underline disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete my biometric data
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="space-y-1">
        <p className="font-mono text-xs uppercase tracking-wide text-slate-500">
          Candidate Verification
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          {sessionTitle || 'Interview Verification Session'}
        </h1>
        {candidateName && (
          <p className="text-sm text-slate-600">
            Candidate: <span className="font-medium text-slate-900">{candidateName}</span>
          </p>
        )}
      </section>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {statusNote && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {statusNote}
        </div>
      )}

      {stage === 'consent' && (
        <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-4">
          <h2 className="text-base font-semibold text-slate-900">1. Privacy Notice &amp; Consent</h2>
          <div className="space-y-2 text-sm text-slate-700 leading-relaxed">
            <p>
              StillYou helps confirm that the same live person remains present throughout this
              interview. Before we begin, please review what is processed and stored:
            </p>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                <strong>On your device:</strong> Raw video frames and MediaPipe landmarks stay in
                your browser. No video or photos are recorded or uploaded.
              </li>
              <li>
                <strong>Stored on the StillYou server:</strong> One 128-number face embedding
                vector, your WebAuthn passkey public key, and timestamped pass/review/fail
                timeline events (kept until you click Delete).
              </li>
              <li>
                <strong>Never on a blockchain:</strong> No biometric data is placed on any public
                ledger. You can delete your biometric data at any time.
              </li>
            </ul>
          </div>

          <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 accent-slate-900"
            />
            <span>
              I understand what is stored and consent to on-device face checks and passkey binding
              for this interview.
            </span>
          </label>

          <button
            type="button"
            disabled={!consentChecked || busy || !token}
            onClick={handleConsent}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? 'Recording consent...' : 'Accept and continue'}
          </button>
        </section>
      )}

      {stage === 'passkey' && (
        <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-slate-700" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">2. Register Session Passkey</h2>
          </div>
          <p className="text-sm text-slate-600">
            Bind a WebAuthn passkey (Windows Hello, Touch ID, hardware key, or browser authenticator)
            to this session. You will be asked to tap it again during surprise re-checks.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={handleRegisterPasskey}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? 'Waiting for authenticator...' : 'Register passkey'}
          </button>
        </section>
      )}

      {(stage === 'enroll_face' || stage === 'initial_liveness' || stage === 'active') && (
        <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Camera className="h-5 w-5 text-slate-700" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                {stage === 'enroll_face'
                  ? '3. On-Device Face Enrollment'
                  : stage === 'initial_liveness'
                    ? '4. Randomized Liveness Challenge'
                    : '5. Active Interview & Continuity Monitoring'}
              </h2>
            </div>
            <span className="font-mono text-xs text-slate-600">
              {modelsReady
                ? `Faces: ${visionState.faceCount} · EAR: ${visionState.ear.toFixed(2)} · Yaw: ${visionState.yawOffset.toFixed(2)}`
                : 'Loading on-device vision models...'}
            </span>
          </div>

          {cameraError ? (
            <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 space-y-2">
              <p className="font-medium">Camera unavailable</p>
              <p>{cameraError}</p>
              <button
                type="button"
                onClick={startCamera}
                className="rounded border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                Retry camera
              </button>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
              <video
                ref={videoRef}
                playsInline
                muted
                className="mx-auto aspect-video w-full max-w-md object-cover"
              />
            </div>
          )}

          {stage === 'enroll_face' && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-600">
                Center your face in good lighting with no other people in frame.
              </p>
              <button
                type="button"
                disabled={busy || !cameraReady || !modelsReady || visionState.faceCount !== 1}
                onClick={handleEnrollFace}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busy ? 'Computing 128-d embedding...' : 'Enroll face'}
              </button>
            </div>
          )}

          {challenge && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Complete these steps in order:
                </h3>
                <span className="font-mono text-xs text-slate-500">
                  Expires {new Date(challenge.expiresAt).toLocaleTimeString()}
                </span>
              </div>

              <ol className="space-y-2">
                {challenge.steps.map((step, idx) => {
                  const done = completedSteps.includes(step.kind);
                  return (
                    <li
                      key={step.id}
                      className={`flex items-start gap-2.5 rounded-md border p-3 text-sm ${
                        done
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : 'border-slate-200 bg-white text-slate-800'
                      }`}
                    >
                      <CheckCircle2
                        className={`mt-0.5 h-4 w-4 shrink-0 ${done ? 'text-emerald-700' : 'text-slate-300'}`}
                        aria-hidden="true"
                      />
                      <div className="flex-1 space-y-2">
                        <p>
                          <span className="font-medium">Step {idx + 1}:</span> {step.instruction}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setReviewOpen(true)}
                  className="text-xs font-medium text-slate-600 underline hover:text-slate-900"
                >
                  Cannot complete a gesture? Request human review
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSubmitLiveness}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {busy ? 'Verifying...' : 'Submit verification'}
                </button>
              </div>
            </div>
          )}

          {stage === 'active' && !challenge && recheckStage === 'passkey' && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-slate-800" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Surprise Re-check: Step 1 — Confirm Passkey
                </h3>
              </div>
              <p className="text-sm text-slate-600">
                Every surprise re-check requires a fresh WebAuthn passkey assertion before liveness
                and face continuity can pass.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handlePasskeyRecheck}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busy ? 'Waiting for passkey...' : 'Verify passkey now'}
              </button>
            </div>
          )}

          {stage === 'active' && !challenge && recheckStage === 'idle' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <UserCheck className="h-5 w-5 text-emerald-700" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-medium text-slate-900">
                      Presence verified ({rechecksCompleted} surprise re-check
                      {rechecksCompleted === 1 ? '' : 's'} completed)
                    </p>
                    <p className="text-xs text-slate-600">
                      Keep your camera active during the interview. Surprise re-checks require a
                      fresh passkey assertion, liveness, and face continuity.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setRecheckStage('passkey')}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
                >
                  Run surprise re-check
                </button>
              </div>

              {process.env.NODE_ENV !== 'production' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium text-slate-700">
                      Local Dev Debug: Face Similarity Threshold Tester
                    </span>
                    <button
                      type="button"
                      disabled={!cameraReady || !modelsReady}
                      onClick={handleDebugSimilarity}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                    >
                      Check similarity score
                    </button>
                  </div>
                  {debugScore && (
                    <p className="font-mono text-xs text-slate-700">
                      Cosine: {debugScore.cosineSimilarity} &middot; Distance:{' '}
                      {debugScore.euclideanDistance} &middot; Threshold: {debugScore.threshold}{' '}
                      &middot; Match: {debugScore.matched ? 'YES' : 'NO'}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {reviewOpen && (
            <form
              onSubmit={handleHumanReviewSubmit}
              className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-amber-900">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                <h3 className="text-sm font-semibold">Request Human Review</h3>
              </div>
              <p className="text-xs text-amber-900">
                StillYou never rejects a candidate automatically. Explain why a gesture or camera
                check cannot be completed so the recruiter can review.
              </p>
              <textarea
                required
                minLength={4}
                rows={2}
                value={reviewReason}
                onChange={(e) => setReviewReason(e.target.value)}
                placeholder="e.g., Neck mobility limitation, low-light webcam, or hardware key unavailable"
                className="w-full rounded border border-amber-300 bg-white p-2 text-sm text-slate-900"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                >
                  Submit human review request
                </button>
                <button
                  type="button"
                  onClick={() => setReviewOpen(false)}
                  className="text-xs font-medium text-amber-900 underline"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <ShieldAlert className="h-4 w-4" aria-hidden="true" />
          No video is stored. One 128-d face embedding and timeline events are stored on the server until deleted.
        </span>
        {token && (
          <button
            type="button"
            disabled={busy}
            onClick={handleDeleteMyData}
            className="inline-flex items-center gap-1 font-medium text-rose-700 hover:underline disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Delete my biometric data
          </button>
        )}
      </div>
    </div>
  );
}
