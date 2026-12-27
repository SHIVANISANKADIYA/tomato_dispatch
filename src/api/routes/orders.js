const express = require('express');
const crypto = require('node:crypto');
const { v4: uuidv4 } = require('uuid');
const redis = require('../redis');
const db = require('../db');
const { asyncRoute, validCoordinates, orderFromRow, apiStatus, isValidUuid } = require('../utils');
const { publishSSE, subscribeOrder } = require('../../realtime/sse');
const { authenticate, authorize, canAccessOrder } = require('../middleware/auth');
const { sendError } = require('../errors');

const router = express.Router();
const STATUSES = ['pending', 'assigned', 'ready', 'picked_up', 'delivered', 'cancelled'];
const TRANSITIONS = {
  pending: ['assigned', 'cancelled'], assigned: ['ready', 'cancelled'],
  ready: ['picked_up', 'cancelled'], picked_up: ['delivered'], delivered: [], cancelled: [],
};

router.post('/orders', authenticate(), authorize('customer'), asyncRoute(async (req, res) => {
  const key = String(req.get('Idempotency-Key') || '').trim();
  if (!key) return sendError(res, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header required');
  if (key.length > 255) return sendError(res, 400, 'VALIDATION_ERROR', 'Idempotency-Key must be 255 characters or fewer');

  const { restaurant_id, items, delivery_address, lat, lng, total } = req.body || {};
  if (!isValidUuid(req.auth.actor_id) || !isValidUuid(restaurant_id) || !Array.isArray(items) || items.length === 0 ||
      !delivery_address || typeof delivery_address !== 'string' || !validCoordinates(lat, lng) ||
      !Number.isSafeInteger(total) || total < 0) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid or missing order fields; total must be integer cents');
  }
  if (items.some((item) => !item || typeof item.name !== 'string' || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isSafeInteger(item.price) || item.price < 0)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Each item needs a name, positive integer quantity, and integer-cent price');
  }
  const restaurant = await db.query('SELECT id FROM restaurants WHERE id=$1', [restaurant_id]);
  if (!restaurant.rows.length) return sendError(res, 404, 'NOT_FOUND', 'Restaurant not found');

  const requestHash = crypto.createHash('sha256').update(JSON.stringify({actor_id:req.auth.actor_id,restaurant_id,items,delivery_address,lat,lng,total})).digest('hex');
  const client = await db.connect();
  let order;
  try {
    await client.query('BEGIN');
    const prior = await client.query('SELECT order_id,request_hash FROM idempotency_keys WHERE idempotency_key = $1', [key]);
    if (prior.rows.length) {
      const existing = await client.query('SELECT * FROM orders WHERE id=$1', [prior.rows[0].order_id]);
      await client.query('COMMIT');
      if (existing.rows[0]?.customer_id !== req.auth.actor_id || prior.rows[0].request_hash !== requestHash)
        return sendError(res, 409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different request');
      return res.status(200).json(orderFromRow(existing.rows[0]));
    }
    const id = uuidv4();
    const inserted = await client.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, items, delivery_address, lat, lng, total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, req.auth.actor_id, restaurant_id, JSON.stringify(items), delivery_address, lat, lng, total]
    );
    await client.query('INSERT INTO idempotency_keys (idempotency_key, order_id, request_hash) VALUES ($1,$2,$3)', [key, id, requestHash]);
    await client.query('COMMIT');
    order = orderFromRow(inserted.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      const duplicate = await db.query(
        'SELECT o.*,i.request_hash FROM idempotency_keys i JOIN orders o ON o.id=i.order_id WHERE i.idempotency_key=$1',
        [key]
      );
      if (duplicate.rows[0]?.customer_id === req.auth.actor_id && duplicate.rows[0]?.request_hash === requestHash)
        return res.status(200).json(orderFromRow(duplicate.rows[0]));
      return sendError(res, 409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different request');
    }
    throw error;
  } finally {
    client.release();
  }

  await redis.setEx(`order:${order.id}`, 86_400, JSON.stringify(order));
  return res.status(201).json(order);
}));

router.get('/orders/:id', authenticate(), asyncRoute(async (req, res) => {
  if (!isValidUuid(req.params.id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order id');
  const cached = await redis.get(`order:${req.params.id}`);
  const result = cached ? null : await db.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = cached ? { ...JSON.parse(cached), status: apiStatus(JSON.parse(cached).status) } : (result.rows.length ? orderFromRow(result.rows[0]) : null);
  if (!order || !canAccessOrder(req.auth, order)) return sendError(res, 404, 'NOT_FOUND', 'Order not found');
  await redis.setEx(`order:${order.id}`, 86_400, JSON.stringify(order));
  return res.json(order);
}));

router.post('/orders/:id/status', authenticate(), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const requestedStatus = req.body?.status;
  const status = ({
    PLACED:'pending', ACCEPTED:'assigned', READY:'ready', PICKED_UP:'picked_up', DELIVERED:'delivered', CANCELLED:'cancelled',
    pending:'pending', assigned:'assigned', ready:'ready', picked_up:'picked_up', delivered:'delivered', cancelled:'cancelled',
  })[requestedStatus];
  if (!isValidUuid(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order id');
  if (!status || !STATUSES.includes(status)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid status');
  const client = await db.connect();
  let order;
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
    if (!existing.rows.length) { await client.query('ROLLBACK'); return sendError(res, 404, 'NOT_FOUND', 'Order not found'); }
    const current = existing.rows[0];
    if (!canAccessOrder(req.auth, current)) { await client.query('ROLLBACK'); return sendError(res, 404, 'NOT_FOUND', 'Order not found'); }
    const permitted = req.auth.role === 'admin' ||
      (req.auth.role === 'customer' && status === 'cancelled' && current.customer_id === req.auth.actor_id && ['pending', 'assigned', 'ready'].includes(current.status)) ||
      (req.auth.role === 'restaurant' && current.restaurant_id === req.auth.actor_id &&
        ((status === 'assigned' && current.status === 'pending') || (status === 'ready' && current.status === 'assigned') ||
         (status === 'cancelled' && ['pending', 'assigned'].includes(current.status)))) ||
      (req.auth.role === 'rider' && current.rider_id === req.auth.actor_id &&
        ((status === 'picked_up' && current.status === 'ready') || (status === 'delivered' && current.status === 'picked_up')));
    if (!permitted) { await client.query('ROLLBACK'); return sendError(res, 403, 'FORBIDDEN', 'Your role cannot make this order status change'); }
    if (!TRANSITIONS[current.status]?.includes(status)) {
      await client.query('ROLLBACK');
      return sendError(res, 409, 'ILLEGAL_TRANSITION', `Cannot change ${current.status} to ${status}`);
    }
    if (status === 'assigned' && existing.rows[0].payment_status !== 'completed') {
      await client.query('ROLLBACK');
      return sendError(res, 409, 'PAYMENT_REQUIRED', 'Order can be accepted only after payment succeeds');
    }
    const updated = await client.query(
      `UPDATE orders SET status=$1::varchar,
         accepted_at=CASE WHEN $1::varchar='assigned' THEN NOW() ELSE accepted_at END,
         assigned_at=CASE WHEN $1::varchar='assigned' THEN NOW() ELSE assigned_at END,
         ready_at=CASE WHEN $1::varchar='ready' THEN NOW() ELSE ready_at END,
         delivered_at=CASE WHEN $1::varchar='delivered' THEN NOW() ELSE delivered_at END
       WHERE id=$2 RETURNING *`, [status, id]
    );
    if (status === 'ready' && !existing.rows[0].rider_id) {
      await client.query('INSERT INTO outbox_events(event_type,payload) VALUES($1,$2)',
        ['dispatch', JSON.stringify({order_id:id,restaurant_id:current.restaurant_id,lat:current.lat,lng:current.lng})]);
    }
    await client.query('COMMIT');
    order = orderFromRow(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await redis.setEx(`order:${id}`, 86_400, JSON.stringify(order));
  if ((status === 'delivered' || status === 'cancelled') && order.rider_id) await redis.hDel('rider:' + order.rider_id + ':orders', id);
  if (status === 'cancelled') await db.query("UPDATE dispatch_offers SET status='expired',responded_at=NOW() WHERE order_id=$1 AND status='pending'", [id]);
  await publishSSE(id, { type: status === 'delivered' ? 'delivered' : 'status_change', order });
  return res.json(order);
}));

router.get('/orders/:id/track', authenticate({ allowQueryToken: true }), asyncRoute(async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order id');
  let cached = await redis.get(`order:${id}`);
  if (!cached) {
    const result = await db.query('SELECT * FROM orders WHERE id=$1', [id]);
    if (!result.rows.length) return sendError(res, 404, 'NOT_FOUND', 'Order not found');
    cached = JSON.stringify(orderFromRow(result.rows[0]));
  }
  const order = { ...JSON.parse(cached), status: apiStatus(JSON.parse(cached).status) };
  if (!canAccessOrder(req.auth, order)) return sendError(res, 404, 'NOT_FOUND', 'Order not found');
  let riderLocation = null;
  if (order.rider_id) {
    const position = await redis.hGetAll('rider:' + order.rider_id);
    if (position.lat && Date.now() - Number(position.last_ping || 0) <= 60_000) {
      riderLocation = { lat: Number(position.lat), lng: Number(position.lng), reported_at: new Date(Number(position.last_ping)).toISOString() };
    }
  }
  res.status(200);
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(`event: initial_state\ndata: ${JSON.stringify({ type: 'initial_state', order, rider_location: riderLocation, timestamp: new Date().toISOString() })}\n\n`);
  const unsubscribe = subscribeOrder(id, (message) => res.write(`event: ${message.type}\ndata: ${JSON.stringify(message)}\n\n`));
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
  req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
}));

module.exports = router;
