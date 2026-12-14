/**
 * @fileoverview Unit Tests for the Sliding Window Rate Limiter.
 *
 * Regression focus: rate limiting must never be disabled by client input (headers or body).
 * Distress traffic gets a dedicated high-burst tier instead.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SlidingWindowRateLimiter } from '../../src/middleware/rate-limiter.js';

describe('Sliding-Window Rate Limiter (tiers, no client-controlled bypass)', () => {
  let limiter: SlidingWindowRateLimiter;

  beforeEach(() => {
    vi.useFakeTimers();
    limiter = new SlidingWindowRateLimiter({
      authTier: { windowMs: 60 * 1000, maxRequests: 5 },
      apiTier: { windowMs: 60 * 1000, maxRequests: 10 },
      telemetryTier: { windowMs: 60 * 1000, maxRequests: 20 },
      meshTier: { windowMs: 60 * 1000, maxRequests: 15 },
      emergencyTier: { windowMs: 60 * 1000, maxRequests: 1000 },
    });
  });

  afterEach(() => {
    limiter.destroy();
    vi.useRealTimers();
  });

  it('allows requests within limit and attaches standard RFC rate-limiting headers', () => {
    const middleware = limiter.middleware();
    const req: any = { path: '/api/v1/teams', socket: { remoteAddress: '192.168.1.50' }, headers: {} };
    const headers: Record<string, any> = {};
    const res: any = {
      setHeader: (k: string, v: any) => { headers[k] = v; },
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const next = vi.fn();

    middleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(headers['X-RateLimit-Limit']).toBe(10);
    expect(headers['X-RateLimit-Remaining']).toBe(9);
  });

  it('rejects with 429 and Retry-After header when rate limit is exceeded', () => {
    const middleware = limiter.middleware();
    const req: any = { path: '/api/v1/auth/login', socket: { remoteAddress: '10.0.0.1' }, headers: {} };
    const headers: Record<string, any> = {};
    const res: any = {
      setHeader: (k: string, v: any) => { headers[k] = v; },
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const next = vi.fn();

    // 5 allowed requests for auth tier
    for (let i = 0; i < 5; i++) {
      middleware(req, res, next);
    }
    expect(next).toHaveBeenCalledTimes(5);

    // 6th request triggers 429
    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(5);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(headers['Retry-After']).toBeDefined();
    expect(headers['Retry-After']).toBeGreaterThanOrEqual(1);
  });

  it('resets sliding window count as time advances past windowMs', () => {
    const middleware = limiter.middleware();
    const req: any = { path: '/api/v1/auth/login', socket: { remoteAddress: '10.0.0.2' }, headers: {} };
    const res: any = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    // Fill quota
    for (let i = 0; i < 5; i++) middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(5);

    // Advance time past the 60s window
    vi.advanceTimersByTime(61 * 1000);

    // Next request is permitted again
    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(6);
  });

  it('gives the SOS endpoint a dedicated high-burst tier instead of an unlimited bypass', () => {
    const middleware = limiter.middleware();
    const req: any = {
      path: '/api/v1/emergency/sos',
      socket: { remoteAddress: '10.0.0.99' },
      headers: {},
      body: { type: 'MEDICAL' },
    };
    const headers: Record<string, any> = {};
    const res: any = {
      setHeader: (k: string, v: any) => { headers[k] = v; },
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const next = vi.fn();

    // The emergency tier is 1000 requests/minute in this fixture: a human burst of 100 is fine.
    for (let i = 0; i < 100; i++) {
      middleware(req, res, next);
    }

    expect(next).toHaveBeenCalledTimes(100);
    expect(res.status).not.toHaveBeenCalledWith(429);
    expect(headers['X-RateLimit-Limit']).toBe(1000);
    expect(headers['X-RateLimit-Bypass']).toBeUndefined();

    // …but the channel is still bounded: sustained abuse is rejected.
    for (let i = 0; i < 1000; i++) {
      middleware(req, res, next);
    }
    expect(res.status).toHaveBeenCalledWith(429);
  });

  it('never lets a client switch rate limiting off through headers', () => {
    const middleware = limiter.middleware();
    const req: any = {
      path: '/api/v1/telemetry/batch',
      socket: { remoteAddress: '10.0.0.88' },
      headers: { 'x-emergency-priority': 'SOS', 'x-ratelimit-bypass': 'EMERGENCY_PRIORITY_SOS' },
    };
    const headers: Record<string, any> = {};
    const res: any = {
      setHeader: (k: string, v: any) => { headers[k] = v; },
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const next = vi.fn();

    // Telemetry tier is 20 req/min in this fixture.
    for (let i = 0; i < 25; i++) {
      middleware(req, res, next);
    }

    expect(next).toHaveBeenCalledTimes(20);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(headers['X-RateLimit-Bypass']).toBeUndefined();
  });

  it('never lets a client switch rate limiting off through the request body', () => {
    const middleware = limiter.middleware();
    const req: any = {
      path: '/api/v1/telemetry/batch',
      socket: { remoteAddress: '10.0.0.77' },
      headers: {},
      body: { isEmergency: true, priority: 'ALERT' },
    };
    const res: any = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    for (let i = 0; i < 25; i++) {
      middleware(req, res, next);
    }

    expect(next).toHaveBeenCalledTimes(20);
    expect(res.status).toHaveBeenCalledWith(429);
  });

  it('does not let an emergency path other than the SOS endpoint inherit the burst tier', () => {
    const middleware = limiter.middleware();
    const req: any = {
      path: '/api/v1/emergency/history',
      socket: { remoteAddress: '10.0.0.55' },
      headers: {},
    };
    const res: any = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    for (let i = 0; i < 15; i++) middleware(req, res, next);

    // Falls back to the API tier (10 req/min in this fixture).
    expect(next).toHaveBeenCalledTimes(10);
    expect(res.status).toHaveBeenCalledWith(429);
  });
});
