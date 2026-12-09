/**
 * @fileOverview Сервисный клиент для вызова рекомендаций поиска пропавшего туриста.
 */

export interface SuggestSearchAreasInput {
  lastKnownLocation: string;
  weatherConditions: string;
  plannedRoute: string;
}

export interface SuggestSearchAreasOutput {
  suggestedSearchAreas: string;
  confidenceLevel: string;
  searchAreaPolygon: [number, number][];
}

import { Rbac } from '@/core/security/rbac-service';
import { resilientFetch, safeParseJson } from '@/shared/lib/resilient-fetch';

export async function suggestSearchAreas(
  input: SuggestSearchAreasInput
): Promise<SuggestSearchAreasOutput> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(
      'Нет подключения к сети. Расчет поисковых секторов недоступен в автономном режиме.'
    );
  }

  const response = await resilientFetch('/api/search-areas', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...Rbac.getAuthHeaders(),
    },
    body: JSON.stringify(input),
    timeoutMs: 15000,
    retries: 1,
  });

  if (!response.ok) {
    const errorData = await safeParseJson<{ error?: string }>(response, {});
    throw new Error(errorData.error || `Ошибка сервера (${response.status})`);
  }

  const result = await safeParseJson<{
    success?: boolean;
    data?: SuggestSearchAreasOutput;
    error?: string;
  }>(response, {});

  if (!result.success || !result.data) {
    throw new Error(result.error || 'Не удалось получить рекомендации по поиску');
  }

  return result.data;
}
