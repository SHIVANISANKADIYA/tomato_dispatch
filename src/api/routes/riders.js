const express = require('express');
const redis = require('../redis');
const db = require('../db');
const { asyncRoute, validCoordinates, isValidUuid, orderFromRow } = require('../utils');
const { publishSSE } = require('../../realtime/sse');
const { authenticate, authorize } = require('../middleware/auth');
const { sendError } = require('../errors');

const router = express.Router();

router.post('/riders/:id/location', authenticate(), authorize('rider'), asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { lat, lng, accuracy } = req.body || {};
  if (!isValidUuid(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider id');
  if (req.auth.actor_id !== id) return sendError(res, 403, 'FORBIDDEN', 'Riders can update only their own location');
  if (!validCoordinates(lat, lng) || (accuracy !== undefined && (!Number.isFinite(Number(accuracy)) || Number(accuracy) < 0))) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Valid lat, lng and non-negative accuracy are required');
  }
  const rider = await db.query('SELECT id FROM riders WHERE id=$1 AND is_active=TRUE', [id]);
  if (!rider.rows.length) return sendError(res, 404, 'NOT_FOUND', 'Active rider not found');
  const pingAt = Date.now();
  await redis.hSet('rider:' + id, { lat: String(lat), lng: String(lng), accuracy: String(accuracy || 0), last_ping: String(pingAt) });
  await redis.expire('rider:' + id, 60);
  await redis.geoAdd('riders:locations', { longitude: Number(lng), latitude: Number(lat), member: id });
  await redis.zAdd('riders:last_seen', { score: pingAt, value: id });
  const activeOrders = await redis.hGetAll('rider:' + id + ':orders');
  for (const orderId of Object.keys(activeOrders)) {
    const orderResult = await db.query('SELECT lat,lng FROM orders WHERE id=$1 AND rider_id=$2', [orderId, id]);
    if (!orderResult.rows.length) continue;
    const target = orderResult.rows[0];
    const rad = (v) => v * Math.PI / 180;
    const dLat = rad(Number(target.lat)-Number(lat)), dLng = rad(Number(target.lng)-Number(lng));
    const h = Math.sin(dLat/2)**2 + Math.cos(rad(Number(lat))) * Math.cos(rad(Number(target.lat))) * Math.sin(dLng/2)**2;
    const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1-h));
    const eta = new Date(Date.now() + Math.ceil(distanceKm/25*60) * 60000);
    await db.query('UPDATE orders SET eta=$1 WHERE id=$2', [eta, orderId]);
    await publishSSE(orderId, { type:'location_update', rider_id:id, lat:Number(lat), lng:Number(lng), eta:eta.toISOString() });
  }
  return res.json({ status: 'ok' });
}));

router.get('/riders/:id/offers', authenticate(), authorize('rider'), asyncRoute(async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider id');
  if (req.auth.actor_id !== id) return sendError(res, 403, 'FORBIDDEN', 'Riders can view only their own offers');
  const offersData = await db.query("SELECT id AS offer_id,order_id,expires_at FROM dispatch_offers WHERE rider_id=$1 AND status='pending' AND expires_at>NOW() ORDER BY created_at", [id]);
  return res.json({ offers: offersData.rows });
}));

router.post('/riders/:id/offers/:offerId/accept', authenticate(), authorize('rider'), asyncRoute(async (req, res) => {
  const { id:riderId, offerId }=req.params;
  if(!isValidUuid(riderId)||!isValidUuid(offerId))return sendError(res,400,'VALIDATION_ERROR','Invalid rider or offer id');
  if(req.auth.actor_id!==riderId)return sendError(res,403,'FORBIDDEN','Riders can accept only their own offers');
  const client=await db.connect();let order;
  try{
    await client.query('BEGIN');
    const offerResult=await client.query('SELECT * FROM dispatch_offers WHERE id=$1 AND rider_id=$2 FOR UPDATE',[offerId,riderId]);
    if(!offerResult.rows.length){await client.query('ROLLBACK');return sendError(res,404,'NOT_FOUND','Offer not found');}
    const offer=offerResult.rows[0];
    if(offer.status==='accepted'){
      const existingOrder=await client.query('SELECT * FROM orders WHERE id=$1',[offer.order_id]);
      await client.query('COMMIT');
      if(existingOrder.rows[0]?.rider_id===riderId)return res.json({status:'ok',order:orderFromRow(existingOrder.rows[0])});
      return sendError(res,409,'ORDER_UNAVAILABLE','Offer was accepted by another rider');
    }
    if(offer.status!=='pending'||new Date(offer.expires_at)<=new Date()){
      if(offer.status==='pending')await client.query("UPDATE dispatch_offers SET status='expired',responded_at=NOW() WHERE id=$1",[offerId]);
      await client.query('COMMIT');return sendError(res,409,'OFFER_EXPIRED','Offer expired or is no longer available');
    }
    const locked=await client.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[offer.order_id]);
    if(!locked.rows.length||locked.rows[0].status!=='ready'||locked.rows[0].rider_id){
      await client.query("UPDATE dispatch_offers SET status='expired',responded_at=NOW() WHERE id=$1",[offerId]);
      await client.query('COMMIT');return sendError(res,409,'ORDER_UNAVAILABLE','Order is no longer available');
    }
    const rider=await client.query('SELECT max_capacity FROM riders WHERE id=$1 AND is_active=TRUE FOR UPDATE',[riderId]);
    if(!rider.rows.length){await client.query('ROLLBACK');return sendError(res,404,'NOT_FOUND','Active rider not found');}
    const used=await client.query("SELECT (SELECT COUNT(*) FROM orders WHERE rider_id=$1 AND status IN ('ready','picked_up')) + (SELECT COUNT(*) FROM dispatch_offers WHERE rider_id=$1 AND status='pending' AND expires_at>NOW() AND id<>$2) AS used",[riderId,offerId]);
    if(Number(used.rows[0].used)>=Number(rider.rows[0].max_capacity)){
      await client.query("UPDATE dispatch_offers SET status='expired',responded_at=NOW() WHERE id=$1",[offerId]);
      await client.query('COMMIT');return sendError(res,409,'RIDER_CAPACITY_REACHED','Rider capacity is full');
    }
    const updated=await client.query('UPDATE orders SET rider_id=$1,assigned_at=COALESCE(assigned_at,NOW()) WHERE id=$2 RETURNING *',[riderId,offer.order_id]);
    await client.query("UPDATE dispatch_offers SET status=CASE WHEN id=$1 THEN 'accepted' ELSE 'expired' END,responded_at=NOW() WHERE order_id=$2 AND status='pending'",[offerId,offer.order_id]);
    await client.query('COMMIT');order=orderFromRow(updated.rows[0]);
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
  await redis.setEx('order:'+order.id,86400,JSON.stringify(order));
  await redis.hSet('rider:'+riderId+':orders',{[order.id]:'1'});
  await publishSSE(order.id,{type:'assigned',rider_id:riderId,order});
  return res.json({status:'ok',order});
}));

module.exports = router;
