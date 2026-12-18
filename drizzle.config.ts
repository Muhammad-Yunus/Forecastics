import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const host = process.env['PGHOST'] || 'localhost';
const port = Number(process.env['PGPORT'] || 5432);
const user = process.env['PGUSER'] || 'foresense';
const password = process.env['PGPASSWORD'] || '';
const database = process.env['PGDATABASE'] || 'foresense';

export default defineConfig({
  schema: './server/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    host,
    port,
    user,
    password,
    database,
    ssl: false,
  },
  verbose: true,
});
