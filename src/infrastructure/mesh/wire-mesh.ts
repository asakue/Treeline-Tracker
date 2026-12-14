/**
 * @fileoverview Bootstrap of the LoRa mesh link.
 *
 * Called once on the client (see `AppProvider`). When `NEXT_PUBLIC_TREELINE_MESH_WS_URL` is set the
 * real MQTT/WebSocket link is attached to the transport manager and connected in the background;
 * otherwise the mesh simply stays unavailable and traffic keeps using the internet channel or the
 * offline queue.
 */

import { TransportManager } from '@/core/transport/transport-manager';
import { AuditLogger } from '@/core/transport/audit-logger';
import { createMeshLink } from './mesh-link';
import { meshRuntime, type MeshRuntime, type MeshRuntimeState } from './mesh-runtime';

let wired = false;

export interface WireMeshOptions {
  runtime?: MeshRuntime;
  /** Attach without opening a connection immediately (used when the operator is offline). */
  autoConnect?: boolean;
}

/**
 * Attaches the mesh link to the transport manager and starts the first connection attempt.
 * Idempotent: repeated calls (hot reload, remount) do nothing.
 */
export function wireMeshTransport(options: WireMeshOptions = {}): MeshRuntimeState {
  const runtime = options.runtime ?? meshRuntime;
  const autoConnect = options.autoConnect ?? true;

  if (!wired || options.runtime) {
    TransportManager.attachMeshLink(createMeshLink(runtime));
    wired = true;
  }

  const state = runtime.getState();
  if (!state.configured) {
    AuditLogger.log(
      'TRANSPORT',
      'Меш-канал не настроен: задайте NEXT_PUBLIC_TREELINE_MESH_WS_URL, чтобы включить LoRa-шлюз',
      { configured: false }
    );
    return state;
  }

  runtime.onStateChange((next) => {
    AuditLogger.log(
      'TRANSPORT',
      `[MESH-CORE] Состояние канала: ${next.status}${next.lastError ? ` (${next.lastError})` : ''}`,
      { status: next.status, connected: next.connected }
    );
  });

  if (autoConnect) {
    void runtime.connect();
  }

  return runtime.getState();
}

/** Disconnects and detaches the link (used on logout and in tests). */
export async function unwireMeshTransport(runtime: MeshRuntime = meshRuntime): Promise<void> {
  await runtime.disconnect();
  TransportManager.attachMeshLink(null);
  wired = false;
}
