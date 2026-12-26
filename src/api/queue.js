const redis = require('./redis');

const STREAM = 'dispatch:orders';

async function enqueue(type, payload) {
  if (type !== 'dispatch') throw new Error(`Unsupported queue type: ${type}`);
  await redis.xAdd(STREAM, '*', { payload: JSON.stringify(payload) });
}

module.exports = { STREAM, enqueue };
