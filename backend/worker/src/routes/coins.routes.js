import { Router } from '../core/Router.js';
import { verifyAuth } from '../middleware/auth.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { ensureCoinSchema, getCoinSettings, getCoinBalance, getCoinHistory, computeCoinRedemption } from '../services/coinService.js';

export const coinsRouter = new Router();

/** GET /api/coins/me  ->  balance, rules and recent activity for the signed-in student / faculty */
coinsRouter.get('/me', async (request, env) => {
  const authRes = await verifyAuth(request, env);
  if (authRes.error) return authRes.error;
  const studentId = authRes.context.userId;
  try {
    await ensureCoinSchema(env.DB);
    const [settings, balance, history] = await Promise.all([
      getCoinSettings(env.DB),
      getCoinBalance(env.DB, studentId),
      getCoinHistory(env.DB, studentId, 30)
    ]);
    return successResponse({ balance, settings, history });
  } catch (err) {
    console.error('Coins me error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load coins', 500);
  }
});

/** POST /api/coins/quote {amount} -> how many coins can be used on an order of that size */
coinsRouter.post('/quote', async (request, env) => {
  const authRes = await verifyAuth(request, env);
  if (authRes.error) return authRes.error;
  try {
    const body = await request.json().catch(() => ({}));
    const settings = await getCoinSettings(env.DB);
    const balance = await getCoinBalance(env.DB, authRes.context.userId);
    const r = computeCoinRedemption(settings, balance, Number(body.amount) || 0);
    return successResponse({ balance, ...r, coin_value_rupees: settings.coin_value_rupees });
  } catch (err) {
    return errorResponse('SERVER_ERROR', 'Failed to calculate coins', 500);
  }
});
