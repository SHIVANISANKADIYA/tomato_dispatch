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
  const orderResult = await db.query("SELECT o.id,o.restaurant_id,COALESCE(r.lat,o.lat) AS lat,COALESCE(r.lng,o.lng) AS lng FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.id=$1 AND o.status='ready' AND o.rider_id IS NULL", [payload.order_id]);
  if (!orderResult.rows.length) return;
  const order = orderResult.rows[0];
  await db.query("UPDATE dispatch_offers SET status='expired',responded_at=NOW() WHERE order_id=$1 AND status='pending' AND expires_at<=NOW()", [order.id]);
  const pending = await db.query("SELECT id FROM dispatch_offers WHERE order_id=$1 AND status='pending' AND expires_at>NOW()", [order.id]);
  if (pending.rows.length) return;

  const triedResult = await db.query('SELECT rider_id FROM dispatch_offers WHERE order_id=$1', [order.id]);
  const tried = new Set(triedResult.rows.map(row => row.rider_id));
  const riders = await db.query('SELECT id,max_capacity FROM riders WHERE restaurant_id=$1 AND is_active=TRUE', [order.restaurant_id]);
  const eligible = new Map(riders.rows.map((rider) => [rider.id, Number(rider.max_capacity)]));
  const radiusKm = Number(process.env.DISPATCH_RADIUS_KM || 5);
  const nearby = await redis.sendCommand([
    'GEOSEARCH', 'riders:locations', 'FROMLONLAT', String(order.lng), String(order.lat),
    'BYRADIUS', String(radiusKm), 'km', 'ASC', 'WITHDIST',
  ]);
  const candidates = [];
  for (const [riderId, distanceValue] of nearby || []) {
    if (!eligible.has(riderId) || tried.has(riderId)) continue;
    const location = await redis.hGetAll('rider:' + riderId);
    if (!location.lat || Date.now()-Number(location.last_ping||0)>60_000) continue;
    candidates.push({id:riderId,max_capacity:eligible.get(riderId),distance:Number(distanceValue)});
  }
  candidates.sort((a,b)=>a.distance-b.distance);
  for (const candidate of candidates) {
    const client=await db.connect();
    try {
      await client.query('BEGIN');
      const locked=await client.query("SELECT id FROM orders WHERE id=$1 AND status='ready' AND rider_id IS NULL FOR UPDATE",[order.id]);
      if (!locked.rows.length) { await client.query('ROLLBACK'); return; }
      const riderLock=await client.query('SELECT id FROM riders WHERE id=$1 AND is_active=TRUE FOR UPDATE',[candidate.id]);
      if (!riderLock.rows.length) { await client.query('ROLLBACK'); continue; }
      const capacity=await client.query("SELECT (SELECT COUNT(*) FROM orders WHERE rider_id=$1 AND status IN ('ready','picked_up')) + (SELECT COUNT(*) FROM dispatch_offers WHERE rider_id=$1 AND status='pending' AND expires_at>NOW()) AS used",[candidate.id]);
      if (Number(capacity.rows[0].used)>=candidate.max_capacity) { await client.query('ROLLBACK'); continue; }
      const offerId=uuidv4();
      await client.query("INSERT INTO dispatch_offers(id,order_id,rider_id,expires_at) VALUES($1,$2,$3,NOW()+INTERVAL '30 seconds')",[offerId,order.id,candidate.id]);
      await client.query('COMMIT');
      console.log('Offer '+offerId+' sent to rider '+candidate.id+' for order '+order.id);
      return;
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>{});
      if (error.code==='23505') return;
      throw error;
    } finally { client.release(); }
  }
}

async function retryReadyOrders() {
  await db.query("UPDATE dispatch_offers SET status='expired',responded_at=NOW() WHERE status='pending' AND expires_at<=NOW()");
  const result=await db.query("SELECT id FROM orders WHERE status='ready' AND rider_id IS NULL ORDER BY ready_at DESC NULLS LAST LIMIT 100");
  for(const row of result.rows) await dispatch({order_id:row.id});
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
    try { await retryReadyOrders(); } catch (error) { console.error('Dispatch retry scan failed:', error); }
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
module.exports = { dispatch, distanceKm, publishOutbox, retryReadyOrders, start };
