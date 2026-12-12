export default function ThreatModelPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Threat Model &amp; Privacy Architecture
        </h1>
        <p className="text-sm leading-relaxed text-slate-600">
          StillYou is not a magic deepfake detector. It raises the cost of impersonation during
          remote interviews and records auditable evidence, while keeping raw video on the
          candidate&apos;s device.
        </p>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          What StillYou Catches
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-sm text-slate-700">
          <li>
            <strong>Printed photos &amp; static screens:</strong> MediaPipe Face Landmarker measures
            Eye Aspect Ratio (EAR) blink dynamics and nose-to-cheek yaw changes across randomized
            prompts.
          </li>
          <li>
            <strong>Mid-interview person swap:</strong> Surprise re-checks require a fresh WebAuthn
            passkey assertion and compare a fresh 128-d face embedding against the server-stored
            enrolled embedding.
          </li>
          <li>
            <strong>Multi-person coaching in frame:</strong> Face Landmarker tracks up to 2 faces and
            flags multi-face frames for human review.
          </li>
          <li>
            <strong>Receipt tampering:</strong> Public verification on <code className="font-mono">/verify</code> checks
            the Ed25519 signature against the server&apos;s own public key, rejecting edited or
            re-signed receipts.
          </li>
        </ul>
      </section>

      <section className="rounded-lg border border-amber-200 bg-amber-50 p-6 space-y-3">
        <h2 className="text-base font-semibold text-amber-950">
          What May Get Through (Honest Limitations)
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-sm text-amber-950">
          <li>
            <strong>Untrusted client boundary:</strong> Because face landmarks and embeddings are
            computed in the browser, the server treats client-reported metrics and embeddings as{' '}
            <em>untrusted assertions</em>. A modified browser or DevTools script can spoof JSON
            payloads.
          </li>
          <li>
            <strong>Pre-recorded video replay &amp; virtual cameras:</strong> Tools like OBS Virtual
            Camera can feed synthetic or pre-recorded video into <code className="font-mono">getUserMedia</code>;
            if a clip happens to include blinks or head turns, gesture checks alone will not stop it.
          </li>
          <li>
            <strong>Real-time deepfake / face-swap filters:</strong> Low-latency GPU face-swap
            overlays can preserve blink and head-turn motion while altering identity.
          </li>
        </ul>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          Privacy by Design: What Is Stored on the Server
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 text-sm">
          <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-1.5">
            <h3 className="font-medium text-slate-900">Stored on the Server</h3>
            <ul className="list-disc pl-4 space-y-1 text-slate-700">
              <li>One normalized 128-float face embedding vector (for the session, until deleted)</li>
              <li>WebAuthn credential ID &amp; public key</li>
              <li>Timestamped timeline verdicts &amp; reasons</li>
              <li>Ed25519 signed receipt (contains no biometrics)</li>
            </ul>
          </div>
          <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-1.5">
            <h3 className="font-medium text-slate-900">Never Stored</h3>
            <ul className="list-disc pl-4 space-y-1 text-slate-700">
              <li>Raw webcam video or audio</li>
              <li>Enrollment or re-check photographs</li>
              <li>Biometric data on any blockchain</li>
              <li>Face embeddings after clicking Delete</li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
