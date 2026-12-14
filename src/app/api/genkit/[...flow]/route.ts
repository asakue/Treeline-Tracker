import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Thin proxy kept for backwards compatibility with the previous Genkit route name.
 * It requires a verified session and forwards the caller's cookies, so the downstream
 * search-area flow performs its own role check with the same identity.
 */
export async function POST(req: NextRequest) {
  const rateLimited = enforceRateLimit(req, { limit: 20, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const auth = await authenticateRequest(req, { requiredRole: ['guide', 'rescuer', 'admin'] });
  if (!auth.authenticated) return auth.response;

  try {
    const target = new URL('/api/search-areas', req.url);
    const body = await req.text();
    const res = await fetch(target.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: req.headers.get('cookie') ?? '',
      },
      body,
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: (error as Error).message },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({ status: 'active', service: 'Gemini AI API' });
}
