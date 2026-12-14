/**
 * @fileoverview Multi-Tier Sliding-Window Rate Limiter
 *
 * Emergency SOS traffic gets its own dedicated high-burst tier instead of an unconditional
 * bypass: a client-supplied header or body flag must never switch rate limiting off, because
 * that turns any endpoint into an unmetered amplification/DoS vector.
 */

import { Request, Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth.guard.js';

export interface RateLimiterTierConfig {
  windowMs: number;
  maxRequests: number;
}

export interface RateLimiterOptions {
  authTier?: RateLimiterTierConfig;      // e.g. 10 req / 15 min
  apiTier?: RateLimiterTierConfig;       // e.g. 120 req / 60 sec
  telemetryTier?: RateLimiterTierConfig; // e.g. 300 req / 60 sec
  meshTier?: RateLimiterTierConfig;      // e.g. 180 req / 60 sec
  /** High-burst channel reserved for distress signals (bounded, never unlimited). */
  emergencyTier?: RateLimiterTierConfig; // e.g. 600 req / 60 sec
}

export class SlidingWindowRateLimiter {
  // Key -> Array of request epoch timestamps (milliseconds)
  private records = new Map<string, number[]>();
  private sweepTimer: NodeJS.Timeout | null = null;

  public readonly config: {
    auth: RateLimiterTierConfig;
    api: RateLimiterTierConfig;
    telemetry: RateLimiterTierConfig;
    mesh: RateLimiterTierConfig;
    emergency: RateLimiterTierConfig;
  };

  constructor(options?: RateLimiterOptions) {
    this.config = {
      auth: options?.authTier || { windowMs: 15 * 60 * 1000, maxRequests: 10 },
      api: options?.apiTier || { windowMs: 60 * 1000, maxRequests: 120 },
      telemetry: options?.telemetryTier || { windowMs: 60 * 1000, maxRequests: 300 },
      mesh: options?.meshTier || { windowMs: 60 * 1000, maxRequests: 180 },
      emergency: options?.emergencyTier || { windowMs: 60 * 1000, maxRequests: 600 },
    };

    // Automated cleanup sweep every 60 seconds
    if (typeof setInterval !== 'undefined') {
      this.sweepTimer = setInterval(() => this.cleanup(), 60 * 1000);
      if (this.sweepTimer && typeof this.sweepTimer.unref === 'function') {
        this.sweepTimer.unref();
      }
    }
  }

  public destroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.records.clear();
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, timestamps] of this.records.entries()) {
      // Find oldest active window across tiers (max window is auth: 15 min)
      const oldestValid = now - this.config.auth.windowMs;
      const validTimestamps = timestamps.filter(t => t > oldestValid);
      if (validTimestamps.length === 0) {
        this.records.delete(key);
      } else if (validTimestamps.length !== timestamps.length) {
        this.records.set(key, validTimestamps);
      }
    }
  }

  private extractClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
      const candidate = (Array.isArray(forwarded) ? forwarded[0] : forwarded.split(',')[0]).trim();
      if (/^([0-9]{1,3}\.){3}[0-9]{1,3}$|^([a-fA-F0-9:]+)$/.test(candidate)) {
        return candidate;
      }
    }
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim();
    }
    return req.socket?.remoteAddress || '127.0.0.1';
  }

  /**
   * Main Express Middleware Handler.
   */
  public middleware() {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const path = req.path || req.originalUrl || '';

      // =======================================================================
      // 1. TIER CLASSIFICATION
      // Paths decide the tier. Client-controlled headers and body flags are ignored on
      // purpose: trusting them allowed any caller to disable rate limiting everywhere.
      // =======================================================================
      let tier: RateLimiterTierConfig;
      let subjectKey: string;
      const clientIp = this.extractClientIp(req);
      const userId = req.user?.sub;

      if (path.includes('/emergency/sos')) {
        // Distress signals: a dedicated high-burst channel, still bounded per subject.
        tier = this.config.emergency;
        subjectKey = `emergency:${userId || clientIp}`;
      } else if (path.startsWith('/api/v1/auth')) {
        tier = this.config.auth;
        subjectKey = `auth:${clientIp}`;
      } else if (path.startsWith('/api/v1/telemetry')) {
        tier = this.config.telemetry;
        subjectKey = `telemetry:${userId || clientIp}`;
      } else if (path.startsWith('/api/v1/mesh')) {
        tier = this.config.mesh;
        subjectKey = `mesh:${userId || clientIp}`;
      } else {
        tier = this.config.api;
        subjectKey = `api:${userId || clientIp}`;
      }

      // =======================================================================
      // 3. SLIDING-WINDOW LOG CALCULATION
      // =======================================================================
      const now = Date.now();
      const windowStart = now - tier.windowMs;

      let timestamps = this.records.get(subjectKey);
      if (!timestamps) {
        timestamps = [];
        this.records.set(subjectKey, timestamps);
      }

      // Filter out timestamps outside sliding window
      timestamps = timestamps.filter(t => t > windowStart);
      this.records.set(subjectKey, timestamps);

      const count = timestamps.length;
      const remaining = Math.max(0, tier.maxRequests - count);
      const oldestInWindow = timestamps[0] || now;
      const resetEpochSec = Math.ceil((oldestInWindow + tier.windowMs) / 1000);

      // Set standard RFC rate-limiting headers
      res.setHeader('X-RateLimit-Limit', tier.maxRequests);
      res.setHeader('X-RateLimit-Remaining', remaining > 0 ? remaining - 1 : 0);
      res.setHeader('X-RateLimit-Reset', resetEpochSec);

      if (count >= tier.maxRequests) {
        const retryAfterSec = Math.ceil((oldestInWindow + tier.windowMs - now) / 1000);
        res.setHeader('Retry-After', Math.max(1, retryAfterSec));

        return res.status(429).json({
          success: false,
          error: 'Too Many Requests',
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Rate limit exceeded. Please wait before making more requests.',
          retryAfter: Math.max(1, retryAfterSec),
        });
      }

      // Record this request timestamp into the sliding log
      timestamps.push(now);
      next();
    };
  }

  public reset(): void {
    this.records.clear();
  }
}

export const rateLimiter = new SlidingWindowRateLimiter();
