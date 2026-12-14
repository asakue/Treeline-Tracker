/**
 * @fileoverview Integration tests for the CORS allowlist.
 *
 * Regression focus: the API must not advertise itself to arbitrary origins, and must not
 * advertise headers that used to switch rate limiting off.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createInMemoryRepositories } from '../../src/repositories/in-memory.repositories.js';
import { TokenService } from '../../src/auth/jwt.js';

const ALLOWED = 'https://app.treeline.example';
const FOREIGN = 'https://evil.example';

function buildApp(corsOrigins?: string[]) {
  const repos = createInMemoryRepositories();
  const tokenService = new TokenService(repos.tokens, 'cors-integration-secret-key-32chars!!');
  return createApp({ repos, tokenService, corsOrigins });
}

describe('CORS allowlist', () => {
  let app: any;

  beforeEach(() => {
    app = buildApp([ALLOWED]);
  });

  it('echoes the allowed origin and never uses a wildcard', async () => {
    const response = await request(app)
      .get('/api/v1/health')
      .set('Origin', ALLOWED)
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('withholds CORS headers from an unknown origin', async () => {
    const response = await request(app).get('/api/v1/health').set('Origin', FOREIGN);

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not advertise the removed rate-limit bypass headers', async () => {
    const preflight = await request(app)
      .options('/api/v1/teams')
      .set('Origin', ALLOWED)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type');

    const allowedHeaders = String(preflight.headers['access-control-allow-headers'] ?? '').toLowerCase();
    expect(allowedHeaders).not.toContain('x-emergency-priority');
    expect(allowedHeaders).not.toContain('x-ratelimit-bypass');
    expect(allowedHeaders).toContain('authorization');
  });

  it('falls back to the local frontend origin instead of any origin', async () => {
    const defaultApp = buildApp();

    const allowed = await request(defaultApp).get('/api/v1/health').set('Origin', 'http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    const denied = await request(defaultApp).get('/api/v1/health').set('Origin', FOREIGN);
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('still serves non-browser clients without an Origin header', async () => {
    const response = await request(app).get('/api/v1/health').expect(200);
    expect(response.body.status).toBe('ok');
  });
});
