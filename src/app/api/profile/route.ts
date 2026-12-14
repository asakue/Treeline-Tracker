import { NextRequest, NextResponse } from 'next/server';
import { getServerDataStore } from '@/infrastructure/persistence/server-data-runtime';
import { enforceRateLimit, validateRequestBody, handleApiError, isSafeImageUrl } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { PrivacyModeSchema } from '@/core/domain/schemas';
import { z } from 'zod';

const ProfileUpdateSchema = z.object({
  id: z.string().max(100).optional(),
  userId: z.string().max(100).optional(),
  displayName: z.string().max(100).optional(),
  name: z.string().max(100).optional(),
  email: z.string().max(150).optional(),
  phone: z.string().max(30).optional(),
  emergencyContact: z.string().max(100).optional(),
  experienceLevel: z.enum(['Beginner', 'Intermediate', 'Advanced', 'Expert']).optional(),
  privacyMode: PrivacyModeSchema.optional(),
  role: z.enum(['hiker', 'guide', 'rescuer', 'admin']).optional(),
  publicKey: z.string().max(512).optional(),
  keyFingerprint: z.string().max(64).optional(),
  avatar: z.string().optional().refine((val) => isSafeImageUrl(val), 'Недопустимый URL аватара'),
  avatarUrl: z.string().optional().refine((val) => isSafeImageUrl(val), 'Недопустимый URL аватара'),
  bio: z.string().max(500).optional(),
});

export async function GET(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 120, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const requestedUserId = (searchParams.get('userId') || auth.user.uid || 'default_user').trim().slice(0, 100);
    const profile = await getServerDataStore().getProfile(requestedUserId);

    const isOwner = auth.user.uid === requestedUserId || auth.user.uid === profile.userId;
    const hasElevatedPrivilege = auth.user.role === 'rescuer' || auth.user.role === 'admin';

    if (!isOwner && !hasElevatedPrivilege) {
      const sanitizedProfile = {
        id: profile.id,
        userId: profile.userId,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        experienceLevel: profile.experienceLevel,
        privacyMode: profile.privacyMode,
        publicKey: profile.publicKey,
        bio: profile.bio,
        updatedAt: profile.updatedAt,
      };
      return NextResponse.json({ success: true, data: sanitizedProfile });
    }

    return NextResponse.json({ success: true, data: profile });
  } catch (error) {
    return handleApiError(error, 500);
  }
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 60, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const validation = await validateRequestBody(req, ProfileUpdateSchema);
    if (!validation.success) {
      return validation.response;
    }

    const body = validation.data;
    const targetUserId = (body.userId || body.id || auth.user.uid).trim().slice(0, 100);

    // IDOR protection: only the authenticated owner or admin can update a profile
    const isOwner = auth.user.uid === targetUserId;
    const isAdmin = auth.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return NextResponse.json(
        { success: false, error: 'Запрещено редактировать чужой профиль', code: 'FORBIDDEN' },
        { status: 403 }
      );
    }

    // Role escalation protection: non-admins cannot change roles
    if (body.role && !isAdmin) {
      delete body.role;
    }

    const profile = await getServerDataStore().updateProfile(targetUserId, {
      displayName: body.displayName ?? body.name,
      email: body.email,
      phone: body.phone,
      emergencyContact: body.emergencyContact,
      experienceLevel: body.experienceLevel,
      privacyMode: body.privacyMode,
      bio: body.bio,
      avatarUrl: body.avatarUrl ?? body.avatar,
      publicKey: body.publicKey,
    });
    return NextResponse.json({ success: true, data: profile });
  } catch (error) {
    return handleApiError(error, 400);
  }
}

export async function PUT(req: NextRequest) {
  return POST(req);
}
