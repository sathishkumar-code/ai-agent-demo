import { createServer } from 'http';
import { createApp } from './app';
import { createSocketServer } from './socket/socketServer';
import { connectDatabase } from './config/database';
import { seedSuperAdmin } from './config/seed';
import { env } from './config/env';

async function start(): Promise<void> {
  await connectDatabase();
  await seedSuperAdmin();

  const app = createApp();

  // Wrap Express in a raw HTTP server so Socket.IO can share the same port.
  const httpServer = createServer(app);
  createSocketServer(httpServer);

  httpServer.listen(env.port, () => {
    console.log(`TransportCare API listening on port ${env.port}`);
    console.log('Socket.IO attached to HTTP server (path /socket.io)');
  });
}

void start();
