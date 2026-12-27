const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const redis = require('../redis');
const { asyncRoute, apiStatus, isValidUuid } = require('../utils');
const { authenticate, authorize, canAccessOrder } = require('../middleware/auth');
const { sendError } = require('../errors');

const router = express.Router();

function classifyDelay(order) {
  if (order.status === 'ready' && !order.rider_id) return 'DISPATCH';
  if (order.status === 'pending' || order.status === 'assigned') return 'RESTAURANT';
  if (order.status === 'picked_up') return 'DELIVERY';
  return 'UNKNOWN';
}

async function getOrderFacts(id) {
  const result = await db.query(
    'SELECT id,customer_id,restaurant_id,rider_id,status,payment_status,created_at,ready_at,eta FROM orders WHERE id=$1',
    [id]
  );
  const order = result.rows[0];
  if (order && order.rider_id) {
    const position = await redis.hGetAll('rider:' + order.rider_id);
    if (position.lat && Date.now() - Number(position.last_ping || 0) <= 60_000) {
      order.rider_location = {
        lat: Number(position.lat),
        lng: Number(position.lng),
        reported_at: new Date(Number(position.last_ping)).toISOString(),
      };
    }
  }
  return order || null;
}

// This local tool registry grounds support responses in persisted order data.
const tools = { get_order_facts: getOrderFacts };

router.post('/support/ask', authenticate(), asyncRoute(async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  const orderId = req.body?.order_id;
  if (!question || question.length > 1000 || !isValidUuid(orderId)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'question and valid order_id are required');
  }
  const order = await tools.get_order_facts(orderId);
  if (!order || !canAccessOrder(req.auth, order)) return sendError(res, 404, 'NOT_FOUND', 'Order not found');

  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60_000));
  const q = question.toLowerCase();
  let answer = 'The order is marked ' + order.status + ' and was created ' + elapsed + ' minutes ago.';
  if (q.includes('late') || q.includes('delay')) {
    const stage = order.status === 'pending' ? 'It has not yet been accepted by the restaurant.'
      : order.status === 'assigned' ? 'The restaurant accepted it but has not marked it ready.'
      : order.status === 'ready' && !order.rider_id ? 'It is ready and waiting for a rider.'
      : order.status === 'ready' ? 'A rider is assigned and has not marked pickup yet.'
      : order.status === 'picked_up' ? 'A rider has picked it up and is delivering it.'
      : order.status === 'delivered' ? 'The order is marked delivered.' : '';
    answer = stage + (order.eta ? ' Its current ETA is ' + new Date(order.eta).toISOString() + '.'
      : order.status === 'delivered' ? '' : ' No ETA is recorded, so I cannot confirm a delivery time.');
  } else if (order.rider_location) {
    answer += ' The rider last reported at latitude ' + order.rider_location.lat + ', longitude ' + order.rider_location.lng + '.';
  } else if (order.rider_id) {
    answer += ' A rider is assigned, but no fresh location is available.';
  } else {
    answer += ' No rider is assigned yet.';
  }
  return res.json({
    answer,
    source: 'order_data',
    order_id: order.id,
    status: apiStatus(order.status),
    eta: order.eta || null,
    rider_location: order.rider_location || null,
    tool_calls: [{ name: 'get_order_facts', result: 'success' }],
  });
}));

router.get('/support/delays', authenticate(), authorize('admin'), asyncRoute(async (req, res) => {
  const result = await db.query(
    "SELECT id,rider_id,status,created_at,eta FROM orders WHERE status NOT IN ('delivered','cancelled') AND created_at<NOW()-INTERVAL '30 minutes' ORDER BY created_at LIMIT 200"
  );
  const orders = result.rows.map((order) => ({
    order_id: order.id, status: apiStatus(order.status), delay_type: classifyDelay(order),
    created_at: order.created_at, eta: order.eta,
  }));
  return res.json({ orders, count: orders.length });
}));

router.post('/support/orders/:id/classify-delay', authenticate(), authorize('admin'), asyncRoute(async (req, res) => {
  const id = req.params.id;
  if (!isValidUuid(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order id');
  const order = await tools.get_order_facts(id);
  if (!order) return sendError(res, 404, 'NOT_FOUND', 'Order not found');
  const delayType = classifyDelay(order);
  const result = await db.query(
    'INSERT INTO support_tickets(id,order_id,delay_type,notes,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,order_id,delay_type,created_at',
    [uuidv4(), id, delayType, JSON.stringify({ source: 'order_facts', status: order.status }), req.auth.id]
  );
  return res.status(201).json(result.rows[0]);
}));

module.exports = router;
