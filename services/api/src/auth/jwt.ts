import { jwtVerify, SignJWT } from 'jose';
import type { Role } from '@mirro/shared';

export interface AuthClaims {
  sub: string;
  email: string;
  name: string;
  shareBoardId?: string;
  shareRole?: Exclude<Role, 'owner'>;
}

export async function signAccessToken(claims: AuthClaims, secret: string, expiresIn = '7d'): Promise<string> {
  const payload: Record<string, unknown> = {
    email: claims.email,
    name: claims.name,
  };
  if (claims.shareBoardId) payload.shareBoardId = claims.shareBoardId;
  if (claims.shareRole) payload.shareRole = claims.shareRole;

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

export async function verifyAccessToken(token: string, secret: string): Promise<AuthClaims | null> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
    const sub = typeof payload.sub === 'string' ? payload.sub : '';
    if (!sub) return null;
    return {
      sub,
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : 'User',
      shareBoardId: typeof payload.shareBoardId === 'string' ? payload.shareBoardId : undefined,
      shareRole: payload.shareRole as Exclude<Role, 'owner'> | undefined,
    };
  } catch {
    return null;
  }
}
