/**
 * @fileoverview Port for the LoRa mesh link.
 *
 * `core` must not import `infrastructure` (layering rule), so the real MQTT/WebSocket link is
 * injected from the outside: `infrastructure/mesh` implements this interface and the transport
 * manager receives it at bootstrap (`attachMeshLink`).
 */

import type { TransportPacket } from './interfaces';

export interface MeshLinkSendResult {
  success: boolean;
  latencyMs?: number;
  error?: string;
}

export interface MeshLink {
  /** True when a broker endpoint is configured at all. */
  isConfigured(): boolean;
  /** True once the broker acknowledged the session. */
  isConnected(): boolean;
  /** Connects (idempotent); resolves to whether the link is usable. */
  connect(): Promise<boolean>;
  send(packet: TransportPacket): Promise<MeshLinkSendResult>;
}
