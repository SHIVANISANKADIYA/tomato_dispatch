const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const redis = require('../redis');
const { asyncRoute } = require('../utils');
const auth = require('../auth');
const { sendError } = require('../errors');

const router = express.Router();

router.post('/eval/actors', asyncRoute(async (req, res) => {
  const { riders: riderCount, restaurants: restaurantCount, customers: customerCount, near, customer, rider_capacity: capacity = 2 } = req.body || {};
  if (![riderCount, restaurantCount, customerCount].every((n) => Number.isInteger(n) && n > 0 && n <= 100) || !Number.isFinite(Number(capacity)) || Number(capacity) <= 0) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'riders, restaurants, customers must be integers from 1 to 100; capacity must be positive');
  }
  if (customer !== undefined && (!customer || typeof customer.name !== 'string' || !customer.name.trim() || customer.name.length > 255 ||
      typeof customer.email !== 'string' || !customer.email.trim() || customer.email.length > 255 ||
      typeof customer.phone !== 'string' || !customer.phone.trim() || customer.phone.length > 20)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'customer must include a name, email, and phone within supported lengths');
  }
  const baseLat = Number(near?.lat ?? 40.7128); const baseLng = Number(near?.lng ?? -74.0060);
  if (baseLat < -90 || baseLat > 90 || baseLng < -180 || baseLng > 180) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid near coordinates');
  const client = await db.connect();
  const result = { riders: [], restaurants: [], customers: [] };
  try {
    await client.query('BEGIN');
    for (let i = 0; i < restaurantCount; i++) {
      const id = uuidv4();
      await client.query('INSERT INTO restaurants(id,name,lat,lng) VALUES($1,$2,$3,$4)', [id, `Test Restaurant ${i + 1}`, baseLat, baseLng]);
      const identity = await auth.createDemoActorUser(client, 'restaurant', id, `Test Restaurant ${i + 1}`);
      result.restaurants.push({ id, token: identity.token });
    }
    for (let i = 0; i < riderCount; i++) {
      const id = uuidv4(); const restaurant = result.restaurants[i % result.restaurants.length];
      await client.query('INSERT INTO riders(id,restaurant_id,name,phone,max_capacity,is_active) VALUES($1,$2,$3,$4,$5,TRUE)', [id, restaurant.id, `Test Rider ${i + 1}`, `555-${String(1000 + i).padStart(4, '0')}`, capacity]);
      const lat = baseLat + (Math.random() - 0.5) * 0.02; const lng = baseLng + (Math.random() - 0.5) * 0.02;
      await redis.hSet(`rider:${id}`, { lat: String(lat), lng: String(lng), last_ping: String(Date.now()) });
      await redis.expire(`rider:${id}`, 30);
      const identity = await auth.createDemoActorUser(client, 'rider', id, `Test Rider ${i + 1}`, `555-${String(1000 + i).padStart(4, '0')}`);
      result.riders.push({ id, token: identity.token, capacity: Number(capacity) });
    }
    for (let i = 0; i < customerCount; i++) {
      const id = uuidv4();
      const details = i === 0 && customer;
      await client.query('INSERT INTO customers(id,name,email,phone) VALUES($1,$2,$3,$4)', [
        id,
        details ? customer.name.trim() : `Test Customer ${i + 1}`,
        details ? customer.email.trim() : `customer${i + 1}@test.local`,
        details ? customer.phone.trim() : `555-${String(5000 + i).padStart(4, '0')}`,
      ]);
      const identity = await auth.createDemoActorUser(client, 'customer', id,
        details ? customer.name.trim() : `Test Customer ${i + 1}`,
        details ? customer.phone.trim() : `555-${String(5000 + i).padStart(4, '0')}`);
      result.customers.push({ id, token: identity.token });
    }
    await client.query('COMMIT');
    return res.status(201).json(result);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}));

module.exports = router;
