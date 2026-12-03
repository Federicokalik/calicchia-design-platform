import { SignJWT } from 'jose';

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET env var is required');
  return new TextEncoder().encode(secret);
}

// JWT admin solo per le chiamate interne (gateway MCP in-process, test,
// script), in Authorization: Bearer. Il browser usa la sessione di Better Auth
// (lib/auth/better-auth.ts); il login non emette più JWT.
const JWT_EXPIRES_IN = '12h';

export async function signToken(payload: {
  sub: string;
  email: string;
  role: string;
  last_activity?: number;
  /** Original authentication time; preserved across token re-signs. */
  auth_at?: number;
}) {
  return new SignJWT({
    sub: payload.sub,
    email: payload.email,
    role: payload.role,
    last_activity: Date.now(),
    auth_at: payload.auth_at ?? Date.now(),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(JWT_EXPIRES_IN)
    .sign(getJwtSecret());
}
