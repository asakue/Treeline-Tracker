# Архитектура фронтенда (Frontend Architecture)

**Статус документа:** `CURRENT`  
**Категория:** Архитектура (`03-architecture`)  
**Версия:** `0.6.0` (Next.js 15.5.28, React 18.3.1, TypeScript 5, Feature-Sliced Design)

---

## 1. Обзор и слои Feature-Sliced Design (FSD)

Клиентское приложение Treeline Tracker реализовано на **Next.js 15.5.28 (App Router)** и **React 18.3.1** со строгой типизацией TypeScript (`strict: true`) и стилизацией на **Tailwind CSS 3.4 + Radix UI**. Структура каталога `src/` соответствует адаптированной методологии **Feature-Sliced Design (FSD)** с однонаправленными зависимостями сверху вниз:

```text
src/app  ->  src/views  ->  src/features  ->  src/entities  ->  src/core  ->  src/shared
```

### Назначение слоев
- **`src/app/`** — точки входа Next.js App Router (`layout.tsx`, `page.tsx`), глобальные стили и серверные обработчики `/api/*` (включая Genkit AI flows).
- **`src/views/`** — экраны приложения (`map-page`, `routes-page`, `groups-page`, `profile-page.tsx`, `search-page`, `info/*`) и центральный реестр навигации **`src/views/navigation/view-registry.ts`** с ленивой загрузкой представлений (`React.lazy`).
- **`src/features/`** — законченные пользовательские сценарии:
  - `auth/` — вход, регистрация, сброс пароля, карточка безопасности сессии (`src/features/auth/ui/`);
  - `expedition/` — панель статуса экспедиции (`expedition-status-bar.tsx`), индикаторы телеметрии, HUD действий по ролям, диалоги Chaos Simulator, Audit Log и переключения сессий (`src/features/expedition/ui/`);
  - `map/` — интерактивная карта Leaflet, слои, маркеры участников, геозоны и оффлайн-интеграция;
  - `routing/` — оценка сложности по физике рельефа (`terrain-physics.ts`), автоклассификация маршрутов (`auto-classification.ts`);
  - `route-drawing/` — конструктор и редактор треков на карте;
  - `elevation/` — расчет профиля высот;
  - `group-management/` — создание/редактирование экспедиционных групп и E2EE-чат;
  - `hiker-search/` — интерфейс ИИ-поиска пропавшего туриста (SAR);
  - `emergency-services/` — кнопка удержания SOS, подтверждение и отображение статуса экстренного сигнала;
  - `device-health/` — мониторинг батареи, качества связи и синхронизации очереди.
- **`src/entities/`** — бизнес-сущности, хуки и контексты (`app`, `group`, `hiker`, `route`).
- **`src/core/`** — независимое от React доменное ядро (`domain`, `location`, `repositories`, `security`, `transport`, `utils`).
- **`src/shared/`** — переиспользуемые UI-примитивы (`primitives`, `forms`, `layout`, `overlays`, `feedback/view-error-boundary.tsx`), хуки и вспомогательные утилиты.

---

## 2. Диаграмма компонентов фронтенда (UML Component Diagram)

```mermaid
flowchart TB
    subgraph AppEntry["src/app"]
        RootPage["page.tsx (App Shell)"]
        ApiHandlers["api/* (Next.js Route Handlers + Genkit)"]
    end

    subgraph ViewsLayer["src/views"]
        ViewRegistry["navigation/view-registry.ts"]
        ErrorBoundary["shared/ui/feedback/view-error-boundary.tsx"]
        Views["Map / Routes / Groups / Search / Profile / Info"]
    end

    subgraph FeaturesLayer["src/features"]
        FMap["map + route-drawing + elevation + routing"]
        FExp["expedition + emergency-services + device-health"]
        FAuth["auth + group-management + hiker-search"]
    end

    subgraph EntitiesCore["src/entities + src/core"]
        AppCtx["entities/app/context (Global Expedition State)"]
        CoreEngine["core/{security, transport, location, repositories, domain}"]
        SW["public/sw.js (Tile & Static Cache)"]
    end

    RootPage --> ViewRegistry
    ViewRegistry --> ErrorBoundary --> Views
    Views --> FMap & FExp & FAuth
    FMap & FExp & FAuth --> AppCtx --> CoreEngine
    FAuth -->|"HTTP"| ApiHandlers
    FMap -->|"Tile Cache"| SW
```

---

## 3. Ключевые инженерные решения UI и UX

### 3.1. ViewRegistry и изоляция сбоев (`ViewErrorBoundary`)
Все экраны регистрируются декларативно в `src/views/navigation/view-registry.ts`. Каждый экран подгружается асинхронно и обернут в `ViewErrorBoundary` (`src/shared/ui/feedback/view-error-boundary.tsx`), что гарантирует локализацию сбоя рендеринга внутри конкретной вкладки без потери карты, активной телеметрии и панели SOS.

### 3.2. Адаптивная верстка, боковое меню и отсутствие коллизий иконок
- Боковое навигационное меню спроектировано так, чтобы все пункты помещались в пределах высоты экрана без вертикальной прокрутки.
- Элементы управления карты, индикаторы статуса экспедиции (`ExpeditionStatusBar`), бейджи и плавающие кнопки используют согласованную систему отступов и слоев (`z-index`), исключающую наложение иконок и перекрытие интерактивных зон на десктопных и мобильных разрешениях.

### 3.3. Строгая клиентская валидация профиля (`src/views/profile-page.tsx`)
В модальном окне редактирования профиля реализована строгая клиентская валидация контактных данных:
- **Email:** проверка корректного синтаксиса адреса (локальная часть, домен, TLD, запрет пробелов и некорректных разделителей) с немедленной обратной связью и блокировкой сохранения при ошибке.
- **Телефон:** строгая валидация международных и локальных форматов телефонных номеров (нормализация допустимых разделителей, проверка диапазона количества цифр по E.164, отклонение невалидных символов).

### 3.4. Оффлайн-кэширование и PWA (`public/sw.js`)
Service Worker (`public/sw.js`) перехватывает запросы статических ассетов и картографических тайлов OpenStreetMap / OpenTopoMap, обеспечивая отображение ранее просмотренных участков горной местности при полном отсутствии сетевого подключения.

---

## 4. Автоматизированное тестирование фронтенда

Контур фронтенда покрыт **16 Vitest-сьютами (145 тестов, 100% pass)** с использованием React Testing Library и JSDOM:
- Криптография, E2EE и Anti-Replay: `src/core/security/__tests__/backend-security-e2ee.test.ts`, `security-phase2.test.ts`;
- Навигация, фильтрация координат и GPX: `src/core/location/__tests__/route-navigation-and-debounce.test.ts`, `src/core/utils/__tests__/gpx-exporter.test.ts`;
- Физика рельефа и автоклассификация маршрутов: `src/features/routing/__tests__/terrain-physics.test.ts`, `auto-classification.test.ts`, `src/app/api/routes/classify/__tests__/route.test.ts`;
- Отказоустойчивость, REST-репозитории, RBAC и офлайн-очередь: `src/test/fault-tolerance-scenarios.test.tsx`, `resilience-and-rbac.test.ts`, `location-and-offline.test.ts`, `rest-repositories.test.ts`, `src/features/device-health/__tests__/device-health-and-sync.test.tsx`;
- UI-компоненты, ViewRegistry и валидация профиля: `src/test/view-registry-and-error-boundary.test.tsx`, `src/test/profile-page.test.tsx`, `src/views/__tests__/profile-page.test.tsx`;
- Архитектурный контроль модульности: `src/test/deslop-architecture.test.ts`.
