import { Router } from '../core/Router.js';
import { verifyAuth } from '../middleware/auth.js';
import { handleKreyaEvent, handleKreyaLeaderboard } from './kreya27.js';
import { registerGuest, recoverGuest } from '../services/guestService.js';
import { successResponse, errorResponse } from '../utils/response.js';

// Public fest endpoints. Stalls and dishes come from /api/food/vendors?scope=kreya27 and /api/food/products?scope=kreya27
export const kreya27Router = new Router();

kreya27Router.get('/event', handleKreyaEvent);
kreya27Router.get('/leaderboard', async (request, env, context) => {
  // Signed-in students also get their own rank; anonymous visitors still see the board.
  try {
    if (request.headers.get('Authorization')) {
      const auth = await verifyAuth(request, env);
      if (!auth.error) context.user = { id: auth.context.userId };
    }
  } catch { /* anonymous */ }
  return handleKreyaLeaderboard(request, env, context);
});

// QR visitors from other colleges: name + college + mobile, no app, no account. Returns a pass that only works for fest food orders.
kreya27Router.post('/guest/recover', async (request, env) => {
  try {
    const body = await request.json().catch(() => ({}));
    const r = await recoverGuest(env, body);
    if (r.data) return successResponse(r.data, r.status);
    return errorResponse(r.code, r.message, r.status);
  } catch (err) {
    console.error('Guest recover error:', err);
    return errorResponse('SERVER_ERROR', 'Could not look up your orders. Please try again.', 500);
  }
});
kreya27Router.post('/guest', async (request, env) => {
  try {
    const body = await request.json().catch(() => ({}));
    const r = await registerGuest(env, body);
    if (r.data) return successResponse(r.data, r.status);
    return errorResponse(r.code, r.message, r.status);
  } catch (err) {
    console.error('Guest register error:', err);
    return errorResponse('SERVER_ERROR', 'Could not set up your guest pass. Please try again.', 500);
  }
});
