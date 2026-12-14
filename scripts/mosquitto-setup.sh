#!/usr/bin/env sh
# =============================================================================
# Creates the Mosquitto password file required by mosquitto/mosquitto.conf.
#
# Usage:
#   MQTT_USERNAME=treeline-mesh MQTT_PASSWORD='<strong-password>' ./scripts/mosquitto-setup.sh
#
# The broker refuses anonymous connections, so `docker compose up` fails until this
# file exists (the compose command checks for it explicitly).
# =============================================================================

set -eu

: "${MQTT_USERNAME:?Задайте MQTT_USERNAME (например treeline-mesh)}"
: "${MQTT_PASSWORD:?Задайте MQTT_PASSWORD (>= 16 символов)}"

if [ "${#MQTT_PASSWORD}" -lt 16 ]; then
  echo "MQTT_PASSWORD должен содержать минимум 16 символов" >&2
  exit 1
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
CONFIG_DIR="$SCRIPT_DIR/../mosquitto"

mkdir -p "$CONFIG_DIR"

docker run --rm \
  -v "$CONFIG_DIR:/mosquitto/config" \
  eclipse-mosquitto:2 \
  mosquitto_passwd -b -c /mosquitto/config/passwd "$MQTT_USERNAME" "$MQTT_PASSWORD"

# Mosquitto refuses to start when the password file is group/world readable.
chmod 600 "$CONFIG_DIR/passwd"

echo "Готово: $CONFIG_DIR/passwd создан для пользователя $MQTT_USERNAME"
echo "Не коммитьте этот файл: он в .gitignore."
