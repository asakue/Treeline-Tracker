import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORIGIN = 'http://localhost:3000';
let dataDirectory: string;
let GET: (req: NextRequest) => Promise<Response>;

function request(pathname: string): NextRequest {
  return new NextRequest(`${ORIGIN}${pathname}`, { method: 'GET' });
}

beforeAll(async () => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-health-test-'));
  process.env.TREELINE_DATA_DIR = dataDirectory;
  ({ GET } = await import('../route'));
});

afterAll(() => {
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

describe('GET /api/health', () => {
  it('reports readiness without requiring a session and without leaking secrets', async () => {
    const response = await GET(request('/api/health'));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toMatch(/no-store/);

    const payload = await response.json();
    expect(payload.status).toBe('ok');
    expect(typeof payload.uptimeSeconds).toBe('number');
    expect(payload.checks.map((check: { name: string }) => check.name)).toEqual([
      'data-directory',
      'auth-secret',
      'mesh-bridge',
    ]);

    const serialized = JSON.stringify(payload);
    const secret = process.env.AUTH_JWT_SECRET ?? '';
    if (secret.length > 0) expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(dataDirectory);
  });

  it('reports the mesh bridge as an optional capability', async () => {
    const payload = await (await GET(request('/api/health'))).json();
    const mesh = payload.checks.find((check: { name: string }) => check.name === 'mesh-bridge');
    expect(mesh.ok).toBe(true);
    expect(['configured', 'not configured']).toContain(mesh.detail);
  });

  it('degrades instead of crashing when the data directory is unusable', async () => {
    const previous = process.env.TREELINE_DATA_DIR;
    const blocker = path.join(os.tmpdir(), `treeline-health-blocker-${Date.now()}`);
    fs.writeFileSync(blocker, 'not a directory');
    process.env.TREELINE_DATA_DIR = path.join(blocker, 'nested');

    try {
      const response = await GET(request('/api/health'));
      const payload = await response.json();

      expect(response.status).toBe(503);
      expect(payload.status).toBe('degraded');
      const directoryCheck = payload.checks.find(
        (check: { name: string }) => check.name === 'data-directory'
      );
      expect(directoryCheck.ok).toBe(false);
    } finally {
      process.env.TREELINE_DATA_DIR = previous;
      fs.rmSync(blocker, { force: true });
    }
  });
});
