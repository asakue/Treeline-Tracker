import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { buildMeshTicket, isSupportedBrokerUrl } from '@/infrastructure/mesh/broker-ticket';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/mesh/ticket — hands the browser the address and credentials of the LoRa/MQTT bridge.
 *
 * Why a ticket instead of `NEXT_PUBLIC_*` variables: anything prefixed `NEXT_PUBLIC_` is inlined
 * into the client bundle, so a broker password shipped that way is readable by every visitor. Here
 * the credentials stay in server-only env (`MESH_BROKER_WS_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD`)
 * and are handed out per authenticated session, never cached.
 *
 * The Mosquitto ACL limits that account to `treeline/#` (see `mosquitto/acl`); per-user credentials
 * additionally require the `mosquitto-go-auth` plugin and are tracked in ADR-019 §5.
 */

export async function GET(req: NextRequest) {
  const rateLimited = enforceRateLimit(req, { limit: 30, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  const ticket = buildMeshTicket();
  if (!ticket) {
    return NextResponse.json(
      {
        success: false,
        code: 'MESH_NOT_CONFIGURED',
        error: 'Меш-шлюз не настроен на сервере: задайте MESH_BROKER_WS_URL',
      },
      { status: 501, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { success: true, data: ticket },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, max-age=0',
        Pragma: 'no-cache',
      },
    }
  );
}

/** Reports whether a bridge endpoint exists at all — no credentials, safe for any session. */
export async function HEAD() {
  const configured = isSupportedBrokerUrl(process.env.MESH_BROKER_WS_URL ?? '');
  return new NextResponse(null, {
    status: configured ? 204 : 501,
    headers: { 'Cache-Control': 'no-store' },
  });
}
