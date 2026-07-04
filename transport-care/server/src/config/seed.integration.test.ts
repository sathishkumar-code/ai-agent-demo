import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { MongoMemoryServer } from 'mongodb-memory-server';

// Provide deterministic super-admin credentials regardless of the ambient .env.
vi.mock('./env', () => ({
  env: {
    superAdminUsername: 'superadmin',
    superAdminPassword: 'Admin@123',
  },
}));

import { seedSuperAdmin } from './seed';
import { User } from '../models/user';

/**
 * Exercises the first-startup super-admin seeding against an in-memory MongoDB,
 * covering the feature's verification steps: create-on-empty (with a bcrypt
 * $2b$12$ hash + log line) and idempotency on subsequent startups.
 *
 * mongodb-memory-server downloads a mongod binary on first use. If that is not
 * possible (offline sandbox), the tests skip rather than fail.
 */
describe('seedSuperAdmin (integration)', () => {
  let mongod: MongoMemoryServer | undefined;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping super-admin seed integration tests — could not start in-memory MongoDB: ${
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

  beforeEach(async () => {
    if (mongod) await User.deleteMany({});
  });

  it('creates a super_admin with a bcrypt $2b$12$ hash and logs on first startup', async (context) => {
    if (!mongod) return context.skip();

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });

    await seedSuperAdmin();
    spy.mockRestore();

    expect(logs).toContain('Super admin created: superadmin');

    const user = await User.findOne({ role: 'super_admin' });
    expect(user).not.toBeNull();
    expect(user?.username).toBe('superadmin');
    expect(user?.passwordHash).toMatch(/^\$2b\$12\$/);
    // Plain-text password must never be stored — only its bcrypt hash.
    expect(user?.passwordHash).not.toBe('Admin@123');
    expect(await bcrypt.compare('Admin@123', user?.passwordHash ?? '')).toBe(true);
  });

  it('does not create a duplicate or log again on subsequent startups', async (context) => {
    if (!mongod) return context.skip();

    await seedSuperAdmin();

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });

    await seedSuperAdmin();
    spy.mockRestore();

    expect(logs).not.toContain('Super admin created: superadmin');
    expect(await User.countDocuments({ role: 'super_admin' })).toBe(1);
  });
});
