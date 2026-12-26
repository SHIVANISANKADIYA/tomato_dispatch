const db = require('../db');
const { asyncRoute } = require('../utils');
const { sendError } = require('../errors');
const { verifyToken, publicUser } = require('../auth');

function authenticate(options = {}) {
  return asyncRoute(async (req, res, next) => {
    const header = req.get('Authorization') || '';
    let token = /^Bearer\s+(.+)$/i.exec(header)?.[1];
    if (!token && options.allowQueryToken) token = req.query.token;
    if (!token) return sendError(res, 401, 'AUTH_REQUIRED', 'Bearer token required');

    let claims;
    try {
      claims = verifyToken(token);
    } catch (_error) {
      return sendError(res, 401, 'AUTH_INVALID', 'Invalid or expired token');
    }
    const result = await db.query('SELECT * FROM app_users WHERE id=$1 AND is_active=TRUE', [claims.id]);
    if (!result.rows.length) return sendError(res, 401, 'AUTH_INVALID', 'Account is unavailable');
    req.auth = { ...publicUser(result.rows[0]), token };
    return next();
  });
}

function authorize(...roles) {
  return (req, res, next) => {
    if (!req.auth) return sendError(res, 401, 'AUTH_REQUIRED', 'Bearer token required');
    if (!roles.includes(req.auth.role)) return sendError(res, 403, 'FORBIDDEN', 'Your role cannot perform this action', { allowed_roles: roles });
    return next();
  };
}

function canAccessOrder(user, order) {
  return user.role === 'admin' ||
    (user.role === 'customer' && user.actor_id === order.customer_id) ||
    (user.role === 'restaurant' && user.actor_id === order.restaurant_id) ||
    (user.role === 'rider' && user.actor_id === order.rider_id);
}

module.exports = { authenticate, authorize, canAccessOrder };
