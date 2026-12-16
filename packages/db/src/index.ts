import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

export const pool = new Pool({ connectionString, max: 10 });
export const db = drizzle({ client: pool, schema });
export type DB = typeof db;

export * from "./schema";
export { and, asc, desc, eq, gte, lt } from "drizzle-orm";
