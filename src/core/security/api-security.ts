/**
 * @fileoverview Backend API Security Utilities
 * Conforms to OWASP Backend Security Guidelines and ADR-002
 * Provides bounded rate-limiting, request validation, safe URL checks, and error sanitization.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getRateLimitStore } from './rate-limit-store';

interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const MAX_RATE_LIMIT_ENTRIES = 10_000;

// In-memory sliding window rate limiter with bounded memory eviction
class ApiRateLimiter {
  private requests = new Map<string, RateLimitRecord>();
  private readonly defaultLimit: number;
  private readonly defaultWindowMs: number;

  constructor(defaultLimit = 60, defaultWindowMs = 60 * 1000) {
    this.defaultLimit = defaultLimit;
    this.defaultWindowMs = defaultWindowMs;

    // Periodic cleanup of expired records every 5 minutes
    if (typeof setInterval !== 'undefined') {
      const timer = setInterval(() => this.cleanup(), 5 * 60 * 1000);
      if (typeof timer === 'object' && timer && 'unref' in timer) {
        (timer as NodeJS.Timeout).unref();
      }
    }
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, record] of this.requests.entries()) {
      if (now > record.resetTime) {
        this.requests.delete(key);
      }
    }
  }

  private evictIfFull(): void {
    if (this.requests.size < MAX_RATE_LIMIT_ENTRIES) return;
    this.cleanup();
    // If still above threshold after cleaning expired entries, drop oldest keys
    if (this.requests.size >= MAX_RATE_LIMIT_ENTRIES) {
      const excess = this.requests.size - Math.floor(MAX_RATE_LIMIT_ENTRIES * 0.8);
      let removed = 0;
      for (const key of this.requests.keys()) {
        this.requests.delete(key);
        removed++;
        if (removed >= excess) break;
      }
    }
  }

  public check(
    req: NextRequest,
    options?: { limit?: number; windowMs?: number }
  ): { allowed: boolean; remaining: number; retryAfter?: number } {
    const limit = options?.limit ?? this.defaultLimit;
    const windowMs = options?.windowMs ?? this.defaultWindowMs;
    const now = Date.now();

    const forwarded = req.headers.get('x-forwarded-for');
    const realIp = req.headers.get('x-real-ip');
    const ipPattern = /^([0-9]{1,3}\.){3}[0-9]{1,3}$|^([a-fA-F0-9:]+)$/;
    let ip = '127.0.0.1';
    if (realIp && ipPattern.test(realIp.trim())) {
      ip = realIp.trim();
    } else if (forwarded) {
      const candidate = forwarded.split(',')[0].trim();
      if (ipPattern.test(candidate)) {
        ip = candidate;
      }
    }
    const key = `${ip}:${req.nextUrl.pathname}`;

    const record = this.requests.get(key);

    if (!record || now > record.resetTime) {
      this.evictIfFull();
      this.requests.set(key, {
        count: 1,
        resetTime: now + windowMs,
      });
      return { allowed: true, remaining: limit - 1 };
    }

    record.count++;
    if (record.count > limit) {
      const retryAfter = Math.ceil((record.resetTime - now) / 1000);
      return { allowed: false, remaining: 0, retryAfter };
    }

    return { allowed: true, remaining: limit - record.count };
  }

  public reset(): void {
    this.requests.clear();
  }
}

export const rateLimiter = new ApiRateLimiter();

/**
 * Validates that an image URL is safe (no javascript:, vbscript:, SVG XSS, or oversized data URLs).
 */
export function isSafeImageUrl(url?: string | null): boolean {
  if (!url || url.trim() === '') return true;
  const trimmed = url.trim();
  if (trimmed.length > 600_000) return false;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  if (/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/[^\s<>"']*$/i.test(trimmed)) {
    return true;
  }
  if (/^\/[a-zA-Z0-9._/-]+$/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Enforces rate limiting on a NextRequest. Returns a 429 response if limit exceeded.
 */
export function enforceRateLimit(
  req: NextRequest,
  options?: { limit?: number; windowMs?: number }
): NextResponse | null {
  const result = rateLimiter.check(req, options);
  if (!result.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: 'Слишком много запросов. Пожалуйста, подождите перед повторной отправкой.',
        code: 'RATE_LIMIT_EXCEEDED',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(result.retryAfter ?? 60),
        },
      }
    );
  }
  return null;
}

/** Same client-IP derivation as the in-memory limiter, kept in one place. */
function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  const realIp = req.headers.get('x-real-ip');
  const ipPattern = /^([0-9]{1,3}\.){3}[0-9]{1,3}$|^([a-fA-F0-9:]+)$/;

  if (realIp && ipPattern.test(realIp.trim())) return realIp.trim();
  if (forwarded) {
    const candidate = forwarded.split(',')[0]?.trim() ?? '';
    if (ipPattern.test(candidate)) return candidate;
  }
  return '127.0.0.1';
}

/**
 * Durable limit for the sign-in endpoints (login, register, second factor, reset).
 *
 * Unlike `enforceRateLimit`, the counters live in a store that survives a restart and is shared by
 * every process that mounts the same data directory — a brake on brute force, not a speed bump.
 */
export async function enforceDurableRateLimit(
  req: NextRequest,
  options: { limit: number; windowMs: number; scope?: string }
): Promise<NextResponse | null> {
  const scope = options.scope ?? req.nextUrl.pathname;
  const decision = await getRateLimitStore().consume(`${clientIp(req)}:${scope}`, {
    limit: options.limit,
    windowMs: options.windowMs,
  });

  if (decision.allowed) return null;

  return NextResponse.json(
    {
      success: false,
      error: 'Слишком много попыток. Подождите и повторите.',
      code: 'RATE_LIMIT_EXCEEDED',
    },
    {
      status: 429,
      headers: { 'Retry-After': String(decision.retryAfter ?? 60), 'Cache-Control': 'no-store' },
    }
  );
}

/**
 * Validates request JSON body against a Zod schema.
 */
export async function validateRequestBody<T>(
  req: NextRequest,
  schema: z.ZodSchema<T>
): Promise<{ success: true; data: T } | { success: false; response: NextResponse }> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return {
      success: false,
      response: NextResponse.json(
        {
          success: false,
          error: 'Неверный формат JSON в теле запроса',
          code: 'INVALID_JSON',
        },
        { status: 400 }
      ),
    };
  }

  const parseResult = schema.safeParse(body);
  if (!parseResult.success) {
    const errorMessages = parseResult.error.errors
      .map((e) => `${e.path.join('.')}: ${e.message}`)
      .join(', ');
    return {
      success: false,
      response: NextResponse.json(
        {
          success: false,
          error: `Ошибка валидации данных: ${errorMessages}`,
          code: 'VALIDATION_ERROR',
          details: parseResult.error.flatten(),
        },
        { status: 400 }
      ),
    };
  }

  return { success: true, data: parseResult.data };
}

/**
 * Sanitizes and formats API error responses without leaking internal server details.
 */
export function handleApiError(error: unknown, status = 500): NextResponse {
  // Domain errors carry their own HTTP status and a user-facing message
  // (ServerDataError: 404 NOT_FOUND, 409 VERSION_CONFLICT, 400 VALIDATION_ERROR, …).
  const domain = error as { status?: unknown; code?: unknown } | null;
  const domainStatus = typeof domain?.status === 'number' ? domain.status : undefined;
  if (domainStatus !== undefined && domainStatus >= 400 && domainStatus < 500) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Неверный запрос',
        ...(typeof domain?.code === 'string' ? { code: domain.code } : {}),
      },
      { status: domainStatus }
    );
  }

  console.error('[API Security] Request error:', error);

  let message = 'Внутренняя ошибка сервера';
  if (status < 500) {
    message = error instanceof Error ? error.message : 'Неверный запрос';
  } else if (process.env.NODE_ENV !== 'production') {
    message = error instanceof Error ? error.message : 'Внутренняя ошибка сервера';
  }

  return NextResponse.json(
    {
      success: false,
      error: message,
    },
    { status }
  );
}

/**
 * Session verification lives in `@/infrastructure/auth/request-authenticator`
 * (verified HS256 tokens only: Bearer header or HttpOnly session cookie).
 * This module intentionally keeps no identity logic: header- and base64-based
 * "authentication" is gone.
 */
