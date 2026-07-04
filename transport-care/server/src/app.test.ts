import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from './app';

describe('GET /api/health', () => {
  it('returns 200 with status ok and a db connection state', async () => {
    const res = await request(createApp()).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    // No MongoDB is connected in the unit-test context, so the reported db
    // state is 'disconnected'. The endpoint always exposes the field.
    expect(res.body.db).toBe('disconnected');
  });
});
