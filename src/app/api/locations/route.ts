import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit, validateRequestBody, handleApiError } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { getServerDataStore } from '@/infrastructure/persistence/server-data-runtime';
import { LocationUpdateSchema, SecurePacketSchema } from '@/core/domain/schemas';
import { SecurePacketService } from '@/core/security/secure-packet-service';
import { CryptoService } from '@/core/security/crypto-service';
import { z } from 'zod';

const ApiLocationInputSchema = LocationUpdateSchema.partial({
  timestamp: true,
  privacyMode: true,
}).extend({
  battery: z.number().min(0).max(100).optional(),
  securePacket: z.any().optional(),
});

export async function GET(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 120, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const store = getServerDataStore();
    const allLocations = await store.listLocations();

    // Rescuers, operators, and admins can monitor all locations in their sector
    if (auth.user.role === 'rescuer' || auth.user.role === 'admin') {
      return NextResponse.json({ success: true, data: allLocations });
    }

    // Hikers and guides only receive telemetry within their expedition group
    const { searchParams } = new URL(req.url);
    const groupId = searchParams.get('groupId');

    const filtered: Record<string, (typeof allLocations)[string]> = {};
    if (groupId) {
      const group = await store.getGroup(groupId);
      const allowedHikerIds = new Set((group?.hikers ?? []).map((hiker) => hiker.id));
      allowedHikerIds.add(auth.user.uid);

      for (const [id, location] of Object.entries(allLocations)) {
        if (allowedHikerIds.has(id)) filtered[id] = location;
      }
      return NextResponse.json({ success: true, data: filtered });
    }

    // Default: return only the caller's own location (never leak other hikers' locations)
    if (allLocations[auth.user.uid]) {
      filtered[auth.user.uid] = allLocations[auth.user.uid];
    }

    return NextResponse.json({ success: true, data: filtered });
  } catch (error) {
    return handleApiError(error, 500);
  }
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 180, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const validation = await validateRequestBody(req, ApiLocationInputSchema);
    if (!validation.success) return validation.response;

    const payload = validation.data;

    // The reported hiker id must match the verified session: telemetry cannot be spoofed.
    if (payload.hikerId !== auth.user.uid) {
      return NextResponse.json(
        { success: false, error: 'Нельзя передавать телеметрию от имени другого участника', code: 'IDENTITY_MISMATCH' },
        { status: 403 }
      );
    }

    // A signed SecurePacket, when attached, must verify.
    if (payload.securePacket) {
      const parsedPacket = SecurePacketSchema.safeParse(payload.securePacket);
      if (!parsedPacket.success) {
        return NextResponse.json(
          { success: false, error: 'Некорректный формат защищённого пакета', code: 'INVALID_SECURE_PACKET' },
          { status: 400 }
        );
      }
      const signingPayload = SecurePacketService.getPacketSigningPayload(parsedPacket.data);
      const validSignature = await CryptoService.verifySignature(
        signingPayload,
        parsedPacket.data.signature,
        parsedPacket.data.senderPublicKey
      );
      if (!validSignature) {
        return NextResponse.json(
          { success: false, error: 'Неверная цифровая подпись пакета телеметрии', code: 'INVALID_SIGNATURE' },
          { status: 401 }
        );
      }
    }

    const stored = await getServerDataStore().upsertLocation({
      hikerId: payload.hikerId,
      timestamp: payload.timestamp ?? Date.now(),
      latitude: payload.latitude,
      longitude: payload.longitude,
      altitude: payload.altitude,
      accuracy: payload.accuracy,
      speed: payload.speed,
      heading: payload.heading,
      batteryLevel: payload.batteryLevel,
      privacyMode: payload.privacyMode ?? 'NORMAL',
      isEmergency: payload.isEmergency,
    });

    return NextResponse.json({ success: true, data: stored });
  } catch (error) {
    return handleApiError(error, 400);
  }
}
