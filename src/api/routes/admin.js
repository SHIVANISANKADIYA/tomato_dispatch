const express = require('express');
const crypto = require('node:crypto');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { asyncRoute, isValidUuid } = require('../utils');
const { sendError } = require('../errors');
const { authenticate, authorize } = require('../middleware/auth');
const { hashPassword } = require('../auth');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.get('/admin/riders/restaurants', authenticate(), authorize('admin'), asyncRoute(async (_req, res) => {
  const result = await db.query('SELECT id,name FROM restaurants ORDER BY name');
  return res.json({ restaurants: result.rows });
}));

router.post('/admin/riders', authenticate(), authorize('admin'), asyncRoute(async (req, res) => {
  const { name, email, phone, restaurant_id: restaurantId, capacity = 2 } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
  if (!cleanName || cleanName.length > 255 || !EMAIL_RE.test(cleanEmail) || cleanEmail.length > 255 ||
      !cleanPhone || cleanPhone.length > 20 || !/^\+?[0-9().\-\s]{7,20}$/.test(cleanPhone) ||
      !isValidUuid(restaurantId) || !Number.isFinite(Number(capacity)) || Number(capacity) < 1 || Number(capacity) > 10) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Provide rider name, valid email, phone number, restaurant_id, and capacity from 1 to 10');
  }
  const client = await db.connect();
  const riderId = uuidv4();
  const userId = uuidv4();
  const temporaryPassword = crypto.randomBytes(18).toString('base64url');
  try {
    await client.query('BEGIN');
    const restaurant = await client.query('SELECT id FROM restaurants WHERE id=$1', [restaurantId]);
    if (!restaurant.rows.length) {
      await client.query('ROLLBACK');
      return sendError(res, 404, 'NOT_FOUND', 'Restaurant not found');
    }
    await client.query(
      'INSERT INTO riders(id,restaurant_id,name,phone,max_capacity,is_active) VALUES($1,$2,$3,$4,$5,TRUE)',
      [riderId, restaurantId, cleanName, cleanPhone, Number(capacity)]
    );
    const user = await client.query(
      'INSERT INTO app_users(id,email,password_hash,name,phone,role,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,email,name,phone,role,actor_id',
      [userId, cleanEmail, await hashPassword(temporaryPassword), cleanName, cleanPhone, 'rider', riderId]
    );
    await client.query('COMMIT');
    return res.status(201).json({ rider: { ...user.rows[0], capacity: Number(capacity) }, temporary_password: temporaryPassword });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return sendError(res, 409, 'EMAIL_TAKEN', 'An account with this email already exists');
    throw error;
  } finally {
    client.release();
  }
}));

module.exports = router;
