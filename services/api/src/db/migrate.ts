import { PostgresApiRepository } from './postgres-repository.js';

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('[mirro-migrate] DATABASE_URL is required');
    process.exit(1);
  }
  const repo = new PostgresApiRepository(databaseUrl);
  try {
    await repo.runMigrations();
    console.log('[mirro-migrate] Schema migrations applied successfully');
  } finally {
    await repo.close();
  }
}

main().catch((err) => {
  console.error('[mirro-migrate] Migration failed:', err);
  process.exit(1);
});
