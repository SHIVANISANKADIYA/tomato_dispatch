require('dotenv').config();
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');
const fs = require('node:fs');
const db = require('./db');
const redis = require('./redis');
const ordersRouter = require('./routes/orders');
const ridersRouter = require('./routes/riders');
const paymentsRouter = require('./routes/payments');
const supportRouter = require('./routes/support');
const evalRouter = require('./routes/eval');
const { initSSE } = require('../realtime/sse');
const auth = require('./auth');
const authRouter = require('./routes/auth');
const adminRouter = require('./routes/admin');
const { sendError } = require('./errors');

const app = express();
const openapiPath = path.resolve(__dirname, '../../config/openapi.yaml');
const openapi = YAML.parse(fs.readFileSync(openapiPath, 'utf8'));

app.disable('x-powered-by');
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map((value) => value.trim()) : true }));
app.use(express.json({ limit: '1mb', verify: (req, res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
app.get('/openapi.json', (req, res) => res.json(openapi));
app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    await redis.ping();
    return res.json({ status: 'ok', dependencies: { postgres: 'ok', redis: 'ok' } });
  } catch (error) {
    return sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A required backend dependency is unavailable');
  }
});

app.use('/api', authRouter, adminRouter, ordersRouter, ridersRouter, paymentsRouter, supportRouter);
if (process.env.ENABLE_TEST_HOOK === 'true') app.use('/api', evalRouter);
app.use((req, res) => sendError(res, 404, 'NOT_FOUND', 'Endpoint not found'));
app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  const code = status === 400 ? 'BAD_REQUEST' : status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL_ERROR';
  const message = status >= 500 && process.env.NODE_ENV === 'production' ? 'Internal server error' : error.message;
  return sendError(res, status, code, message);
});

async function start() {
  if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET) < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 bytes');
  }
  if (!redis.isOpen) await redis.connect();
  await db.query('SELECT 1');
  await db.migrate();
  await auth.bootstrapAdmin();
  await initSSE();
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, () => console.log(`API listening on http://localhost:${port}; Swagger UI at /docs`));
  const shutdown = async () => {
    server.close(async () => {
      await redis.quit().catch(() => {});
      await db.pool.end().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (require.main === module) start().catch((error) => { console.error('API startup failed:', error); process.exit(1); });
module.exports = { app, start };
