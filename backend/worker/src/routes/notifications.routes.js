import { Router } from '../core/Router.js';
import { verifyAuth } from '../middleware/auth.js';
import { verifyAdminAuth } from '../middleware/adminAuth.js';
import { successResponse, errorResponse } from '../utils/response.js';
import {
  getUnifiedNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead
} from '../services/notificationService.js';
import {
  handlePushSubscribe,
  handlePushStatus,
  handlePushUnsubscribe,
  handleGetPushPreferences,
  handleUpdatePushPreferences,
  handleGetAudienceCount,
  handleAdminBroadcast,
  handleAdminGetCampaigns,
  handleAdminGetCampaignById
} from './pushNotifications.js';

export const notificationsRouter = new Router();

notificationsRouter.use(async (request, env, context) => {
  const url = new URL(request.url);
  if (url.pathname.includes('/admin/')) {
    const adminRes = await verifyAdminAuth(request, env);
    if (adminRes.error) return adminRes.error;
    context.admin = adminRes.context.admin;
    return;
  }
  const authRes = await verifyAuth(request, env);
  if (authRes.error) return authRes.error;
  context.user = authRes.context.user;
  context.userId = authRes.context.userId || authRes.context.user?.id;
});

// GET /api/notifications
notificationsRouter.get('/', async (request, env, context) => {
  try {
    const url = new URL(request.url);
    const page = parseInt(url.searchParams.get('page')) || 1;
    const limit = parseInt(url.searchParams.get('limit')) || 25;
    const filter = url.searchParams.get('filter') || 'all'; // all, unread
    const category = url.searchParams.get('category') || 'all';

    const result = await getUnifiedNotifications(env.DB, {
      studentId: context.userId,
      page,
      limit,
      filter,
      category
    });

    return successResponse(result);
  } catch (err) {
    console.error('Get Notifications Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch notifications', 500);
  }
});

// GET /api/notifications/unread-count
notificationsRouter.get('/unread-count', async (request, env, context) => {
  try {
    const unreadCount = await getUnreadNotificationCount(env.DB, context.userId);
    return successResponse({ unreadCount });
  } catch (err) {
    console.error('Get Unread Count Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch unread count', 500);
  }
});

// PATCH /api/notifications/:id/read
notificationsRouter.patch('/:id/read', async (request, env, context) => {
  try {
    const url = new URL(request.url);
    const id = url.pathname.split('/')[3]; 

    await markNotificationRead(env.DB, {
      studentId: context.userId,
      notificationId: id
    });

    return successResponse({ success: true });
  } catch (err) {
    console.error('Mark Notification Read Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to mark notification read', 500);
  }
});

// PATCH /api/notifications/read-all
notificationsRouter.patch('/read-all', async (request, env, context) => {
  try {
    await markAllNotificationsRead(env.DB, context.userId);
    return successResponse({ success: true });
  } catch (err) {
    console.error('Mark All Read Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to mark all read', 500);
  }
});

// Student Push Notifications
notificationsRouter.post('/push/subscribe', handlePushSubscribe);
notificationsRouter.get('/push/status', handlePushStatus);
notificationsRouter.post('/push/unsubscribe', handlePushUnsubscribe);
notificationsRouter.get('/push/preferences', handleGetPushPreferences);
notificationsRouter.put('/push/preferences', handleUpdatePushPreferences);

// Admin Broadcast Endpoints (Aliased under /api/notifications/admin/*)
notificationsRouter.get('/admin/audience-count', handleGetAudienceCount);
notificationsRouter.post('/admin/broadcast', handleAdminBroadcast);
notificationsRouter.get('/admin/campaigns', handleAdminGetCampaigns);
notificationsRouter.get('/admin/campaigns/:id', (req, env, ctx) => {
  const id = req.params?.id || new URL(req.url).pathname.split('/').pop();
  return handleAdminGetCampaignById(req, env, ctx, id);
});
