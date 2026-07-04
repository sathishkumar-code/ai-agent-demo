import { createApp } from './app';
import { connectDatabase } from './config/database';
import { seedSuperAdmin } from './config/seed';
import { env } from './config/env';

async function start(): Promise<void> {
  await connectDatabase();
  await seedSuperAdmin();

  const app = createApp();

  app.listen(env.port, () => {
    console.log(`TransportCare API listening on port ${env.port}`);
  });
}

void start();
