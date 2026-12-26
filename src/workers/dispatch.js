require('dotenv').config();
const { v4: uuidv4 } = require('uuid');
const redis = require('../api/redis');
const db = require('../api/db');
const { STREAM } = require('../api/queue');

const GROUP = 'dispatch-workers';
const CONSUMER = `${process.env.HOSTNAME || 'worker'}-${process.pid}`;

function distanceKm(aLat, aLng, bLat, bLng) {
  const rad = (value) => value * Math.PI / 180;
  const dLat = rad(bLat - aLat); const dLng = rad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

async function dispatch(payload) {
  const orderResult = await db.query('SELECT status FROM orders WHERE id=$1', [payload.order_id]);
  if (!orderResult.rows.length || orderResult.rows[0].status !== 'pending') return;
  const riders = await db.query('SELECT id, max_capacity FROM riders WHERE restaurant_id=$1 AND is_active=TRUE', [payload.restaurant_id]);
  const candidates = [];
  for (const rider of riders.rows) {
    const location = await redis.hGetAll(`rider:${rider.id}`);
    if (!location.lat || Date.now() - Number(location.last_ping || 0) > 30_000) continue;
    const active = await redis.hGetAll(`rider:${rider.id}:orders`);
    const offers = await redis.hGetAll(`rider:${rider.id}:pending_offers`);
    const load = Object.keys(active).length + Object.keys(offers).length;
    if (load >= Number(rider.max_capacity)) continue;
    candidates.push({ id: rider.id, load, distance: distanceKm(Number(payload.lat), Number(payload.lng), Number(location.lat), Number(location.lng)) });
  }
  candidates.sort((a, b) => a.load - b.load || a.distance - b.distance);
  const chosen = candidates[0];
  if (!chosen) {
    console.warn(`No available rider for order ${payload.order_id}`);
    return;
  }
  const pending = await redis.hGetAll(`rider:${chosen.id}:pending_offers`);
  if (Object.values(pending).includes(payload.order_id)) return;
  const claimed = await redis.set(`dispatch:offer-created:${payload.order_id}`, chosen.id, { NX: true, EX: 3600 });
  if (!claimed) return;
  const offerId = uuidv4();
  await redis.hSet(`rider:${chosen.id}:pending_offers`, { [offerId]: payload.order_id });
  console.log(`Offer ${offerId} created for rider ${chosen.id}, order ${payload.order_id}`);
}

async function publishOutbox() {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const pending = await client.query(
      'SELECT id, event_type, payload FROM outbox_events WHERE published_at IS NULL ORDER BY id LIMIT 25 FOR UPDATE SKIP LOCKED'
    );
    for (const event of pending.rows) {
      if (event.event_type !== 'dispatch') {
        console.warn(`Unknown outbox event type ${event.event_type} (id ${event.id})`);
        continue;
      }
      await redis.xAdd(STREAM, '*', { payload: JSON.stringify(event.payload) });
      await client.query('UPDATE outbox_events SET published_at=NOW() WHERE id=$1', [event.id]);
    }
    await client.query('COMMIT');
    return pending.rows.length;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function start() {
  if (!redis.isOpen) await redis.connect();
  await db.query('SELECT 1');
  try { await redis.xGroupCreate(STREAM, GROUP, '0', { MKSTREAM: true }); }
  catch (error) { if (!String(error.message).includes('BUSYGROUP')) throw error; }
  console.log(`Dispatch worker ${CONSUMER} is listening`);
  while (true) {
    try { await publishOutbox(); }
    catch (error) { console.error('Outbox publish failed:', error); }
    const batches = await redis.xReadGroup(GROUP, CONSUMER, [{ key: STREAM, id: '>' }], { COUNT: 10, BLOCK: 5000 });
    if (!batches) continue;
    for (const batch of batches) {
      for (const message of batch.messages) {
        try {
          await dispatch(JSON.parse(message.message.payload));
          await redis.xAck(STREAM, GROUP, message.id);
        } catch (error) {
          console.error(`Dispatch job ${message.id} failed:`, error);
          await redis.xAdd('dispatch:dead-letter', '*', {
            source_id: message.id,
            payload: message.message.payload || '',
            error: String(error.message || error).slice(0, 1000),
          });
          await redis.xAck(STREAM, GROUP, message.id);
        }
      }
    }
  }
}

if (require.main === module) start().catch((error) => { console.error('Worker startup failed:', error); process.exit(1); });
module.exports = { dispatch, distanceKm, publishOutbox, start };
