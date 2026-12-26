const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { asyncRoute } = require('../utils');
const { sendError } = require('../errors');
const { authenticate } = require('../middleware/auth');
const { hashPassword, verifyPassword, signToken, publicUser } = require('../auth');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.post('/auth/register', asyncRoute(async (req, res) => {
  const { email, password, name, phone, role } = req.body || {};
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(normalizedEmail) || normalizedEmail.length > 255 || typeof password !== 'string' ||
      password.length < 12 || password.length > 200 || typeof name !== 'string' || !name.trim() || name.trim().length > 255 ||
      (phone !== undefined && (typeof phone !== 'string' || phone.length > 20))) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Provide a valid email, a password of 12–200 characters, a name, and an optional phone of at most 20 characters');
  }
  if (role !== undefined && role !== 'customer') {
    return sendError(res, 403, 'ROLE_SELF_ASSIGNMENT_DISABLED', 'Self-registration is limited to the customer role');
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const customerId = uuidv4();
    const userId = uuidv4();
    await client.query('INSERT INTO customers(id,name,email,phone) VALUES($1,$2,$3,$4)', [customerId, name.trim(), normalizedEmail, phone?.trim() || null]);
    const created = await client.query(
      'INSERT INTO app_users(id,email,password_hash,name,phone,role,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [userId, normalizedEmail, await hashPassword(password), name.trim(), phone?.trim() || null, 'customer', customerId]
    );
    await client.query('COMMIT');
    const user = publicUser(created.rows[0]);
    return res.status(201).json({ user, token: signToken(user) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return sendError(res, 409, 'EMAIL_TAKEN', 'An account with this email already exists');
    throw error;
  } finally {
    client.release();
  }
}));

router.post('/auth/login', asyncRoute(async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  if (!EMAIL_RE.test(email) || typeof password !== 'string' || password.length > 200) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Valid email and password are required');
  }
  const result = await db.query('SELECT * FROM app_users WHERE LOWER(email)=LOWER($1) AND is_active=TRUE', [email]);
  const user = result.rows[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return sendError(res, 401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  const safeUser = publicUser(user);
  return res.json({ user: safeUser, token: signToken(safeUser) });
}));

router.get('/auth/me', authenticate(), (req, res) => {
  const { token: _token, ...user } = req.auth;
  return res.json({ user });
});

module.exports = router;
