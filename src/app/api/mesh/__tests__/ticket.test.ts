import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rateLimiter } from '@/core/security/api-security';

/**
 * The mesh ticket is the only way the browser learns the broker address: credentials must come from
 * server-only env, never from the client bundle, and must never be cached.
 */

const ORIGIN = 'http://localhost:3000';
const JWT_SECRET = 'mesh-ticket-integration-secret-32-chars';
let dataDirectory: string;

let handlers: {
  register: (req: NextRequest) => Promise<Response>;
  ticket: (req: NextRequest) => Promise<Response>;
  buildTicket: (env: Record<string, string | undefined>) => unknown;
  head: () => Promise<Response>;
};

function request(pathname: string, options: { method?: string; body?: unknown; cookie?: string } = {}) {
  const { method = 'GET', body, cookie } = options;
  return new NextRequest(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function cookieJar(response: Response): string {
  const raw = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  return raw
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.length > 0 && !pair.endsWith('='))
    .join('; ');
}

let sessionCookie = '';

beforeAll(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-mesh-test-'));
  process.env.TREELINE_DATA_DIR = dataDirectory;
  process.env.AUTH_JWT_SECRET = JWT_SECRET;
  delete (globalThis as { __treeline_auth_service__?: unknown }).__treeline_auth_service__;

  const [authRegister, mesh, ticketModule] = await Promise.all([
    import('../../auth/register/route'),
    import('../ticket/route'),
    import('@/infrastructure/mesh/broker-ticket'),
  ]);

  handlers = {
    register: authRegister.POST,
    ticket: mesh.GET,
    buildTicket: ticketModule.buildMeshTicket,
    head: mesh.HEAD,
  };

  const registration = await handlers.register(
    request('/api/auth/register', {
      method: 'POST',
      body: { email: 'mesh@treeline.app', password: 'bootstrap-pass' },
    })
  );
  expect(registration.status).toBe(201);
  sessionCookie = cookieJar(registration);
});

beforeEach(() => {
  rateLimiter.reset();
  delete process.env.MESH_BROKER_WS_URL;
  delete process.env.MQTT_USERNAME;
  delete process.env.MQTT_PASSWORD;
});

describe('GET /api/mesh/ticket', () => {
  it('rejects anonymous callers', async () => {
    process.env.MESH_BROKER_WS_URL = 'ws://broker:9001';
    const response = await handlers.ticket(request('/api/mesh/ticket'));
    expect(response.status).toBe(401);
  });

  it('answers 501 when the bridge is not configured', async () => {
    const response = await handlers.ticket(request('/api/mesh/ticket', { cookie: sessionCookie }));
    expect(response.status).toBe(501);
    expect((await response.json()).code).toBe('MESH_NOT_CONFIGURED');
    expect(await handlers.head()).toBeInstanceOf(Response);
    expect((await handlers.head()).status).toBe(501);
  });

  it('hands out the broker endpoint with no-store caching', async () => {
    process.env.MESH_BROKER_WS_URL = 'wss://mesh.example.org/mqtt';
    process.env.MQTT_USERNAME = 'treeline-bridge';
    process.env.MQTT_PASSWORD = 'bridge-secret';

    const response = await handlers.ticket(request('/api/mesh/ticket', { cookie: sessionCookie }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toMatch(/no-store/);

    const payload = await response.json();
    expect(payload.success).toBe(true);
    expect(payload.data).toMatchObject({
      url: 'wss://mesh.example.org/mqtt',
      username: 'treeline-bridge',
      password: 'bridge-secret',
      topicPrefix: 'treeline',
      channelId: 'LongFast',
    });
  });

  it('never leaks a non-WebSocket endpoint', async () => {
    // A raw MQTT/TCP URL cannot be dialled from a browser: the ticket must stay unavailable.
    expect(handlers.buildTicket({ MESH_BROKER_WS_URL: 'mqtt://broker:1883' })).toBeNull();
    expect(handlers.buildTicket({ MESH_BROKER_WS_URL: 'http://broker:9001' })).toBeNull();
    expect(handlers.buildTicket({})).toBeNull();
    expect(handlers.buildTicket({ MESH_BROKER_WS_URL: 'ws://broker:9001' })).toMatchObject({
      url: 'ws://broker:9001',
    });
  });
});
