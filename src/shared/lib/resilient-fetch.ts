/**
 * @fileoverview Resilient Fetch Utility
 * Adds AbortController timeouts, bounded exponential backoff with jitter
 * on transient network / 5xx / 408 / 429 failures, and safe JSON parsing.
 */

export interface ResilientFetchOptions extends RequestInit {
  /** Timeout per attempt in milliseconds (default: 8000ms) */
  timeoutMs?: number;
  /** Number of retry attempts after initial try (default: 2 for GET/HEAD, 1 for others) */
  retries?: number;
  /** Base delay between retries in ms (default: 350ms) */
  retryDelayMs?: number;
  /** HTTP status codes eligible for retry */
  retryOnStatuses?: number[];
}

const DEFAULT_RETRY_STATUSES = [408, 425, 429, 500, 502, 503, 504];

export function toApiUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    try {
      return new URL(path, window.location.origin).toString();
    } catch {
      // fallback below
    }
  }
  return `http://localhost:3000${path.startsWith('/') ? path : `/${path}`}`;
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createAttemptSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal | null
): { signal: AbortSignal | undefined; cleanup: () => void; wasTimedOut: () => boolean } {
  if (typeof AbortController === 'undefined') {
    return { signal: externalSignal ?? undefined, cleanup: () => {}, wasTimedOut: () => false };
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError'));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
    wasTimedOut: () => timedOut,
  };
}

/**
 * Executes fetch with per-attempt timeout and bounded retries with jitter.
 */
export async function resilientFetch(
  input: string | URL,
  options: ResilientFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = 8000,
    retries,
    retryDelayMs = 350,
    retryOnStatuses = DEFAULT_RETRY_STATUSES,
    signal: externalSignal,
    ...fetchInit
  } = options;

  const method = (fetchInit.method || 'GET').toUpperCase();
  const maxRetries =
    typeof retries === 'number' ? Math.max(0, retries) : method === 'GET' || method === 'HEAD' ? 2 : 1;

  const targetUrl = typeof input === 'string' ? toApiUrl(input) : input.toString();
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (externalSignal?.aborted) {
      throw externalSignal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    const { signal, cleanup, wasTimedOut } = createAttemptSignal(timeoutMs, externalSignal);

    try {
      const response = await fetch(targetUrl, {
        ...fetchInit,
        signal,
      });
      cleanup();

      if (response.ok || !retryOnStatuses.includes(response.status) || attempt === maxRetries) {
        return response;
      }

      // Compute retry delay respecting Retry-After header if present
      const retryAfterHeader = response.headers?.get?.('Retry-After');
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
      const backoff = Number.isFinite(retryAfterSec)
        ? Math.min(retryAfterSec * 1000, 5000)
        : retryDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120);

      await sleep(backoff, externalSignal);
    } catch (err) {
      cleanup();
      lastError = wasTimedOut()
        ? new Error(`Превышено время ожидания ответа сервера (${timeoutMs} мс)`)
        : err;

      // Never retry if caller explicitly aborted
      if (externalSignal?.aborted) {
        throw err;
      }

      if (attempt === maxRetries) {
        throw lastError;
      }

      const backoff = retryDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
      await sleep(backoff, externalSignal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Сетевая ошибка при выполнении запроса');
}

/**
 * Safely parses a Response body as JSON without throwing on empty/HTML error responses.
 */
export async function safeParseJson<T>(response: Response, fallback: T): Promise<T> {
  try {
    const data = await response.json();
    return (data ?? fallback) as T;
  } catch {
    return fallback;
  }
}
