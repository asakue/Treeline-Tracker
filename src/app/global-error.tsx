'use client';

import { useEffect } from 'react';

const SAFE_CLEAR_KEYS = [
  'treeline_weather_cache_v1',
  'treeline_offline_map_meta',
  'treeline_battery_drain_history',
  'treeline_sync_queue_volume_history',
];

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Global application error:', error);
  }, [error]);

  const handleSafeReset = () => {
    try {
      for (const key of SAFE_CLEAR_KEYS) {
        window.localStorage?.removeItem(key);
      }
    } catch {
      // ignore storage errors
    }
    reset();
  };

  return (
    <html lang="ru">
      <body className="min-h-screen flex items-center justify-center p-4 bg-slate-900 text-slate-100 font-sans">
        <div className="max-w-md w-full p-6 rounded-xl border border-slate-700 bg-slate-950 text-center space-y-4 shadow-xl">
          <h2 className="text-xl font-bold text-rose-400">Системная ошибка приложения</h2>
          <p className="text-sm text-slate-300">
            Произошел непредвиденный сбой при загрузке основного интерфейса. Локальные маршруты, группы и оффлайн-очередь SOS сохранены.
          </p>
          <div className="space-y-2.5 pt-1">
            <button
              onClick={() => reset()}
              className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-sm transition-colors cursor-pointer"
            >
              Повторить попытку
            </button>
            <button
              onClick={handleSafeReset}
              className="w-full py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-medium text-xs transition-colors cursor-pointer"
            >
              Очистить временный кэш и перезапустить
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
