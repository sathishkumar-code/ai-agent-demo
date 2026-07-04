import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectDatabase, getDatabaseStatus } from './database';
import { createApp } from '../app';

/**
 * Exercises the real Mongoose connection path against an in-memory MongoDB —
 * standing in for the "start MongoDB, start the server" verification steps that
 * require a live database (connection log, db status, health endpoint).
 *
 * mongodb-memory-server downloads a mongod binary on first use. If that is not
 * possible (e.g. an offline CI sandbox), the tests skip rather than fail so the
 * overall suite stays green in every environment.
 */
describe('connectDatabase (integration)', () => {
  let mongod: MongoMemoryServer | undefined;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
    } catch (error) {
      console.warn(
        `Skipping MongoDB integration tests — could not start in-memory MongoDB: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }, 120_000);

  afterAll(async () => {
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  it("logs 'MongoDB connected to transport-care' and reports connected", async (context) => {
    const server = mongod;
    if (!server) return context.skip();

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });

    await connectDatabase(server.getUri('transport-care'));
    spy.mockRestore();

    expect(logs).toContain('MongoDB connected to transport-care');
    expect(getDatabaseStatus()).toBe('connected');
  });

  it('health endpoint reports { status: "ok", db: "connected" } once connected', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(createApp()).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'connected' });
  });
});
