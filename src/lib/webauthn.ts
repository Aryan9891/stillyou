import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';

export function getRpConfig(requestOrigin?: string | null): {
  rpID: string;
  origin: string;
  rpName: string;
} {
  const configuredOrigin =
    process.env.NEXT_PUBLIC_APP_URL ?? requestOrigin ?? 'http://localhost:3000';
  if (process.env.NODE_ENV === 'production' && !process.env.NEXT_PUBLIC_APP_URL) {
    throw new Error(
      'WebAuthn configuration error: NEXT_PUBLIC_APP_URL must be set to the stable production HTTPS origin.',
    );
  }
  const url = new URL(configuredOrigin);
  const rpIdRaw = process.env.WEBAUTHN_RP_ID ?? url.hostname;
  const rpID = rpIdRaw.replace(/^https?:\/\//, '').split('/')[0];
  return {
    rpID,
    origin: url.origin,
    rpName: 'StillYou Interview Verification',
  };
}

export async function createPasskeyRegistrationOptions(params: {
  sessionId: string;
  candidateName: string;
  origin?: string | null;
}) {
  const { rpID, rpName } = getRpConfig(params.origin);
  return generateRegistrationOptions({
    rpName,
    rpID,
    userName: `${params.candidateName.toLowerCase().replace(/\s+/g, '.')}@stillyou.local`,
    userDisplayName: params.candidateName,
    attestationType: 'none',
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'preferred',
    },
    timeout: 120_000,
  });
}

export async function verifyPasskeyRegistration(params: {
  response: RegistrationResponseJSON;
  expectedChallenge: string;
  origin?: string | null;
}) {
  const { rpID, origin } = getRpConfig(params.origin);
  return verifyRegistrationResponse({
    response: params.response,
    expectedChallenge: params.expectedChallenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: false,
  });
}

export async function createPasskeyAuthenticationOptions(params: {
  allowCredentialIds: { id: string; transports?: AuthenticatorTransport[] }[];
  origin?: string | null;
}) {
  const { rpID } = getRpConfig(params.origin);
  return generateAuthenticationOptions({
    rpID,
    allowCredentials: params.allowCredentialIds,
    userVerification: 'preferred',
    timeout: 120_000,
  });
}

export async function verifyPasskeyAuthentication(params: {
  response: AuthenticationResponseJSON;
  expectedChallenge: string;
  credentialPublicKey: Uint8Array<ArrayBuffer>;
  credentialId: string;
  counter: number;
  transports?: AuthenticatorTransport[];
  origin?: string | null;
}) {
  const { rpID, origin } = getRpConfig(params.origin);
  return verifyAuthenticationResponse({
    response: params.response,
    expectedChallenge: params.expectedChallenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    credential: {
      id: params.credentialId,
      publicKey: params.credentialPublicKey,
      counter: params.counter,
      transports: params.transports,
    },
    requireUserVerification: false,
  });
}
