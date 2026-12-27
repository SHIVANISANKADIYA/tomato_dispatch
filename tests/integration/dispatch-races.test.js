const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const base = (process.env.TEST_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const webhookSecret = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';

async function call(path, { method = 'GET', token, body, headers = {} } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { response, data };
}

test('dispatch race keeps one offer per order and rider capacity within bounds', async () => {
  const actorResponse = await call('/api/eval/actors', {
    method: 'POST',
    body: { riders: 2, restaurants: 1, customers: 4, rider_capacity: 2, near: { lat: 17.44, lng: 78.38 } },
  });
  assert.equal(actorResponse.response.status, 201, JSON.stringify(actorResponse.data));
  const actors = actorResponse.data;
  const restaurant = actors.restaurants[0];
  const riders = actors.riders;
  const customers = actors.customers;

  for (const rider of riders) {
    const ping = await call('/api/riders/' + rider.id + '/location', {
      method: 'POST', token: rider.token, body: { lat: 17.44, lng: 78.38 },
    });
    assert.equal(ping.response.status, 200, JSON.stringify(ping.data));
  }

  const key = 'race-idempotency-' + crypto.randomUUID();
  const customer = customers[0];
  const samePayload = {
    restaurant_id: restaurant.id, items: [{ name: 'same key', quantity: 1, price: 250 }],
    delivery_address: 'Idempotency race', lat: 17.44, lng: 78.38, total: 250,
  };
  const duplicateCalls = await Promise.all(Array.from({ length: 12 }, () => call('/api/orders', {
    method: 'POST', token: customer.token, headers: { 'Idempotency-Key': key }, body: samePayload,
  })));
  assert.ok(duplicateCalls.every(({ response }) => response.status === 200 || response.status === 201));
  assert.equal(new Set(duplicateCalls.map(({ data }) => data.id)).size, 1);
  const cancelled = await call('/api/orders/' + duplicateCalls[0].data.id + '/status', {
    method: 'POST', token: customer.token, body: { status: 'CANCELLED' },
  });
  assert.equal(cancelled.response.status, 200, JSON.stringify(cancelled.data));

  const orders = [];
  for (let i = 0; i < 4; i++) {
    const orderCustomer = customers[i % customers.length];
    const payload = {
      restaurant_id: restaurant.id, items: [{ name: 'race-test meal', quantity: 1, price: 250 }],
      delivery_address: 'Dispatch race test', lat: 17.44, lng: 78.38, total: 250,
    };
    const created = await call('/api/orders', {
      method: 'POST', token: orderCustomer.token, headers: { 'Idempotency-Key': 'race-' + crypto.randomUUID() }, body: payload,
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const order = created.data;
    assert.equal(order.status, 'PLACED');
    orders.push({ ...order, customer: orderCustomer });

    const event = { id: 'it-' + crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } };
    const raw = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto.createHmac('sha256', webhookSecret).update(String(timestamp) + '.').update(raw).digest('hex');
    const payment = await fetch(base + '/api/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': 't=' + timestamp + ',v1=' + signature },
      body: raw,
    });
    assert.equal(payment.status, 200, await payment.text());

    for (const status of ['ACCEPTED', 'READY']) {
      const moved = await call('/api/orders/' + order.id + '/status', {
        method: 'POST', token: restaurant.token, body: { status },
      });
      assert.equal(moved.response.status, 200, JSON.stringify(moved.data));
    }
  }

  const end = Date.now() + 20_000;
  let offers = [];
  while (Date.now() < end) {
    offers = [];
    for (const rider of riders) {
      const result = await call('/api/riders/' + rider.id + '/offers', { token: rider.token });
      assert.equal(result.response.status, 200, JSON.stringify(result.data));
      for (const offer of result.data.offers) offers.push({ rider, offer });
    }
    if (offers.length >= 4) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.equal(offers.length, 4, 'two riders with capacity two should reserve four offers');
  assert.equal(new Set(offers.map(({ offer }) => offer.order_id)).size, offers.length, 'an order must never have two active offers');

  const accepts = await Promise.all(offers.flatMap(({ rider, offer }) =>
    Array.from({ length: 3 }, () => call('/api/riders/' + rider.id + '/offers/' + offer.offer_id + '/accept', {
      method: 'POST', token: rider.token, body: {},
    }))
  ));
  assert.ok(accepts.every(({ response }) => response.status === 200),
    JSON.stringify(accepts.map(({ response, data }) => [response.status, data])));

  const counts = new Map(riders.map((rider) => [rider.id, 0]));
  for (const { rider, offer } of offers) {
    const order = orders.find((candidate) => candidate.id === offer.order_id);
    assert.ok(order, 'offer should refer to an order created by this test');
    const fetched = await call('/api/orders/' + offer.order_id, { token: order.customer.token });
    assert.equal(fetched.response.status, 200, JSON.stringify(fetched.data));
    assert.equal(fetched.data.rider_id, rider.id);
    counts.set(rider.id, counts.get(rider.id) + 1);
  }
  assert.ok([...counts.values()].every((count) => count <= 2), 'rider capacity must not be exceeded');
  for (const { rider, offer } of offers) {
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      const moved = await call('/api/orders/' + offer.order_id + '/status', {
        method: 'POST', token: rider.token, body: { status },
      });
      assert.equal(moved.response.status, 200, JSON.stringify(moved.data));
    }
  }
});
