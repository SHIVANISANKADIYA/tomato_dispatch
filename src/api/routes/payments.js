const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const redis = require('../redis');
const { asyncRoute, isValidUuid } = require('../utils');
const { publishSSE } = require('../../realtime/sse');
const { sendError } = require('../errors');

const router = express.Router();

router.post('/payments/webhook', asyncRoute(async (req, res) => {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) return sendError(res, 503, 'NOT_CONFIGURED', 'Webhook secret is not configured');
  const signature = req.get('X-Signature') || '';
  const match = /^t=(\d+),v1=([a-f0-9]{64})$/i.exec(signature);
  if (!match || !req.rawBody) return sendError(res, 400, 'INVALID_SIGNATURE', 'Valid X-Signature and JSON body required');
  const timestamp = Number(match[1]);
  if (!Number.isFinite(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
    return sendError(res, 400, 'STALE_SIGNATURE', 'Signature expired');
  }
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(req.rawBody).digest();
  const supplied = Buffer.from(match[2], 'hex');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return sendError(res, 401, 'INVALID_SIGNATURE', 'Invalid signature');
  }
  const { id, type, data } = req.body || {};
  if (!id || !['payment.succeeded', 'payment.failed'].includes(type) || !data || !isValidUuid(data.order_id)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid payment event payload');
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const seen = await client.query('INSERT INTO processed_webhooks(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id', [id]);
    if (!seen.rows.length) { await client.query('COMMIT'); return res.json({ status: 'duplicate_ignored' }); }
    const paymentStatus = type === 'payment.succeeded' ? 'completed' : 'failed';
    const updated = await client.query('UPDATE orders SET payment_status=$1, payment_id=$2 WHERE id=$3 RETURNING id', [paymentStatus, id, data.order_id]);
    if (!updated.rows.length) { await client.query('ROLLBACK'); return sendError(res, 404, 'NOT_FOUND', 'Order not found'); }
    await client.query('COMMIT');
    const cached = await redis.get(`order:${data.order_id}`);
    if (cached) {
      const order = JSON.parse(cached); order.payment_status = paymentStatus;
      await redis.setEx(`order:${data.order_id}`, 86_400, JSON.stringify(order));
    }
    await publishSSE(data.order_id, { type: type === 'payment.succeeded' ? 'payment_confirmed' : 'payment_failed', amount: data.amount });
    return res.json({ status: 'ok' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

module.exports = router;
