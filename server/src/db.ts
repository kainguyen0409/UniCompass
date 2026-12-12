// Use the standard PostgreSQL environment variables for another machine or host.

import pg from "pg";
import { env } from "./env.js";
import { logError } from "./lib/logError.js";

const pool = new pg.Pool(env.DATABASE_URL ? { connectionString: env.DATABASE_URL } : {
  database: env.PGDATABASE,
  host: env.PGHOST,
  port: env.PGPORT,
  user: env.PGUSER,
  password: env.PGPASSWORD
});
pool.on("error", error => logError("database_pool", error));

export default pool;
