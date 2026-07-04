import express, { type Express } from 'express';
import cors from 'cors';
import { getDatabaseStatus } from './config/database';

/**
 * Builds the Express application. Kept separate from the HTTP listener so tests
 * can exercise routes (via supertest) without binding to a port.
 */
export function createApp(): Express {
  const app = express();

  app.use(cors());
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok', db: getDatabaseStatus() });
  });

  return app;
}
