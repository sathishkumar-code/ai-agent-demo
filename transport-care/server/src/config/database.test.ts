import { describe, it, expect } from 'vitest';
import { getDatabaseStatus } from './database';

describe('getDatabaseStatus', () => {
  it("reports 'disconnected' when Mongoose has no active connection", () => {
    // No connectDatabase() call is made in the test context, so the default
    // connection is idle and the helper must report it as disconnected.
    expect(getDatabaseStatus()).toBe('disconnected');
  });
});
