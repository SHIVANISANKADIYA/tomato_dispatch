const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { v4: uuidv4 } = require('uuid');
const db = require('./db');

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 64;
const TOKEN_TTL_SECONDS = 24 * 60 * 60;

function secret() {
  const value = process.env.JWT_SECRET;
  if (!value || Buffer.byteLength(value) < 32) throw new Error('JWT_SECRET must be set to at least 32 bytes');
  return value;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [algorithm, saltHex, hashHex] = stored.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (!salt.length || expected.length !== KEY_LENGTH) return false;
  const actual = await scrypt(password, salt, expected.length, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, expected);
}

function signToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: user.id, role: user.role, iat: now, exp: now + TOKEN_TTL_SECONDS }))
    .toString('base64url');
  const content = `${header}.${payload}`;
  const signature = crypto.createHmac('sha256', secret()).update(content).digest('base64url');
  return `${content}.${signature}`;
}

function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('Invalid or expired token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid or expired token');
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const content = `${encodedHeader}.${encodedPayload}`;
  const expected = crypto.createHmac('sha256', secret()).update(content).digest();
  let supplied;
  try {
    supplied = Buffer.from(encodedSignature, 'base64url');
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== 'HS256' || header.typ !== 'JWT' || typeof payload.sub !== 'string' ||
        !Number.isInteger(payload.exp) || payload.exp <= now || !Number.isInteger(payload.iat) || payload.iat > now + 60) {
      throw new Error('Invalid or expired token');
    }
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      throw new Error('Invalid or expired token');
    }
    return { id: payload.sub };
  } catch (_error) {
    throw new Error('Invalid or expired token');
  }
}

function publicUser(row) {
  return { id: row.id, actor_id: row.actor_id, email: row.email, name: row.name, phone: row.phone, role: row.role };
}

async function createDemoActorUser(client, role, actorId, name, phone = null) {
  const id = uuidv4();
  const email = `demo-${role}-${uuidv4()}@local.invalid`;
  const result = await client.query(
    'INSERT INTO app_users(id,email,password_hash,name,phone,role,actor_id) VALUES($1,$2,NULL,$3,$4,$5,$6) RETURNING *',
    [id, email, name, phone, role, actorId]
  );
  return { user: publicUser(result.rows[0]), token: signToken(result.rows[0]) };
}

async function bootstrapAdmin() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email && !password) return;
  if (!email || password.length < 12) throw new Error('Set both ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters');
  const existing = await db.query('SELECT id, role FROM app_users WHERE LOWER(email)=LOWER($1)', [email]);
  if (existing.rows.length) {
    if (existing.rows[0].role !== 'admin') throw new Error('ADMIN_EMAIL is already registered with a non-admin role');
    return;
  }
  await db.query(
    'INSERT INTO app_users(id,email,password_hash,name,role) VALUES($1,$2,$3,$4,$5)',
    [uuidv4(), email, await hashPassword(password), 'Administrator', 'admin']
  );
  console.log(`Bootstrapped admin account ${email}`);
}

module.exports = { hashPassword, verifyPassword, signToken, verifyToken, publicUser, createDemoActorUser, bootstrapAdmin };
