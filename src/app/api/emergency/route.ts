import { NextRequest, NextResponse } from 'next/server';
import { getServerDataStore } from '@/infrastructure/persistence/server-data-runtime';
import { enforceRateLimit, validateRequestBody, handleApiError } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { SecurePacketSchema } from '@/core/domain/schemas';
import { SecurePacketService } from '@/core/security/secure-packet-service';
import { CryptoService } from '@/core/security/crypto-service';
import { z } from 'zod';

const ResolveEmergencySchema = z.object({
  action: z.literal('resolve'),
  id: z.string().min(1),
  resolvedBy: z.string().optional(),
});

const CreateEmergencySchema = z.object({
  action: z.literal('create').optional(),
  /** Optional and verification-only: the sender identity always comes from the session. */
  senderId: z.string().min(1).optional(),
  /** Optional display label; defaults to the session display name server-side. */
  senderName: z.string().min(1).optional(),
  location: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    altitude: z.number().optional(),
    accuracy: z.number().nonnegative().optional(),
  }).optional(),
  type: z.enum(['SOS_SIGNAL', 'MEDICAL_EMERGENCY', 'LOST_PERSON', 'GEAR_FAILURE', 'WEATHER_HAZARD']).default('SOS_SIGNAL'),
  message: z.string().default('Экстренный вызов SOS'),
  batteryLevel: z.number().min(0).max(100).optional(),
  securePacket: z.any().optional(),
});

const EmergencyPostSchema = z.union([ResolveEmergencySchema, CreateEmergencySchema]);

export async function GET(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 120, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const limit = Number.parseInt(searchParams.get('limit') ?? '', 10);
    const offset = Number.parseInt(searchParams.get('offset') ?? '', 10);
    const page = await getServerDataStore().listEmergencies({
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
    });

    // Rescuers, operators and admins have sector-wide read access
    if (auth.user.role === 'rescuer' || auth.user.role === 'admin') {
      return NextResponse.json({
        success: true,
        data: page.items,
        meta: { total: page.total, limit: page.limit, offset: page.offset, hasMore: page.hasMore },
      });
    }

    // Hikers can view active emergencies in their sector or events reported by themselves
    const filtered = page.items.filter(
      (e) => e.senderId === auth.user.uid || e.status === 'ACTIVE'
    );
    return NextResponse.json({
      success: true,
      data: filtered,
      meta: { total: filtered.length, limit: page.limit, offset: page.offset, hasMore: page.hasMore },
    });
  } catch (error) {
    return handleApiError(error, 500);
  }
}

export async function POST(req: NextRequest) {
  // Allow higher burst for emergency signaling (up to 300/min)
  const rateLimitResponse = enforceRateLimit(req, { limit: 300, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const validation = await validateRequestBody(req, EmergencyPostSchema);
    if (!validation.success) {
      return validation.response;
    }

    const body = validation.data;
    if ('action' in body && body.action === 'resolve') {
      const store = getServerDataStore();
      const existing = await store.getEmergency(body.id);
      if (!existing) {
        return NextResponse.json({ success: false, error: 'Событие SOS не найдено' }, { status: 404 });
      }

      // Authorization: Only rescuer, admin, or the original reporter can resolve an emergency
      const isReporter = auth.user.isAuthenticated && auth.user.uid === existing.senderId;
      const isRescuer = auth.user.role === 'rescuer' || auth.user.role === 'admin';
      if (!isReporter && !isRescuer) {
        return NextResponse.json(
          { success: false, error: 'Недостаточно прав для отмены сигнала SOS', code: 'FORBIDDEN' },
          { status: 403 }
        );
      }

      const resolverName = isRescuer ? `Спасатель (${auth.user.displayName || auth.user.uid})` : body.resolvedBy || 'Диспетчер';
      const resolved = await store.resolveEmergency(body.id, resolverName);
      return NextResponse.json({ success: true, data: resolved });
    }

    const createPayload = body as z.infer<typeof CreateEmergencySchema>;

    // A signed SecurePacket, when attached, must verify. An unparsable envelope is rejected
    // instead of being silently skipped (that used to be an anonymous signature bypass).
    if (createPayload.securePacket) {
      const parsedSp = SecurePacketSchema.safeParse(createPayload.securePacket);
      if (!parsedSp.success) {
        return NextResponse.json(
          { success: false, error: 'Некорректный формат защищённого пакета', code: 'INVALID_SECURE_PACKET' },
          { status: 400 }
        );
      }
      const sp = parsedSp.data;
      const signingPayload = SecurePacketService.getPacketSigningPayload(sp);
      const validSig = await CryptoService.verifySignature(
        signingPayload,
        sp.signature,
        sp.senderPublicKey
      );
      if (!validSig) {
        return NextResponse.json(
          { success: false, error: 'Неверная криптографическая подпись пакета SOS', code: 'INVALID_SIGNATURE' },
          { status: 401 }
        );
      }
    }

    // Identity is taken from the verified session only: a caller can never raise an SOS
    // on behalf of another hiker by sending their id in the request body.
    const senderId = auth.user.uid;
    const senderName = auth.user.displayName || 'Пользователь';
    if (createPayload.senderId && createPayload.senderId !== senderId) {
      return NextResponse.json(
        { success: false, error: 'Нельзя отправлять SOS от имени другого участника', code: 'IDENTITY_MISMATCH' },
        { status: 403 }
      );
    }

    const created = await getServerDataStore().createEmergency({
      senderId,
      senderName,
      location: createPayload.location,
      type: createPayload.type,
      message: createPayload.message,
      batteryLevel: createPayload.batteryLevel,
    });

    return NextResponse.json({ success: true, data: created }, { status: 201 });
  } catch (error) {
    return handleApiError(error, 400);
  }
}
