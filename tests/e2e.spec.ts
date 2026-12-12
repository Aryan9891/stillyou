import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const FACE_Y4M = path.resolve(__dirname, 'fixtures', 'face.y4m');

test('no face in camera cannot pass enrollment (UI disabled and server rejects)', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['camera']);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Create interview session' }).click();
  const candidateHref = await page
    .getByRole('link', { name: /Open candidate view/i })
    .getAttribute('href');
  expect(candidateHref).toBeTruthy();

  await page.goto(candidateHref!);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await page.getByRole('button', { name: 'Register passkey' }).click();

  await expect(page.getByText('3. On-Device Face Enrollment')).toBeVisible({ timeout: 15_000 });
  // Default fake camera has no face -> Enroll face button must remain disabled
  await expect(page.getByText(/Faces: 0/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Enroll face' })).toBeDisabled();

  // Direct API call with faceCount=0 must also be rejected
  const url = new URL(page.url());
  const sessionId = url.pathname.split('/').pop()!;
  const token = url.searchParams.get('token')!;
  const res = await page.request.post(`/api/sessions/${sessionId}/enroll-face`, {
    data: {
      candidateToken: token,
      embedding: Array.from({ length: 128 }, () => 0.1),
      embeddingModel: 'test',
      faceCount: 0,
      landmarksDetected: false,
    },
  });
  expect(res.status()).toBe(400);
});

test('real face video enrolls via MediaPipe + face-api, completes flow, and verifies receipt', async () => {
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${FACE_Y4M}`,
    ],
  });

  try {
    const context = await browser.newContext();
    await context.grantPermissions(['camera']);

    const page = await context.newPage();
    await page.goto('http://localhost:3105/');
    await expect(page.getByRole('heading', { name: 'Recruiter Verification Console' })).toBeVisible();
    await page.getByRole('button', { name: 'Create interview session' }).click();

    const candidateHref = await page
      .getByRole('link', { name: /Open candidate view/i })
      .getAttribute('href');
    expect(candidateHref).toBeTruthy();

    const candidatePage = await context.newPage();
    const candidateCdp = await context.newCDPSession(candidatePage);
    await candidateCdp.send('WebAuthn.enable');
    await candidateCdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    await candidatePage.goto(`http://localhost:3105${candidateHref!}`);
    await candidatePage.getByRole('checkbox').check();
    await candidatePage.getByRole('button', { name: 'Accept and continue' }).click();
    await candidatePage.getByRole('button', { name: 'Register passkey' }).click();

    // Real MediaPipe detects 1 face from face.y4m and enables Enroll face
    await expect(candidatePage.getByText('3. On-Device Face Enrollment')).toBeVisible({
      timeout: 15_000,
    });
    await expect(candidatePage.getByText(/Faces: 1/)).toBeVisible({ timeout: 25_000 });
    const enrollBtn = candidatePage.getByRole('button', { name: 'Enroll face' });
    await expect(enrollBtn).toBeEnabled({ timeout: 10_000 });
    await enrollBtn.click();

    // Real face-api 128-d embedding enrolled -> advances to randomized liveness challenge
    await expect(candidatePage.getByText('4. Randomized Liveness Challenge')).toBeVisible({
      timeout: 20_000,
    });

    // Use accessible human-review fallback (no gesture spoofing)
    await candidatePage.getByRole('button', { name: /Request human review/i }).click();
    await candidatePage
      .getByPlaceholder(/Neck mobility limitation/i)
      .fill('Headless test camera cannot perform 3D head turn');
    await candidatePage.getByRole('button', { name: 'Submit human review request' }).click();
    await expect(candidatePage.getByText('5. Active Interview & Continuity Monitoring')).toBeVisible();

    // Recruiter sees real face_enrolled + human_review_requested on timeline, signs receipt
    await page.bringToFront();
    await page.getByRole('button', { name: 'Refresh timeline' }).click();
    await expect(page.getByText(/Enrolled 128-d face embedding/i)).toBeVisible();
    await expect(page.getByText(/Candidate requested human review/i)).toBeVisible();

    await page.getByRole('button', { name: 'End session & sign receipt' }).click();
    await expect(page.getByText('Signed Verification Receipt (Ed25519)')).toBeVisible();

    // Candidate page polls and transitions to Interview ended, persists on reload, and keeps Delete button
    await candidatePage.bringToFront();
    await expect(candidatePage.getByRole('heading', { name: 'Interview ended' })).toBeVisible({
      timeout: 10_000,
    });
    await expect(candidatePage.getByRole('button', { name: /Delete my biometric data/i })).toBeVisible();
    await candidatePage.reload();
    await expect(candidatePage.getByRole('heading', { name: 'Interview ended' })).toBeVisible();

    await page.bringToFront();
    await page.getByRole('link', { name: 'Verify on public page' }).click();
    await expect(page.getByRole('heading', { name: 'Receipt Verified' })).toBeVisible();

    // Tamper test fails against server's own public key
    await page.getByRole('button', { name: 'Tamper test: edit 1 field' }).click();
    await expect(page.getByRole('heading', { name: 'Receipt Verification Failed' })).toBeVisible();
  } finally {
    await browser.close();
  }
});
