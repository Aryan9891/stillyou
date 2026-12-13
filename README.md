# StillYou

**Continuous candidate presence and passkey continuity for remote interviews.**

**Live App:** https://stillyou-chi.vercel.app  
**Source Code:** https://github.com/Aryan9891/stillyou

StillYou answers one specific question for remote hiring: **is the person in this interview the same live person who enrolled, all the way through?**


It is **not** a magic deepfake detector. Instead, it raises the cost of impersonation, binds the session to a hardware/platform passkey, runs randomized liveness and face-continuity checks, and records cryptographically signed evidence on a live recruiter timeline.

---

## Why StillYou Is Better Than Black-Box "AI Detectors"

| Aspect | Black-Box "Deepfake Score" Tools | StillYou |
| :--- | :--- | :--- |
| **Output** | Opaque probability score (`87% fake`) with no context | **Evidence-first timeline**: every event records which check ran, exact metrics (EAR, yaw delta, cosine similarity, WebAuthn counter), and a plain-English reason |
| **Rejection Policy** | Automated false positives can lock out real candidates | **Never auto-rejects**: candidates who cannot complete a gesture (accessibility, lighting, hardware) can request **Human Review** at any time |
| **Video Privacy** | Often uploads raw video/audio streams to third-party servers | **Raw video stays on-device**: MediaPipe & Face-API run locally in the browser; only a 128-float face embedding is stored on the server for the session (with 1-click Delete) |
| **Cryptographic Continuity** | Relies only on pixels | Combines **on-device face continuity** with **WebAuthn passkey re-assertions** on every surprise re-check |
| **Auditability** | Proprietary dashboard logs | **Ed25519-signed receipt** verifiable on `/verify` against the server's own public key |
| **Threat Model** | Claims 99.9% detection | **Honest threat model** (`/threat-model`): explicitly documents what is caught and what may get through (e.g., virtual cameras, modified browsers) |

---

## Screenshots (Live Site)

### Recruiter Console & Live Evidence Timeline
![Recruiter Console Home](devfolio-media/cover-01-recruiter-home.png)
![Recruiter Session and Timeline](devfolio-media/cover-02-recruiter-session-timeline.png)

### Candidate Consent & Passkey Registration
![Candidate Privacy Notice and Consent](devfolio-media/shot-03-candidate-consent.png)
![Candidate Passkey Registration](devfolio-media/extra-04-candidate-passkey-step.png)

### Public Receipt Verification & Tamper Detection
![Receipt Verified](devfolio-media/cover-03-verify-receipt.png)
![Edited Receipt Failing Verification](devfolio-media/shot-01-edited-receipt-failed.png)

### Biometric Deletion & Threat Model
![Recruiter Console Deleted Biometrics](devfolio-media/shot-04-recruiter-deleted.png)
![Threat Model and Privacy Architecture](devfolio-media/shot-02-threat-model.png)

---

## System Architecture

```mermaid
flowchart LR
    subgraph Browser["Candidate Browser (On-Device Vision)"]
        CAM["Webcam Stream (getUserMedia)"] --> MP["MediaPipe Face Landmarker (EAR, Yaw, Face Count)"]
        CAM --> FA["face-api ResNet (128-d L2-Normalized Embedding)"]
        PK["WebAuthn Authenticator (Touch ID / Windows Hello / Passkey)"]
    end

    subgraph Server["Next.js App Router API (Vercel)"]
        API["Session & Challenge API (Zod Validated)"]
        SIGN["Ed25519 Receipt Signer & Verifier"]
    end

    subgraph DB["Turso (libSQL)"]
        T1["sessions / webauthn_credentials"]
        T2["challenges (Atomic Single-Use)"]
        T3["timeline_events / receipts"]
    end

    subgraph Recruiter["Recruiter & Public Verifier"]
        RC["Recruiter Console (Live Timeline)"]
        PV["Public Verifier (/verify)"]
    end

    MP -->|"Liveness metrics (no video)"| API
    FA -->|"128-float vector (no video)"| API
    PK <-->|"FIDO2 / WebAuthn assertion"| API
    API <-->|"Atomic SQL queries"| DB
    API --> SIGN
    RC <-->|"3s live poll + finalize"| API
    PV -->|"Verify against server public key"| SIGN
```

---

## End-to-End Verification Flow

```mermaid
sequenceDiagram
    actor R as Recruiter
    participant S as StillYou Server & Turso
    actor C as Candidate (Browser)
    participant V as Public Verifier (/verify)

    R->>S: Create interview session
    S-->>R: Candidate link + Recruiter secret
    R->>C: Share candidate link

    C->>S: Review privacy disclosure & record consent
    C->>S: Register WebAuthn passkey (SimpleWebAuthn)
    Note over C: Browser extracts 128-d embedding locally (no video uploaded)
    C->>S: Enroll 128-d face embedding (stored on server until deleted)

    S-->>C: Issue randomized, expiring, single-use liveness challenge
    C->>S: Submit EAR blink + yaw metrics + face embedding
    S-->>R: Timeline updates (Passed / Failed / Needs Human Review)

    rect rgb(245, 247, 250)
        Note over C,S: Surprise Re-check (Enforced Atomically)
        C->>S: Fresh WebAuthn passkey assertion (consumed once)
        S-->>C: Issue liveness_recheck challenge
        C->>S: Submit liveness metrics + fresh 128-d embedding + passkeyChallengeId
        S-->>R: Timeline records passkey + face continuity verdict
    end

    R->>S: End session & sign receipt (Ed25519)
    S-->>C: Candidate polls -> "Interview ended", camera & detection stop
    R->>V: Verify receipt JSON (checked against server public key)
```

---

## Surprise Re-check & Atomic Challenge Enforcement

Every challenge is single-use and time-bounded. The server claims challenges atomically (`UPDATE challenges SET used_at = ? WHERE id = ? AND used_at IS NULL`) and rejects re-checks that lack a fresh, unconsumed WebAuthn assertion.

```mermaid
flowchart TD
    A["Candidate starts Surprise Re-check"] --> B["WebAuthn Passkey Assertion"]
    B -->|Valid and unused| C["Server marks webauthn_auth = passed"]
    B -->|Wrong passkey or expired| F1["Log Failed + Reject"]
    C --> D["Issue liveness_recheck with nonce and TTL"]
    D --> E["Candidate performs gestures + extracts 128-d embedding"]
    E --> G{"Atomic claim: used_at IS NULL AND passkeyChallengeId unconsumed?"}
    G -->|No: replayed or missing passkey| F2["Log Failed + Reject 400"]
    G -->|Yes| H{"Face Count == 1 AND Cosine >= Threshold?"}
    H -->|Multi-face| R1["Log: Needs Human Review"]
    H -->|Mismatch| F3["Log: Failed - Face continuity mismatch"]
    H -->|Match + Gestures OK| P1["Log: Passed"]
```

---

## Data Model (Turso / libSQL)

```mermaid
erDiagram
    SESSIONS ||--o{ WEBAUTHN_CREDENTIALS : "binds"
    SESSIONS ||--o{ CHALLENGES : "issues"
    SESSIONS ||--o{ TIMELINE_EVENTS : "records"
    SESSIONS ||--o| RECEIPTS : "signs"

    SESSIONS {
        text id PK
        text title
        text recruiter_name
        text candidate_name
        text recruiter_secret_hash
        text candidate_token UK
        text status
        text consent_given_at
        text face_embedding
        real match_threshold
        text created_at
        text ended_at
        text deleted_at
    }
    WEBAUTHN_CREDENTIALS {
        text id PK
        text session_id FK
        text public_key
        int counter
    }
    CHALLENGES {
        text id PK
        text session_id FK
        text type
        text nonce
        text expires_at
        text used_at
        text status
    }
    TIMELINE_EVENTS {
        text id PK
        text session_id FK
        text event_type
        text verdict
        text reason
        text evidence_json
    }
    RECEIPTS {
        text id PK
        text session_id FK
        text payload_json
        text payload_hash
        text signature
    }
```

---

## Privacy & Threat Model Summary

- **What is stored on the server**: One L2-normalized 128-float face embedding (for the session, until deleted), WebAuthn credential ID & public key, timeline events, and the non-biometric signed receipt.
- **What is never stored**: Raw webcam video, audio, or photographs. Nothing biometric is ever placed on a blockchain.
- **Deletion**: Both recruiter and candidate have a **Delete biometric data** button that clears `face_embedding` and deletes `webauthn_credentials`.
- **What StillYou catches**: Static photos/screens (via EAR blink & yaw dynamics), mid-interview person swaps (via 128-d cosine similarity + fresh passkey assertion), multi-person framing, and receipt tampering.
- **What may get through**: Virtual cameras (e.g., OBS), real-time deepfake overlays, pre-recorded clips that happen to match gestures, or a modified browser spoofing client-side metrics. Client-reported metrics are explicitly treated as untrusted assertions.

---

## Tech Stack

- **Framework**: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4
- **Database**: Turso / libSQL (`@libsql/client`)
- **Passkeys**: `@simplewebauthn/server` & `@simplewebauthn/browser` (MIT)
- **On-Device Vision**: `@mediapipe/tasks-vision` Face Landmarker (Apache-2.0) + `@vladmandic/face-api` 128-d ResNet descriptor (MIT), served locally from `public/models/` and `public/wasm/`
- **Signing & Validation**: Node `node:crypto` Ed25519 + SHA-256 canonical JSON, `zod`
- **Testing**: Vitest (unit & security invariants) + Playwright (E2E with `--use-file-for-fake-video-capture` & CDP WebAuthn virtual authenticator)


---

## Local Development & Testing

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. In non-production (`NODE_ENV=development`), a local-only **Face Similarity Threshold Tester** is available in the candidate active view to test cosine similarity and Euclidean distance between two real people. It is disabled (`404`) in production.

### Run All Checks

```bash
npm test          # Vitest unit & security tests
npx tsc --noEmit  # TypeScript check
npm run lint      # ESLint
npm run build     # Next.js production build
npm run test:e2e  # Playwright E2E (no-face rejection + real face.y4m + virtual authenticator)
```

---


## Vercel + Turso Production Deployment

In production (`NODE_ENV=production`), the app fails fast if any required database, signing, or WebAuthn environment variable is missing.

Required Vercel Production Environment Variables:

- `TURSO_DATABASE_URL` (`libsql://...`)
- `TURSO_AUTH_TOKEN`
- `STILLYOU_SIGNING_PRIVATE_KEY` (Ed25519 PKCS#8 PEM)
- `STILLYOU_SIGNING_PUBLIC_KEY` (Ed25519 SPKI PEM)
- `NEXT_PUBLIC_APP_URL` (stable `https://...` production URL, no trailing slash)
- `WEBAUTHN_RP_ID` (domain only, no `https://`)

Deploy with:

```bash
vercel deploy --prod --yes
```
