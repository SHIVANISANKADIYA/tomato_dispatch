const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const redis = require('../redis');
const { asyncRoute, isValidUuid } = require('../utils');
const { publishSSE } = require('../../realtime/sse');
const { sendError } = require('../errors');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

router.post('/payments/mock/charge', authenticate(), authorize('customer'), asyncRoute(async (req, res) => {
  if (process.env.ENABLE_MOCK_PAYMENTS !== 'true') return sendError(res, 404, 'NOT_FOUND', 'Mock payment provider is disabled');
  const orderId = req.body?.order_id;
  if (!isValidUuid(orderId)) return sendError(res, 400, 'VALIDATION_ERROR', 'Valid order_id is required');
  const result = await db.query('SELECT id,customer_id,total,status,payment_status FROM orders WHERE id=$1', [orderId]);
  if (!result.rows.length || result.rows[0].customer_id !== req.auth.actor_id) return sendError(res, 404, 'NOT_FOUND', 'Order not found');
  const order = result.rows[0];
  if (order.status === 'cancelled') return sendError(res, 409, 'ORDER_CANCELLED', 'Cannot pay for a cancelled order');
  if (order.payment_status === 'completed') return res.json({ status: 'already_paid', order_id: order.id });
  const secret = process.env.WEBHOOK_SECRET || process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) return sendError(res, 503, 'NOT_CONFIGURED', 'Webhook secret is not configured');
  const event = { id: 'mock_' + crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: Number(order.total) } };
  const rawBody = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', secret).update(String(timestamp) + '.').update(rawBody).digest('hex');
  const port = Number(process.env.PORT || 3000);
  const webhookResponse = await fetch('http://127.0.0.1:' + port + '/api/payments/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature': 't=' + timestamp + ',v1=' + signature },
    body: rawBody,
    signal: AbortSignal.timeout(5000),
  });
  const webhookResult = await webhookResponse.json().catch(() => ({}));
  if (!webhookResponse.ok) return sendError(res, 502, 'MOCK_PROVIDER_FAILED', 'Mock provider could not confirm payment', webhookResult);
  return res.status(200).json({ status: 'paid', order_id: order.id, payment_id: event.id });
}));

router.post('/payments/webhook', asyncRoute(async (req, res) => {
  const secret = process.env.WEBHOOK_SECRET || process.env.PAYMENT_WEBHOOK_SECRET;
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
  if (typeof id !== 'string' || !id.trim() || id.length > 255 || !['payment.succeeded', 'payment.failed'].includes(type) || !data || !isValidUuid(data.order_id) || !Number.isSafeInteger(data.amount) || data.amount < 0) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid payment event payload');
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [data.order_id]);
    if (!orderResult.rows.length) { await client.query('ROLLBACK'); return sendError(res, 404, 'NOT_FOUND', 'Order not found'); }
    const orderRow = orderResult.rows[0];
    if (Number(orderRow.total) !== data.amount) { await client.query('ROLLBACK'); return sendError(res, 400, 'PAYMENT_AMOUNT_MISMATCH', 'Payment amount does not match order total'); }
    if (orderRow.status === 'cancelled') { await client.query('ROLLBACK'); return sendError(res, 409, 'ORDER_CANCELLED', 'Cannot process payment for a cancelled order'); }
    const seen = await client.query('INSERT INTO processed_webhooks(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id', [id]);
    if (!seen.rows.length) { await client.query('COMMIT'); return res.json({ status: 'duplicate_ignored' }); }
    if (orderRow.payment_status === 'completed' && type === 'payment.failed') {
      await client.query('COMMIT'); return res.json({ status: 'ignored_after_success' });
    }
    const paymentStatus = type === 'payment.succeeded' ? 'completed' : 'failed';
    await client.query('UPDATE orders SET payment_status=$1, payment_id=$2 WHERE id=$3', [paymentStatus, id, data.order_id]);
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
