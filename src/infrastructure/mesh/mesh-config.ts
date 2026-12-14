/**
 * @fileoverview Mesh configuration read from the environment.
 *
 * The browser reaches the LoRa/MQTT bridge through a WebSocket endpoint (`ws://host:9001`), which
 * Mosquitto exposes next to the raw MQTT port (see `mosquitto/mosquitto.conf` and
 * `docker-compose.yml`). Without that endpoint the mesh is simply *not configured* — there is no
 * silent simulation (audit item P1-2).
 */

export const MESH_URL_ENV = 'NEXT_PUBLIC_TREELINE_MESH_WS_URL';
export const MESH_TOPIC_PREFIX_ENV = 'NEXT_PUBLIC_TREELINE_MESH_TOPIC_PREFIX';
export const MESH_CHANNEL_ENV = 'NEXT_PUBLIC_TREELINE_MESH_CHANNEL_ID';
export const MESH_USERNAME_ENV = 'NEXT_PUBLIC_TREELINE_MESH_USERNAME';
export const MESH_PASSWORD_ENV = 'NEXT_PUBLIC_TREELINE_MESH_PASSWORD';

export interface MeshConfig {
  /** WebSocket URL of the MQTT bridge; empty when the mesh is not configured. */
  url: string;
  topicPrefix: string;
  channelId: string;
  gatewayId: string;
  username?: string;
  password?: string;
}

export const DEFAULT_TOPIC_PREFIX = 'treeline';
export const DEFAULT_CHANNEL_ID = 'LongFast';

/** Only `ws://` and `wss://` endpoints make sense for MQTT over WebSocket. */
export function isSupportedMeshUrl(url: string): boolean {
  return /^wss?:\/\/[^\s]+$/i.test(url.trim());
}

function randomGatewayId(): string {
  const suffix = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `!${suffix}`;
}

/**
 * Reads the mesh configuration. Accepts an explicit environment map so callers (and tests) do not
 * have to mutate `process.env`.
 */
export function readMeshConfig(env: Record<string, string | undefined> = process.env): MeshConfig {
  const rawUrl = (env[MESH_URL_ENV] ?? '').trim();
  const url = isSupportedMeshUrl(rawUrl) ? rawUrl : '';

  return {
    url,
    topicPrefix: (env[MESH_TOPIC_PREFIX_ENV] ?? DEFAULT_TOPIC_PREFIX).trim() || DEFAULT_TOPIC_PREFIX,
    channelId: (env[MESH_CHANNEL_ENV] ?? DEFAULT_CHANNEL_ID).trim() || DEFAULT_CHANNEL_ID,
    gatewayId: randomGatewayId(),
    username: env[MESH_USERNAME_ENV]?.trim() || undefined,
    password: env[MESH_PASSWORD_ENV] ?? undefined,
  };
}

/** True when a usable bridge endpoint was configured. */
export function isMeshConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return readMeshConfig(env).url !== '';
}
