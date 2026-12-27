import { jwtVerify, createRemoteJWKSet } from 'jose';
import { errorResponse } from '../utils/response.js';
import { checkStudentAccess } from './deviceGuard.js';

let jwksCache = null;
const activeThrottle = new Map();

function trackActivity(env, userId) {
  const now = Math.floor(Date.now() / 1000);
  const last = activeThrottle.get(userId) || 0;
  if (now - last > 900) { // 15 minutes
    activeThrottle.set(userId, now);
    // Non-blocking update
    env.DB.prepare('UPDATE students SET last_active_at = ? WHERE id = ?')
      .bind(now, userId)
      .run()
      .catch(err => console.error('Activity track error:', err.message));
  }
}

export async function verifyAuth(request, env) {
  let token = null;

  const authHeader = request.headers.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  } else {
    const cookieHeader = request.headers.get('Cookie');
    if (cookieHeader) {
      const match = cookieHeader.match(/(?:^|;\s*)bl_auth_token=([^;]+)/);
      if (match) {
        token = decodeURIComponent(match[1]);
      }
    }
  }

  if (!token) {
    return { error: errorResponse('UNAUTHORIZED', 'Authentication required', 401) };
  }

  // Development & automated benchmark test bypass
  if (env.ENVIRONMENT === 'development' && (token === 'dev_test' || token.startsWith('test_student_') || token === 'cba45b3c-f723-4284-b86b-81b395908c12')) {
    return {
      context: {
        user: {
          id: token,
          email: `${token}@campus.edu`,
          emailVerified: true
        },
        userId: token
      }
    };
  }

  if (!env.SUPABASE_URL) {
    console.error('Missing SUPABASE_URL environment variable');
    return { error: errorResponse('SERVER_ERROR', 'Internal configuration error', 500) };
  }

  try {
    const issuer = `${env.SUPABASE_URL}/auth/v1`;
    const jwksUrl = new URL(`${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`);
    
    if (!jwksCache) {
      jwksCache = createRemoteJWKSet(jwksUrl);
    }

    // Fail closed: always verify JWT signature, issuer, audience, and expiration via JWKS
    const verifyPromise = jwtVerify(token, jwksCache, {
      issuer: issuer,
      audience: 'authenticated'
    });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('JWKS_TIMEOUT')), 5000)
    );
    const { payload } = await Promise.race([verifyPromise, timeoutPromise]);

    if (!payload.sub) {
       return { error: errorResponse('UNAUTHORIZED', 'Invalid token payload', 401) };
    }

    const userId = payload.sub.toLowerCase();
    trackActivity(env, userId);
    if (env.DB) {
      const displayName =
        payload.user_metadata?.full_name ||
        payload.user_metadata?.name ||
        (payload.email ? payload.email.split('@')[0] : 'Student');
      env.DB.prepare(`
        INSERT INTO students (id, email, name, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          email = COALESCE(NULLIF(students.email, ''), excluded.email),
          name = COALESCE(NULLIF(students.name, ''), excluded.name)
      `)
        .bind(userId, payload.email || '', displayName, Date.now())
        .run()
        .catch(() => {});
    }

    // Blocked accounts are refused, and one device making many new accounts gets them all blocked.
    const access = await checkStudentAccess(env, userId, request.headers.get('X-Device-Id'));
    if (access.blocked) {
      return { error: errorResponse('ACCOUNT_BLOCKED', 'This account has been blocked. If you think this is a mistake, contact BLINTZY support.', 403) };
    }

    // Only a verified e-mail may be used to claim existing data (account re-linking, vendor lookup by e-mail).
    const emailVerified = payload.user_metadata?.email_verified === true || payload.email_verified === true
      || (Array.isArray(payload.amr) && payload.amr.some((a) => ['oauth', 'otp', 'magiclink', 'sso/saml'].includes(a?.method)));
    return {
      context: {
        user: {
          id: userId,
          email: payload.email,
          emailVerified
        },
        userId
      }
    };
  } catch (error) {
    console.error('JWT verification failed:', error.message);
    if (error.code === 'ERR_JWT_EXPIRED') {
      return { error: errorResponse('UNAUTHORIZED', 'Token expired', 401) };
    }
    return { error: errorResponse('UNAUTHORIZED', 'Invalid token', 401) };
  }
}
