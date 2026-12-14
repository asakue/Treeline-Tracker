/**
 * @fileoverview Adapter that exposes the real mesh runtime as the `MeshLink` port used by `core`.
 *
 * The dependency direction stays clean: `core` defines the port, `infrastructure` implements it, and
 * `wireMeshTransport()` is the only place that puts the two together.
 */

import type { MeshLink, MeshLinkSendResult } from '@/core/transport/mesh-link';
import type { TransportPacket } from '@/core/transport/interfaces';
import { meshRuntime, type MeshRuntime } from './mesh-runtime';

export function createMeshLink(runtime: MeshRuntime = meshRuntime): MeshLink {
  return {
    isConfigured: () => runtime.isConfigured(),
    isConnected: () => runtime.isConnected(),
    connect: () => runtime.connect(),
    send: async (packet: TransportPacket): Promise<MeshLinkSendResult> => runtime.send(packet),
  };
}
