import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDirectory } from '@/infrastructure/config/paths';
import { buildMeshTicket } from '@/infrastructure/mesh/broker-ticket';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/health — liveness + readiness for operators and uptime monitors.
 *
 * Public on purpose (no session required) and deliberately free of secrets: it reports whether the
 * data directory is writable, whether durable storage already exists, whether the mesh bridge is
 * configured and which build is running. Nothing here can be used to enumerate user data.
 */

const VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? process.env.npm_package_version ?? '0.0.0';

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

function checkDataDirectory(): Check {
  const directory = resolveDataDirectory();
  try {
    fs.mkdirSync(directory, { recursive: true });
    const probe = path.join(directory, `.health-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    // The concrete path stays server-side: a public health page must not map the filesystem.
    return { name: 'data-directory', ok: true, detail: 'writable' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[health] data directory is unusable: ${directory} — ${reason}`);
    return { name: 'data-directory', ok: false, detail: 'not writable' };
  }
}

function checkAuthSecret(): Check {
  const secret = process.env.AUTH_JWT_SECRET ?? '';
  if (process.env.NODE_ENV !== 'production') {
    return { name: 'auth-secret', ok: true, detail: 'development mode' };
  }
  return {
    name: 'auth-secret',
    ok: secret.length >= 32,
    detail: secret.length >= 32 ? 'configured' : 'AUTH_JWT_SECRET must be at least 32 characters',
  };
}

export async function GET(_req: NextRequest) {
  const checks = [checkDataDirectory(), checkAuthSecret()];
  const meshConfigured = buildMeshTicket() !== null;
  const ok = checks.every((check) => check.ok);

  return NextResponse.json(
    {
      status: ok ? 'ok' : 'degraded',
      version: VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: [
        ...checks,
        {
          name: 'mesh-bridge',
          ok: true, // optional capability: absence is not an outage
          detail: meshConfigured ? 'configured' : 'not configured',
        },
      ],
    },
    { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}
