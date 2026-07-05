import express, { type Express } from 'express';
import cors from 'cors';
import { getDatabaseStatus } from './config/database';
import { authRouter } from './routes/authRoutes';
import { facilityRouter } from './routes/facilityRoutes';
import { staffRouter } from './routes/staffRoutes';
import { residentRouter } from './routes/residentRoutes';
import { transportRouter } from './routes/transportRoutes';
import { notificationRouter } from './routes/notificationRoutes';
import { dashboardRouter } from './routes/dashboardRoutes';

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

  app.use('/api/auth', authRouter);
  app.use('/api/facilities', facilityRouter);
  app.use('/api/staff', staffRouter);
  app.use('/api/residents', residentRouter);
  app.use('/api/transports', transportRouter);
  app.use('/api/notifications', notificationRouter);
  app.use('/api/dashboard', dashboardRouter);

  return app;
}
