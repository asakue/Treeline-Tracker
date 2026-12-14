import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
dotenv.config();

// Drizzle CLI (migrations) must not carry a default database password in source.
const databaseUrl =
  process.env.DATABASE_URL ??
  (process.env.NODE_ENV === 'production' ? '' : 'postgres://localhost:5432/treeline_tracker');

if (!databaseUrl) {
  throw new Error('[drizzle] DATABASE_URL обязателен: передайте строку подключения через окружение');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
});
