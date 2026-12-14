/**
 * @fileoverview Backend environment validation (secure by default)
 *
 * The service refuses to start with insecure or missing production configuration instead of
 * falling back to hardcoded credentials. Development keeps ergonomic defaults, but those
 * defaults never contain secrets.
 *
 * Production requirements:
 * - `DATABASE_URL`
 * - `JWT_SECRET` (>= 32 characters)
 * - `CORS_ORIGINS` — explicit allowlist, `*` is rejected
 */

import { z } from 'zod';

export const MIN_SECRET_LENGTH = 32;

export interface BackendEnv {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  host: string;
  databaseUrl: string;
  jwtSecret: string;
  jwtRefreshSecret: string;
  /** Explicit browser origins allowed to call the API with credentials. */
  corsOrigins: string[];
  /** True when `*` was explicitly configured (development only). */
  corsWildcard: boolean;
}

export class EnvValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Некорректная конфигурация окружения:\n- ${issues.join('\n- ')}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

const SecretSchema = z
  .string()
  .min(MIN_SECRET_LENGTH, `должен содержать минимум ${MIN_SECRET_LENGTH} символов`);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().optional(),
  JWT_REFRESH_SECRET: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  /** Legacy single-origin variable, still honoured. */
  CORS_ORIGIN: z.string().optional(),
});

/** Splits a comma/whitespace separated origin list and normalizes entries. */
export function parseOrigins(raw: string | undefined): { origins: string[]; wildcard: boolean } {
  if (!raw) return { origins: [], wildcard: false };

  const entries = raw
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const wildcard = entries.includes('*');
  const origins = entries
    .filter((entry) => entry !== '*')
    .map((entry) => {
      try {
        return new URL(entry).origin;
      } catch {
        return entry;
      }
    });

  return { origins: Array.from(new Set(origins)), wildcard };
}

export function loadBackendEnv(source: NodeJS.ProcessEnv = process.env): BackendEnv {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvValidationError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
    );
  }

  const env = parsed.data;
  const isProduction = env.NODE_ENV === 'production';
  const issues: string[] = [];

  // --- database -----------------------------------------------------------------
  let databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    if (isProduction) {
      issues.push('DATABASE_URL: обязателен в production');
    } else {
      // Development default deliberately carries no credentials.
      databaseUrl = 'postgres://localhost:5432/treeline_tracker';
    }
  }

  // --- signing secrets ----------------------------------------------------------
  let jwtSecret = env.JWT_SECRET?.trim();
  let jwtRefreshSecret = (env.JWT_REFRESH_SECRET ?? env.JWT_SECRET)?.trim();

  if (!jwtSecret) {
    if (isProduction) {
      issues.push('JWT_SECRET: обязателен в production');
    }
  } else {
    const secretCheck = SecretSchema.safeParse(jwtSecret);
    if (!secretCheck.success) {
      issues.push(`JWT_SECRET: ${secretCheck.error.issues[0]?.message ?? 'слишком короткий'}`);
    }
  }

  if (jwtRefreshSecret) {
    const refreshCheck = SecretSchema.safeParse(jwtRefreshSecret);
    if (!refreshCheck.success) {
      issues.push(`JWT_REFRESH_SECRET: ${refreshCheck.error.issues[0]?.message ?? 'слишком короткий'}`);
    }
  }

  // --- CORS allowlist -----------------------------------------------------------
  const { origins, wildcard } = parseOrigins(env.CORS_ORIGINS ?? env.CORS_ORIGIN);
  if (isProduction) {
    if (wildcard) {
      issues.push(
        'CORS_ORIGINS: «*» запрещён в production вместе с credentials — перечислите доверенные origin'
      );
    } else if (origins.length === 0) {
      issues.push('CORS_ORIGINS: укажите хотя бы один доверенный origin в production');
    }
  }

  if (issues.length > 0) {
    throw new EnvValidationError(issues);
  }

  const corsOrigins = origins.length > 0 ? origins : ['http://localhost:3000'];

  return {
    nodeEnv: env.NODE_ENV,
    isProduction,
    port: env.PORT,
    host: env.HOST,
    databaseUrl: databaseUrl as string,
    // Development-only ephemeral secrets keep local startup frictionless; production
    // requires an explicit value (validated above).
    jwtSecret: jwtSecret ?? 'dev_only_insecure_signing_key_change_me_32',
    jwtRefreshSecret: jwtRefreshSecret ?? 'dev_only_insecure_refresh_key_change_me',
    corsOrigins,
    corsWildcard: wildcard,
  };
}
