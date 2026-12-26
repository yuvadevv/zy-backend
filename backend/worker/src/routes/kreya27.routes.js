import { Router } from '../core/Router.js';
import { verifyAuth } from '../middleware/auth.js';
import { handleKreyaEvent, handleKreyaLeaderboard } from './kreya27.js';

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
