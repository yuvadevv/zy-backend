import { jwtVerify, createRemoteJWKSet } from 'jose';
import { errorResponse } from '../utils/response.js';

let jwksCache = null;

async function verifyJWT(token, env) {
  if (!env.SUPABASE_URL) {
    throw new Error('Missing SUPABASE_URL');
  }
  const issuer = `${env.SUPABASE_URL}/auth/v1`;
  const jwksUrl = new URL(`${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`);
  if (!jwksCache) {
    jwksCache = createRemoteJWKSet(jwksUrl);
  }
  const { payload } = await jwtVerify(token, jwksCache, {
    issuer,
    audience: 'authenticated'
  });
  if (!payload.sub) throw new Error('Invalid token payload');
  return payload;
}

export async function verifyAdminAuth(request, env) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { error: errorResponse('UNAUTHORIZED', 'Missing or invalid token', 401) };
  }

  const token = authHeader.split(' ')[1];

  if (token === 'dev_admin' && env.ENVIRONMENT === 'development') {
    return {
      context: {
        admin: { id: 'admin_dev', email: 'admin@blintzy.com', role: 'super_admin', permissions: ['*'], scopes: [] },
        adminId: 'admin_dev',
        role: 'super_admin',
        permissions: ['*']
      }
    };
  }

  let payload;
  try {
    payload = await verifyJWT(token, env);
  } catch (err) {
    console.error('adminAuth: JWT verification failed:', err?.message || err);
    if (err?.code === 'ERR_JWT_EXPIRED') {
      return { error: errorResponse('UNAUTHORIZED', 'Token expired. Please log in again.', 401) };
    }
    return { error: errorResponse('UNAUTHORIZED', 'Invalid token', 401) };
  }

  const userId = payload.sub;

  // Check if user exists in admin_users with active status and load permissions
  let rawUser;
  try {
    rawUser = await env.DB.prepare(`
      SELECT au.id, COALESCE(r.name, au.role) as role, au.permissions as permissions
      FROM admin_users au
      LEFT JOIN admin_user_roles aur ON au.id = aur.admin_id
      LEFT JOIN roles r ON aur.role_id = r.id
      WHERE au.id = ? AND au.status = 'active'
      LIMIT 1
    `).bind(userId).first();
  } catch (dbErr) {
    console.error('adminAuth: DB lookup failed:', dbErr?.message || dbErr);
    return { error: errorResponse('INTERNAL_ERROR', 'Database error during auth', 500) };
  }

  if (!rawUser) {
    return { error: errorResponse('FORBIDDEN', 'Access denied. Admin privileges required.', 403) };
  }

  // Role names are compared case-insensitively ("SUPER_ADMIN" in the roles table == super_admin)
  let role = rawUser.role ? String(rawUser.role).toLowerCase() : rawUser.role;
  let permissions = [];
  
  try {
    if (rawUser.permissions) {
      const parsed = JSON.parse(rawUser.permissions);
      if (Array.isArray(parsed)) permissions = parsed.map(String);
    }
  } catch (e) {
    console.error('Failed to parse direct permissions:', e);
  }

  // Also try to load from role tables if they exist (legacy compatibility)
  try {
    const roleResults = await env.DB.prepare(`
      SELECT p.action as permission
      FROM admin_user_roles aur
      JOIN role_permissions rp ON aur.role_id = rp.role_id
      JOIN permissions p ON rp.permission_id = p.id
      WHERE aur.admin_id = ?
    `).bind(userId).all();
    
    if (roleResults && roleResults.results) {
      for (const row of roleResults.results) {
        if (!permissions.includes(row.permission)) {
          permissions.push(row.permission);
        }
      }
    }
  } catch (e) {
    // Ignore if tables don't exist
  }

  // If role is super_admin, they get everything by convention, but we'll enforce explicitly if needed


  // For representatives, load their academic scopes for server-side order filtering
  let adminScopes = [];
  if (role === 'representative') {
    try {
      const scopeResult = await env.DB.prepare(`
        SELECT 
          aus.id, aus.study_year_id, aus.branch_id, aus.section_id as section,
          ay.label as year_label,
          b.name as branch_name, b.code as branch_code,
          sec.name as section_name
        FROM admin_user_scopes aus
        LEFT JOIN academic_years ay ON aus.study_year_id = ay.id
        LEFT JOIN branches b ON aus.branch_id = b.id
        LEFT JOIN sections sec ON aus.section_id = sec.id
        WHERE aus.admin_id = ?
      `).bind(userId).all();
      adminScopes = scopeResult.results || [];
    } catch (scopeErr) {
      console.error('adminAuth: Failed to load representative scopes:', scopeErr?.message);
      // Non-fatal: scopes just won't filter (handled downstream)
    }
  }

  return { context: { admin: { id: userId, email: payload.email, role, permissions, scopes: adminScopes } } };
}

/**
 * Food Admin Hub access control.
 * A food staff member (sub_admin) has the base permission `food` plus optional tab permissions `food.<tab>`.
 *  - `food` with NO `food.<tab>` entries  => every Food Hub tab
 *  - `food` + some `food.<tab>` entries   => only those tabs
 * `tabs` is a tab id or a list of tab ids; '*' means "any food access" (read-only lookups).
 */
export function foodTabsFor(permissions = []) {
  if (!permissions.includes('food')) return [];
  const listed = permissions.filter((p) => p.startsWith('food.')).map((p) => p.slice(5));
  return listed.length ? listed : ['*'];
}

/**
 * Counter-scoped food staff: permissions contain `foodvendor:<vendorId>`.
 * They only ever see / touch data of those counters, and only the SCOPED tabs.
 * Returns null for unrestricted admins (super admin, or staff without a counter assignment).
 */
export const SCOPED_FOOD_TABS = ['orders', 'pickup', 'inventory', 'ratings', 'support', 'analytics', '*'];
// Every counter-scoped staff member always gets their own counter's analytics (no extra permission needed)
const IMPLICIT_SCOPED_TABS = ['analytics'];
export function getFoodVendorScope(admin) {
  if (!admin || admin.role === 'super_admin') return null;
  const ids = (admin.permissions || []).filter((p) => String(p).startsWith('foodvendor:')).map((p) => String(p).slice(11));
  return ids.length ? ids : null;
}

export function requireFoodTab(tabs) {
  const wanted = Array.isArray(tabs) ? tabs : [tabs];
  return async (request, env, context) => {
    if (!context || !context.admin) {
      const authResult = await verifyAdminAuth(request, env);
      if (authResult.error) return authResult.error;
      context = { ...context, ...authResult.context };
    }
    if (context.admin.role === 'super_admin') return { context };
    const mine = foodTabsFor(context.admin.permissions || []);
    if (getFoodVendorScope(context.admin) && wanted.every((t) => IMPLICIT_SCOPED_TABS.includes(t))) return { context };
    if (getFoodVendorScope(context.admin) && !wanted.some((t) => SCOPED_FOOD_TABS.includes(t))) {
      return errorResponse('FORBIDDEN', 'Your account is limited to your own counter', 403);
    }
    const ok = mine.includes('*') ? true : (wanted.includes('*') ? mine.length > 0 : wanted.some((t) => mine.includes(t)));
    if (!ok) return errorResponse('FORBIDDEN', 'You do not have access to this Food Hub section', 403);
    return { context };
  };
}

export function requirePermission(permission) {
  return async (request, env, context) => {
    if (!context || !context.admin) {
      const authResult = await verifyAdminAuth(request, env);
      if (authResult.error) return authResult.error;
      context = { ...context, ...authResult.context };
    }

    if (context.admin.role === 'super_admin') {
      return { context };
    }

    // No explicit permission (e.g. KREYA routes): require the 'kreya' section permission
    if (!permission) {
      if (context.admin.permissions.includes('kreya')) return { context };
      return errorResponse('FORBIDDEN', 'Missing required permission: kreya', 403);
    }

    const hasExact = context.admin.permissions.includes(permission);
    const hasBaseSection = context.admin.permissions.some(p => permission.startsWith(`${p}.`));

    if (!hasExact && !hasBaseSection) {
      return errorResponse('FORBIDDEN', `Missing required permission: ${permission}`, 403);
    }
    return { context };
  };
}
