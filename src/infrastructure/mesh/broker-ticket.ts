/**
 * @fileoverview Broker ticket derivation for the LoRa mesh bridge.
 *
 * Kept out of the route file because Next.js route modules may only export HTTP handlers, and
 * because the health endpoint needs the same rules without importing a route.
 */

export const DEFAULT_TOPIC_PREFIX = 'treeline';
export const DEFAULT_CHANNEL_ID = 'LongFast';

export interface MeshTicket {
  url: string;
  username?: string;
  password?: string;
  topicPrefix: string;
  channelId: string;
  expiresInSeconds: number;
}

/** Only WebSocket endpoints can be dialled from a browser. */
export function isSupportedBrokerUrl(url: string): boolean {
  return /^wss?:\/\/[^\s]+$/i.test(url.trim());
}

/**
 * Builds the ticket from server-only environment variables.
 * Returns `null` when no usable bridge is configured — the API answers 501 and the client keeps
 * using the internet channel or the offline queue.
 */
export function buildMeshTicket(
  env: Record<string, string | undefined> = process.env
): MeshTicket | null {
  const url = (env.MESH_BROKER_WS_URL ?? '').trim();
  if (!url || !isSupportedBrokerUrl(url)) return null;

  return {
    url,
    username: env.MQTT_USERNAME?.trim() || undefined,
    password: env.MQTT_PASSWORD || undefined,
    topicPrefix: (env.MQTT_TOPIC_PREFIX ?? DEFAULT_TOPIC_PREFIX).trim() || DEFAULT_TOPIC_PREFIX,
    channelId: (env.MQTT_CHANNEL_ID ?? DEFAULT_CHANNEL_ID).trim() || DEFAULT_CHANNEL_ID,
    expiresInSeconds: 300,
  };
}
