import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rateLimiter } from '@/core/security/api-security';

/**
 * HTTP-level contract of the durable server store:
 * a created group must hit the disk, pagination must be explicit (no silent truncation) and
 * stale writes must be rejected with 409 instead of overwriting somebody else's edit.
 */

const ORIGIN = 'http://localhost:3000';
const JWT_SECRET = 'groups-route-integration-secret-32-chars';
let dataDirectory: string;

let handlers: {
  register: (req: NextRequest) => Promise<Response>;
  groupsGet: (req: NextRequest) => Promise<Response>;
  groupsPost: (req: NextRequest) => Promise<Response>;
  groupsPut: (req: NextRequest) => Promise<Response>;
};

function request(
  pathname: string,
  options: { method?: string; body?: unknown; cookie?: string } = {}
): NextRequest {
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

let adminCookie = '';

beforeAll(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-groups-test-'));
  process.env.TREELINE_DATA_DIR = dataDirectory;
  process.env.AUTH_JWT_SECRET = JWT_SECRET;
  process.env.AUTH_ALLOW_ROLE_SELECTION = 'true';
  delete (globalThis as { __treeline_auth_service__?: unknown }).__treeline_auth_service__;
  delete (globalThis as { __treeline_server_data_store__?: unknown }).__treeline_server_data_store__;

  const [authRegister, groups] = await Promise.all([
    import('../../auth/register/route'),
    import('../route'),
  ]);

  handlers = {
    register: authRegister.POST,
    groupsGet: groups.GET,
    groupsPost: groups.POST,
    groupsPut: groups.PUT,
  };

  const registration = await handlers.register(
    request('/api/auth/register', {
      method: 'POST',
      body: { email: 'chief@treeline.app', password: 'bootstrap-pass' },
    })
  );
  expect(registration.status).toBe(201);
  adminCookie = cookieJar(registration);
});

beforeEach(() => {
  rateLimiter.reset();
});

describe('/api/groups with durable storage', () => {
  it('writes created groups to disk and returns explicit pagination metadata', async () => {
    for (const name of ['Группа Альфа', 'Группа Браво', 'Группа Чарли']) {
      const created = await handlers.groupsPost(
        request('/api/groups', { method: 'POST', cookie: adminCookie, body: { name, location: 'Кавказ' } })
      );
      expect(created.status).toBe(201);
    }

    // Durability contract: the record is actually on disk, not only in process memory.
    const documentPath = path.join(dataDirectory, 'server-data.json');
    expect(fs.existsSync(documentPath)).toBe(true);
    const persisted = JSON.parse(fs.readFileSync(documentPath, 'utf8'));
    expect(persisted.groups).toHaveLength(3);
    expect(persisted.groups.map((group: { name: string }) => group.name)).toContain('Группа Альфа');

    const firstPage = await handlers.groupsGet(
      request('/api/groups?limit=2&offset=0', { cookie: adminCookie })
    );
    expect(firstPage.status).toBe(200);
    const firstPayload = await firstPage.json();
    expect(firstPayload.data).toHaveLength(2);
    expect(firstPayload.meta).toEqual({ total: 3, limit: 2, offset: 0, hasMore: true });

    const lastPage = await handlers.groupsGet(
      request('/api/groups?limit=2&offset=2', { cookie: adminCookie })
    );
    const lastPayload = await lastPage.json();
    expect(lastPayload.data).toHaveLength(1);
    expect(lastPayload.meta.hasMore).toBe(false);

    const firstIds = new Set(firstPayload.data.map((group: { id: string }) => group.id));
    expect(firstIds.has(lastPayload.data[0].id)).toBe(false);
  });

  it('reloads state from disk when the in-process store is dropped', async () => {
    const before = await (await handlers.groupsGet(request('/api/groups', { cookie: adminCookie }))).json();
    expect(before.meta.total).toBeGreaterThan(0);

    // Simulate a process restart: the module-level singleton disappears.
    delete (globalThis as { __treeline_server_data_store__?: unknown }).__treeline_server_data_store__;

    const after = await (await handlers.groupsGet(request('/api/groups', { cookie: adminCookie }))).json();
    expect(after.meta.total).toBe(before.meta.total);
    expect(after.data.map((group: { id: string }) => group.id)).toEqual(
      before.data.map((group: { id: string }) => group.id)
    );
  });

  it('rejects a stale write with 409 instead of silently overwriting', async () => {
    const created = await handlers.groupsPost(
      request('/api/groups', {
        method: 'POST',
        cookie: adminCookie,
        body: { name: 'Гонка', location: 'Кавказ' },
      })
    );
    const group = (await created.json()).data;

    const first = await handlers.groupsPut(
      request('/api/groups', {
        method: 'PUT',
        cookie: adminCookie,
        body: { id: group.id, name: 'Гонка (правка 1)', version: group.version },
      })
    );
    expect(first.status).toBe(200);
    expect((await first.json()).data.version).toBe(2);

    const stale = await handlers.groupsPut(
      request('/api/groups', {
        method: 'PUT',
        cookie: adminCookie,
        body: { id: group.id, name: 'Гонка (правка 2)', version: group.version },
      })
    );
    expect(stale.status).toBe(409);
    const stalePayload = await stale.json();
    expect(stalePayload.code).toBe('VERSION_CONFLICT');

    const current = await (await handlers.groupsGet(request('/api/groups', { cookie: adminCookie }))).json();
    const stored = current.data.find((item: { id: string }) => item.id === group.id);
    expect(stored.name).toBe('Гонка (правка 1)');
    expect(stored.version).toBe(2);
  });

  it('answers 404 for updates of a missing record', async () => {
    const response = await handlers.groupsPut(
      request('/api/groups', {
        method: 'PUT',
        cookie: adminCookie,
        body: { id: 'grp_missing', name: 'Ничего' },
      })
    );
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('NOT_FOUND');
  });

  it('rejects synthetic demo members so they can never be persisted', async () => {
    const simulatedMember = {
      id: 'sim-1',
      name: 'Участник (демо)',
      avatar: '',
      status: 'На тропе',
      battery: 80,
      coords: '43.3° с.ш., 42.4° в.д.',
      lastUpdate: 'только что',
      source: 'simulated',
    };

    const response = await handlers.groupsPost(
      request('/api/groups', {
        method: 'POST',
        cookie: adminCookie,
        body: { name: 'Демо-группа', location: 'Кавказ', hikers: [simulatedMember] },
      })
    );

    expect(response.status).toBe(400);
    expect((await response.json()).message ?? '').toBeDefined();

    const persisted = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'server-data.json'), 'utf8'));
    expect(
      persisted.groups.some((group: { name: string }) => group.name === 'Демо-группа')
    ).toBe(false);
  });
});
