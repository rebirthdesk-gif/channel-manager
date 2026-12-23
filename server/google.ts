import { randomBytes } from 'node:crypto';
import { env } from './env.ts';
import { describeError, isRecord } from './json.ts';

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  // Phase 3: lets Channel Manager upload videos you approve. Existing channels must reconnect once to grant it.
  'https://www.googleapis.com/auth/youtube.upload',
  // Google offers no read-only permission for comments; this app only ever reads them.
  'https://www.googleapis.com/auth/youtube.force-ssl',
];
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const redirectUri = `${env.baseUrl}/oauth/callback`;

const pendingStates = new Map<string, number>(); // state -> expiry (ms)

export function authUrl(): string {
  const state = randomBytes(16).toString('hex');
  pendingStates.set(state, Date.now() + 10 * 60_000);
  const params = new URLSearchParams({
    client_id: env.googleClientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    // consent: always return a refresh token. select_account: lets you pick a Brand Account channel.
    prompt: 'consent select_account',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export function consumeState(state: string): boolean {
  const expiry = pendingStates.get(state);
  pendingStates.delete(state);
  return expiry !== undefined && expiry > Date.now();
}

type TokenResponse = { accessToken: string; expiresAt: number; refreshToken: string | null };

export class GoogleAuthError extends Error {
  revoked: boolean;
  constructor(message: string, revoked: boolean) {
    super(message);
    this.revoked = revoked;
  }
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.googleClientId, client_secret: env.googleClientSecret, ...params }),
  });
  const json: unknown = await res.json();
  if (!res.ok || !isRecord(json) || typeof json.access_token !== 'string') {
    const revoked = isRecord(json) && json.error === 'invalid_grant';
    throw new GoogleAuthError(`Google sign-in failed (${res.status}): ${describeError(json)}`, revoked);
  }
  const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : 3600;
  return {
    accessToken: json.access_token,
    expiresAt: Date.now() + (expiresIn - 60) * 1000,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
  };
}

export function exchangeCode(code: string): Promise<TokenResponse> {
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
}

const accessCache = new Map<string, { token: string; expiresAt: number }>(); // keyed by refresh token

export async function accessTokenFor(refreshToken: string): Promise<string> {
  const cached = accessCache.get(refreshToken);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  accessCache.set(refreshToken, { token: fresh.accessToken, expiresAt: fresh.expiresAt });
  return fresh.accessToken;
}

export function cacheAccessToken(refreshToken: string, token: TokenResponse): void {
  accessCache.set(refreshToken, { token: token.accessToken, expiresAt: token.expiresAt });
}
