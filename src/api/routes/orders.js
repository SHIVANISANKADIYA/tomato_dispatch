const express = require('express');
const { v4: uuidv4 } = require('uuid');
const redis = require('../redis');
const db = require('../db');
const { asyncRoute, validCoordinates, orderFromRow, isValidUuid } = require('../utils');
const { publishSSE, subscribeOrder } = require('../../realtime/sse');

const router = express.Router();
const STATUSES = ['pending', 'assigned', 'picked_up', 'in_transit', 'delivered', 'cancelled'];
const TRANSITIONS = {
  pending: ['assigned', 'cancelled'], assigned: ['picked_up', 'cancelled'],
  picked_up: ['in_transit', 'delivered'], in_transit: ['delivered'], delivered: [], cancelled: [],
};

router.post('/orders', asyncRoute(async (req, res) => {
  const key = String(req.get('Idempotency-Key') || '').trim();
  if (!key) return res.status(400).json({ error: 'Idempotency-Key header required' });
  if (key.length > 255) return res.status(400).json({ error: 'Idempotency-Key must be 255 characters or fewer' });

  const { customer_id, restaurant_id, items, delivery_address, lat, lng, total } = req.body || {};
  if (!isValidUuid(customer_id) || !isValidUuid(restaurant_id) || !Array.isArray(items) || items.length === 0 ||
      !delivery_address || typeof delivery_address !== 'string' || !validCoordinates(lat, lng) ||
      !Number.isSafeInteger(total) || total < 0) {
    return res.status(400).json({ error: 'Invalid or missing order fields; total must be integer cents' });
  }
  if (items.some((item) => !item || typeof item.name !== 'string' || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isSafeInteger(item.price) || item.price < 0)) {
    return res.status(400).json({ error: 'Each item needs a name, positive integer quantity, and integer-cent price' });
  }

  const client = await db.connect();
  let order;
  try {
    await client.query('BEGIN');
    const prior = await client.query('SELECT order_id FROM idempotency_keys WHERE idempotency_key = $1', [key]);
    if (prior.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Duplicate Idempotency-Key', order_id: prior.rows[0].order_id });
    }
    const id = uuidv4();
    const inserted = await client.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, items, delivery_address, lat, lng, total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, customer_id, restaurant_id, JSON.stringify(items), delivery_address, lat, lng, total]
    );
    await client.query('INSERT INTO idempotency_keys (idempotency_key, order_id) VALUES ($1,$2)', [key, id]);
    await client.query(
      'INSERT INTO outbox_events(event_type, payload) VALUES ($1, $2)',
      ['dispatch', JSON.stringify({ order_id: id, restaurant_id, lat: Number(lat), lng: Number(lng) })]
    );
    await client.query('COMMIT');
    order = orderFromRow(inserted.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'Duplicate Idempotency-Key' });
    throw error;
  } finally {
    client.release();
  }

  await redis.setEx(`order:${order.id}`, 86_400, JSON.stringify(order));
  return res.status(201).json(order);
}));

router.get('/orders/:id', asyncRoute(async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid order id' });
  const cached = await redis.get(`order:${req.params.id}`);
  if (cached) return res.json(JSON.parse(cached));
  const result = await db.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  if (!result.rows.length) return res.status(404).json({ error: 'Order not found' });
  const order = orderFromRow(result.rows[0]);
  await redis.setEx(`order:${order.id}`, 86_400, JSON.stringify(order));
  return res.json(order);
}));

router.post('/orders/:id/status', asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { status } = req.body || {};
  if (!isValidUuid(id)) return res.status(400).json({ error: 'Invalid order id' });
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const existing = await db.query('SELECT status FROM orders WHERE id = $1', [id]);
  if (!existing.rows.length) return res.status(404).json({ error: 'Order not found' });
  if (!TRANSITIONS[existing.rows[0].status]?.includes(status)) return res.status(409).json({ error: `Cannot change ${existing.rows[0].status} to ${status}` });
  const result = await db.query(
    `UPDATE orders SET status=$1::varchar,
       assigned_at=CASE WHEN $1::varchar='assigned' THEN NOW() ELSE assigned_at END,
       delivered_at=CASE WHEN $1::varchar='delivered' THEN NOW() ELSE delivered_at END
     WHERE id=$2 RETURNING *`, [status, id]
  );
  const order = orderFromRow(result.rows[0]);
  await redis.setEx(`order:${id}`, 86_400, JSON.stringify(order));
  await publishSSE(id, { type: status === 'delivered' ? 'delivered' : 'status_change', order });
  return res.json(order);
}));

router.get('/orders/:id/track', asyncRoute(async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) return res.status(400).json({ error: 'Invalid order id' });
  let cached = await redis.get(`order:${id}`);
  if (!cached) {
    const result = await db.query('SELECT * FROM orders WHERE id=$1', [id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Order not found' });
    cached = JSON.stringify(orderFromRow(result.rows[0]));
  }
  res.status(200);
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(`event: initial_state\ndata: ${JSON.stringify({ type: 'initial_state', order: JSON.parse(cached), timestamp: new Date().toISOString() })}\n\n`);
  const unsubscribe = subscribeOrder(id, (message) => res.write(`event: ${message.type}\ndata: ${JSON.stringify(message)}\n\n`));
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
  req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
}));

module.exports = router;

