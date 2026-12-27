const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const pool = new Pool({connectionString:process.env.DATABASE_URL,max:Number(process.env.PG_POOL_MAX||10),idleTimeoutMillis:30000,connectionTimeoutMillis:5000});
pool.on('error',error=>console.error('Unexpected PostgreSQL pool error:',error));
async function migrate(){const schema=path.resolve(__dirname,'../../database/init/001_schema.sql');await pool.query(fs.readFileSync(schema,'utf8'));const folder=path.resolve(__dirname,'../../database/migrations');const files=fs.readdirSync(folder).filter(name=>/^\d+_.+\.sql$/.test(name)).sort();for(const file of files)await pool.query(fs.readFileSync(path.join(folder,file),'utf8'));}
module.exports={query:(...args)=>pool.query(...args),connect:()=>pool.connect(),migrate,pool};
