const { EventEmitter } = require('node:events');
const redis = require('../api/redis');

const localEvents = new EventEmitter();
localEvents.setMaxListeners(0);
const CHANNEL = 'delivery:order-events';
let subscriber;

async function initSSE() {
  if (subscriber) return;
  subscriber = redis.duplicate();
  subscriber.on('error', (error) => console.error('Redis SSE subscriber error:', error));
  await subscriber.connect();
  await subscriber.subscribe(CHANNEL, (raw) => {
    try {
      const message = JSON.parse(raw);
      localEvents.emit(message.order_id, message);
    } catch (error) {
      console.error('Invalid SSE event:', error);
    }
  });
}

async function publishSSE(orderId, message) {
  await redis.publish(CHANNEL, JSON.stringify({
    ...message,
    order_id: orderId,
    timestamp: message.timestamp || new Date().toISOString(),
  }));
}

function subscribeOrder(orderId, listener) {
  localEvents.on(orderId, listener);
  return () => localEvents.off(orderId, listener);
}

module.exports = { initSSE, publishSSE, subscribeOrder };
