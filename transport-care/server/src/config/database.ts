import mongoose from 'mongoose';
import { env } from './env';

/**
 * Connects Mongoose to the configured MongoDB instance. On success it logs the
 * database name. If the URI is missing or the server is unreachable, it logs the
 * error and terminates the process with a non-zero exit code — the app cannot
 * function without its database.
 */
export async function connectDatabase(uri: string = env.mongoUri): Promise<void> {
  if (!uri) {
    console.error('MONGODB_URI is not set — cannot connect to MongoDB.');
    process.exit(1);
  }

  try {
    // Fail fast (5s) instead of the default 30s server-selection timeout so an
    // unreachable database surfaces quickly on startup.
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log(`MongoDB connected to ${conn.connection.name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`MongoDB connection error: ${message}`);
    process.exit(1);
  }
}

/** Current Mongoose connection state, surfaced by the health endpoint. */
export function getDatabaseStatus(): 'connected' | 'disconnected' {
  return mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
}
