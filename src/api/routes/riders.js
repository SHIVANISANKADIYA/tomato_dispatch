const express = require('express');
const redis = require('../redis');
const db = require('../db');
const { asyncRoute, validCoordinates, isValidUuid, orderFromRow } = require('../utils');
const { publishSSE } = require('../../realtime/sse');

const router = express.Router();

router.post('/riders/:id/location', asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { lat, lng, accuracy } = req.body || {};
  if (!isValidUuid(id)) return res.status(400).json({ error: 'Invalid rider id' });
  if (!validCoordinates(lat, lng) || (accuracy !== undefined && (!Number.isFinite(Number(accuracy)) || Number(accuracy) < 0))) {
    return res.status(400).json({ error: 'Valid lat, lng and non-negative accuracy are required' });
  }
  const rider = await db.query('SELECT id FROM riders WHERE id=$1 AND is_active=TRUE', [id]);
  if (!rider.rows.length) return res.status(404).json({ error: 'Active rider not found' });
  await redis.hSet(`rider:${id}`, { lat: String(lat), lng: String(lng), accuracy: String(accuracy || 0), last_ping: String(Date.now()) });
  await redis.expire(`rider:${id}`, 30);
  db.query('INSERT INTO rider_location_history (rider_id, lat, lng, accuracy) VALUES ($1,$2,$3,$4)', [id, lat, lng, accuracy || null])
    .catch((error) => console.error('Location history insert failed:', error));
  const activeOrders = await redis.hGetAll(`rider:${id}:orders`);
  for (const orderId of Object.keys(activeOrders)) {
    await publishSSE(orderId, { type: 'location_update', rider_id: id, lat: Number(lat), lng: Number(lng), timestamp: new Date().toISOString() });
  }
  return res.json({ status: 'ok' });
}));

router.get('/riders/:id/offers', asyncRoute(async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) return res.status(400).json({ error: 'Invalid rider id' });
  const offersData = await redis.hGetAll(`rider:${id}:pending_offers`);
  return res.json({ offers: Object.entries(offersData).map(([offer_id, order_id]) => ({ offer_id, order_id })) });
}));

router.post('/riders/:id/offers/:offerId/accept', asyncRoute(async (req, res) => {
  const { id: riderId, offerId } = req.params;
  if (!isValidUuid(riderId) || !isValidUuid(offerId)) return res.status(400).json({ error: 'Invalid rider or offer id' });
  const orderId = await redis.hGet(`rider:${riderId}:pending_offers`, offerId);
  if (!orderId) return res.status(404).json({ error: 'Offer not found or expired' });
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    if (!orderResult.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    if (orderResult.rows[0].status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Order is no longer available' }); }
    const result = await client.query("UPDATE orders SET rider_id=$1, status='assigned', assigned_at=NOW() WHERE id=$2 RETURNING *", [riderId, orderId]);
    await client.query('COMMIT');
    const order = orderFromRow(result.rows[0]);
    await redis.setEx(`order:${orderId}`, 86_400, JSON.stringify(order));
    await redis.hDel(`rider:${riderId}:pending_offers`, offerId);
    await redis.hSet(`rider:${riderId}:orders`, { [orderId]: '1' });
    await publishSSE(orderId, { type: 'assigned', rider_id: riderId, order });
    return res.json({ status: 'ok', order });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

module.exports = router;
