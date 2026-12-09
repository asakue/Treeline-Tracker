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
