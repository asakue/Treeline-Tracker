#!/usr/bin/env bash
# ==============================================================================
# One-command Railway deployment with a persistent volume.
#
# Prerequisites: `npx @railway/cli login` once (browser or --browserless code).
# Then:          ./scripts/deploy-railway.sh
#
# What it does, in order:
#   1. creates/links the project and uploads this working tree (railway.json → Dockerfile);
#   2. creates the volume and mounts it on /app/.data — without it every restart loses accounts;
#   3. sets the runtime variables (session secret is generated here, never reused);
#   4. publishes a domain, then pins APP_PUBLIC_URL to it so reset links are absolute;
#   5. waits for /api/health and fails loudly if it is not "ok".
# ==============================================================================
set -euo pipefail

PROJECT_NAME="${PROJECT_NAME:-treeline-tracker}"
SERVICE_NAME="${SERVICE_NAME:-treeline-tracker}"
VOLUME_PATH="/app/.data"

say() { printf '\n\033[1;36m▸ %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m✗ %s\033[0m\n' "$1" >&2; exit 1; }

railway() { npx -y @railway/cli@latest "$@"; }

# Git Bash on Windows rewrites "/app/.data" into a Windows path before Railway sees it.
# Fixed with MSYS_NO_PATHCONV=1, which is what made the volume mount fail on the first attempt.
export MSYS_NO_PATHCONV=1

say "Проверяю авторизацию Railway"
railway whoami >/dev/null 2>&1 || fail "Нужен вход: npx @railway/cli login (или login --browserless и код из вывода)"

say "Проект и сервис: $PROJECT_NAME"
if [ ! -f .railway/config.json ]; then
  railway init --name "$PROJECT_NAME" || fail "Не удалось создать проект"
fi
railway service "$SERVICE_NAME" >/dev/null 2>&1 || true

say "Постоянный том ($VOLUME_PATH)"
if railway volume list 2>/dev/null | grep -q "$VOLUME_PATH"; then
  echo "том уже смонтирован"
else
  railway volume add --mount-path "$VOLUME_PATH" \
    || fail "Не удалось создать том. Создайте его в панели: Settings → Volumes → mount path $VOLUME_PATH"
fi

say "Переменные окружения"
SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")"
railway variables \
  --set "TREELINE_DATA_DIR=$VOLUME_PATH" \
  --set "NODE_ENV=production" \
  --set "AUTH_JWT_SECRET=$SESSION_SECRET" \
  --set "AUTH_COOKIE_SECURE=true" \
  --set "AUTH_ALLOW_ROLE_SELECTION=false" \
  --set "AUTH_BOOTSTRAP_FIRST_ADMIN=true" \
  --set "RATE_LIMIT_BACKEND=file" \
  --set "AUDIT_JOURNAL=file" \
  --set "SAR_AI_MODE=${SAR_AI_MODE:-simulated}" >/dev/null
railway variables --set "APP_PUBLIC_URL=${APP_PUBLIC_URL:-https://placeholder.invalid}" >/dev/null

say "Деплой (Dockerfile, healthcheck /api/health)"
railway up --ci --service "$SERVICE_NAME"

say "Публичный домен"
DOMAIN_OUTPUT="$(railway domain --service "$SERVICE_NAME" 2>&1 || true)"
echo "$DOMAIN_OUTPUT"
DOMAIN="$(printf '%s' "$DOMAIN_OUTPUT" | grep -oE 'https://[a-zA-Z0-9.-]+' | head -1 || true)"
[ -n "$DOMAIN" ] || fail "Домен не выдан автоматически: включите Settings → Networking → Generate Domain"

say "APP_PUBLIC_URL = $DOMAIN"
railway variables --set "APP_PUBLIC_URL=$DOMAIN" >/dev/null
railway up --ci --service "$SERVICE_NAME" >/dev/null

say "Проверка живости"
for attempt in $(seq 1 30); do
  if HEALTH="$(curl -fsS "$DOMAIN/api/health" 2>/dev/null)"; then
    echo "$HEALTH"
    printf '%s' "$HEALTH" | node -e "
      let raw='';process.stdin.on('data',(d)=>raw+=d).on('end',()=>{
        const h=JSON.parse(raw);
        const bad=h.checks.filter((c)=>!c.ok).map((c)=>c.name);
        if(h.status!=='ok'){console.error('status:',h.status,'failing:',bad.join(', '));process.exit(1)}
        console.log('версия',h.version,'— все проверки пройдены');
      });" || fail "Health-проверка не прошла"
    break
  fi
  sleep 5
  [ "$attempt" = "30" ] && fail "Сервис не ответил на /api/health за 150 с"
done

cat <<EOF

Готово. Домен: $DOMAIN

Что сделать сразу после первого запуска:
  1. создать первый аккаунт — он станет администратором (bootstrap);
  2. включить ему второй фактор: Профиль → Безопасность → Второй фактор;
  3. задать AUTH_RESET_DELIVERY=resend (или postmark) + MAIL_API_KEY + MAIL_FROM,
     иначе восстановление пароля работать не будет;
  4. проверить, что данные переживают рестарт: railway redeploy --yes, затем вход тем же аккаунтом.

Прямое подключение раций работает только на HTTPS — домен Railway его даёт.
EOF
