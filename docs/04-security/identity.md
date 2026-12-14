# Идентификация, аутентификация, JWT-ротация и RBAC (Identity)

**Статус документа:** `CURRENT`  
**Категория:** Информационная безопасность (`04-security`)  
**Версия:** `0.6.0` (Self-Hosted Express Auth + Argon2id + JWT Rotation + Ed25519 + RBAC + TOTP MFA)

---

## 1. Двухконтурная модель идентичности

В Treeline Tracker разделены два контура идентификации:
1. **Серверная учетная запись (Account Identity, `backend/src/auth/`):** используется для авторизации доступа к REST API v1 и WebSocket-комнатам, управления группами, маршрутами и инцидентами SOS. Хранится в таблицах PostgreSQL `users` и `user_tokens`.
2. **Криптографическая идентичность устройства (Cryptographic Identity, `src/core/security/identity-manager.ts`):** пара ключей **Ed25519**, генерируемая на клиенте для подписи пакетов телеметрии, сообщений чата и экстренных сигналов. Публичный ключ и его SHA-256 отпечаток синхронизируются в `users.public_key` и `users.key_fingerprint`.

---

## 2. Аутентификация и защита сессий

### 2.1. Хеширование паролей (`backend/src/auth/password.ts`)
Пароли никогда не хранятся в открытом виде; применяется адаптивный алгоритм **Argon2id**, устойчивый к атакам на GPU/ASIC.

### 2.2. Пара JWT и ротация Refresh-токенов (`backend/src/auth/jwt.ts`)
- **Access Token (JWT):** короткоживущий токен (TTL 15 минут), содержащий `sub` (userId), `role`, `email`; передается в заголовке `Authorization: Bearer <token>` и в первичном WebSocket-фрейме `AUTH`.
- **Refresh Token:** долгоживущий токен (TTL 7 дней), чей SHA-256 хеш сохраняется в таблице `user_tokens` вместе с `family_id`, `device_info`, `ip_address`, `expires_at` и `revoked_at`.
- **Защита от кражи токена (Reuse Detection):** каждое обращение к `POST /api/v1/auth/refresh` помечает использованный Refresh-токен как отозванный (`revoked_at = NOW()`) и выпускает новый в том же `family_id`. Повторное предъявление уже отозванного токена расценивается как компрометация и немедленно отзывает **все токены данного `family_id`**.

```mermaid
sequenceDiagram
    participant User as Клиент
    participant AuthAPI as /api/v1/auth
    participant TokensDB as PostgreSQL (user_tokens)

    User->>AuthAPI: POST /login (email, password)
    AuthAPI->>AuthAPI: Argon2id verify -> issue Access (15m) + Refresh (7d)
    AuthAPI->>TokensDB: INSERT (family_id=F1, token_hash=H1)
    AuthAPI-->>User: { accessToken, refreshToken }

    User->>AuthAPI: POST /refresh (H1)
    AuthAPI->>TokensDB: Mark H1 revoked_at=NOW(), INSERT (family_id=F1, token_hash=H2)
    AuthAPI-->>User: { newAccessToken, newRefreshToken (H2) }

    Note over User,TokensDB: Атака повторного использования H1
    User->>AuthAPI: POST /refresh (H1 — уже отозван)
    AuthAPI->>TokensDB: UPDATE user_tokens SET revoked_at=NOW() WHERE family_id=F1
    AuthAPI-->>User: 401 Unauthorized (Все сессии семейства F1 отозваны)
```

---

## 3. Ролевая модель доступа (RBAC) и TOTP MFA

Система реализует четыре иерархических уровня привилегий (`hiker < guide < rescuer < admin`) с обязательной проверкой на сервере (`backend/src/auth/rbac.ts`, `backend/src/middleware/auth.middleware.ts`) и отражением прав в клиентском UI (`src/core/domain/rbac.ts`, `src/features/expedition/ui/role-action-hud.tsx`):

| Роль | Уровень | Разрешенные операции |
|---|---:|---|
| **`hiker`** | 1 | Просмотр карты, запись своего трека, отправка телеметрии, групповой E2EE-чат, активация SOS, редактирование своего профиля и ключей |
| **`guide`** | 2 | Все права `hiker` + создание/обновление групп и маршрутов, настройка геозон (`POST /geofences`), управление составом группы, подтверждение SOS (`acknowledge`) |
| **`rescuer`** | 3 | Все права `guide` + подписка на глобальную комнату `emergency:broadcast`, просмотр всех активных SOS, SAR-поиск с ИИ, подтверждение и закрытие инцидентов (`resolve`) |
| **`admin`** | 4 | Полный доступ: управление группами, маршрутами, инцидентами, просмотр аудита, запуск инструментов Chaos-тестирования |

Для привилегированных ролей (`rescuer`, `admin`) поддерживается двухфакторная верификация **TOTP (6-значный одноразовый код)** в диалоге управления сессией (`src/features/expedition/ui/auth-dialog.tsx` и `src/features/auth/ui/session-security-card.tsx`).

---

## 4. Валидация контактных данных профиля

При редактировании учетной карточки в `src/views/profile-page.tsx` применяется строгая клиентская и серверная валидация:
- **Email:** проверка синтаксиса адреса и доменной части, отклонение некорректных символов и пробелов;
- **Телефон и экстренный контакт:** строгая проверка формата номера (поддержка международного префикса `+` и стандартных разделителей, валидация допустимой длины по E.164).

---

## 5. Контур Next.js: сессионная аутентификация (v0.6.1)

До версии 0.6.1 Route Handlers Next.js (`src/app/api/*`) проверяли личность некорректно: принимался base64-JSON в `Authorization`, а также заголовки `x-user-id` / `x-user-role`. Это позволяло подделать роль `admin` или `rescuer` обычным `curl`. Контур переписан (см. `ADR-013`), исходные дефекты зафиксированы в `docs/00-audit/audit-v0.6.0-findings.md` (P0-1, P0-3).

### 5.1. Где что находится

| Слой | Файлы | Ответственность |
| --- | --- | --- |
| Домен | `src/core/security/auth/auth-service.ts` | register / login / guest / refresh / logout / reset / `resolveAccessToken` |
| Токены | `src/core/security/auth/tokens.ts` | HS256 JWT (issuer `treeline-tracker`, audience `treeline-api`, TTL 15 мин), refresh 256-бит |
| Пароли | `src/core/security/auth/password.ts` | Argon2id (m=64 MiB, t=3, p=1), scrypt fallback (N=2^16) |
| Порты | `src/core/security/auth/auth-store.ts` | интерфейс `AuthStore` + `InMemoryAuthStore` |
| Cookie | `src/core/security/auth/cookies.ts` | `treeline_access` (Path=/), `treeline_refresh` (Path=/api/auth), `HttpOnly`, `SameSite=Lax`, `Secure` в production |
| Клиент | `src/core/security/auth/session-client.ts` | вызовы `/api/auth/*`, single-flight refresh, access-токен только в памяти |
| Адаптеры | `src/infrastructure/auth/*` | файловое хранилище, сборка из env, `authenticateRequest()` |
| HTTP | `src/app/api/auth/**/route.ts` | валидация Zod, rate limit, cookie, стабильный JSON-контракт |

### 5.2. Эндпоинты

| Метод и путь | Назначение | Коды |
| --- | --- | --- |
| `POST /api/auth/register` | регистрация + сессия | `201`, `400`, `403 FORBIDDEN_ROLE`, `409 EMAIL_TAKEN` |
| `POST /api/auth/login` | вход по паролю | `200`, `401 INVALID_CREDENTIALS`, `429 ACCOUNT_LOCKED` |
| `POST /api/auth/guest` | подписанная гостевая сессия | `201`, `400` |
| `GET /api/auth/session` | текущая личность | `200`, `401 SESSION_INVALID` |
| `POST /api/auth/refresh` | ротация refresh + новый access | `200`, `401 SESSION_INVALID` (в т.ч. при повторном использовании токена) |
| `POST /api/auth/logout` | отзыв сессии (`allDevices` опционально) | `200` |
| `POST /api/auth/password/request-reset` | запрос восстановления | всегда `202` (без раскрытия существования аккаунта) |
| `POST /api/auth/password/reset` | смена пароля по одноразовому токену | `200`, `400 INVALID_RESET_TOKEN` |

### 5.3. Проверка запроса

`authenticateRequest(req, { requiredRole })` (`src/infrastructure/auth/request-authenticator.ts`):
1. Берёт JWT из `Authorization: Bearer` **или** из cookie `treeline_access`.
2. Проверяет подпись, `alg = HS256`, issuer, audience, срок действия (допуск 5 с).
3. Для cookie-запросов с небезопасным методом проверяет `Sec-Fetch-Site` / `Origin` → иначе `403 CSRF_REJECTED`.
4. Сверяет аккаунт в хранилище (деактивация закрывает доступ немедленно).
5. Применяет матрицу ролей; иначе `403 FORBIDDEN`.

Никаких fallback-ветвей, кроме явного `allowAnonymous` для публичных read-only маршрутов, нет.

### 5.4. Переменные окружения

`AUTH_JWT_SECRET` (обязателен в production, ≥ 32 символов), `AUTH_JWT_SECRET_PREVIOUS` (ротация), `TREELINE_DATA_DIR` (по умолчанию `.data/`), `AUTH_ALLOW_ROLE_SELECTION`, `AUTH_BOOTSTRAP_FIRST_ADMIN`, `AUTH_RESET_DELIVERY` (`console` | `none`), `AUTH_COOKIE_SECURE`. Полный шаблон — `.env.example`.

### 5.5. Известные ограничения

- TOTP-MFA в Next-контуре пока UI-уровень (`isMfaVerified` — claim). Express-контур с реальной проверкой TOTP — `backend/src/auth/`.
- Хранилище — JSON-файл одного процесса; для нескольких реплик нужен SQL-адаптер порта `AuthStore`.
- REST-слой Next.js по-прежнему использует `src/lib/server-db.ts` (in-memory) — это отдельный дефект P0-2 из аудита, не относящийся к аутентификации.
