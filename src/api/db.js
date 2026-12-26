const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on('error', (error) => console.error('Unexpected PostgreSQL pool error:', error));

module.exports = {
  query: (...args) => pool.query(...args),
  connect: () => pool.connect(),
  pool,
};
