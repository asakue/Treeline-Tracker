/**
 * @fileoverview MeshCoreTransport — LoRa delivery through the injected mesh link.
 *
 * The link itself (MQTT over WebSocket, see `src/infrastructure/mesh`) is injected, because `core`
 * may not depend on `infrastructure`. Behaviour:
 *
 * - **Link connected** → packets really go out and the reported latency is measured.
 * - **Link missing / unconfigured / unreachable** → `isAvailable()` is false and `send()` fails with
 *   the link's own reason; the transport manager then falls back to the offline queue.
 * - **Demo mode on** → delivery is explicitly synthetic: the audit entry is marked
 *   `simulated: true` so nobody mistakes it for a working radio (ADR-016).
 *
 * Previously this class always reported success after a random `setTimeout`, which made a dead
 * radio look healthy (audit item P1-2).
 */

import { ITransport, TransportPacket } from './interfaces';
import { MeshLink } from './mesh-link';
import { ChaosSimulator } from './chaos-simulator';
import { AuditLogger } from './audit-logger';
import { demoMode } from '@/core/demo/demo-mode';

/** Latency used while the mesh is simulated in demo mode. */
const DEMO_LATENCY_MS = 5;

export class MeshCoreTransport implements ITransport {
  public readonly name = 'MeshCore (LoRa 868MHz)';

  private link: MeshLink | null = null;

  /** Wires the real link; called once at application bootstrap. */
  public attachMeshLink(link: MeshLink | null): void {
    this.link = link;
  }

  public hasMeshLink(): boolean {
    return this.link !== null && this.link.isConfigured();
  }

  public async isAvailable(): Promise<boolean> {
    if (demoMode.isEnabled()) {
      return ChaosSimulator.isMeshAvailable();
    }
    if (!this.link || !this.link.isConfigured()) return false;
    if (this.link.isConnected()) return true;
    return this.link.connect();
  }

  public async send(
    packet: TransportPacket
  ): Promise<{ success: boolean; error?: string; latencyMs?: number }> {
    if (demoMode.isEnabled()) {
      return this.simulateDelivery(packet);
    }

    if (!this.link) {
      return {
        success: false,
        error: 'Меш-канал не подключён: задайте NEXT_PUBLIC_TREELINE_MESH_WS_URL',
      };
    }

    const result = await this.link.send(packet);
    if (result.success) {
      AuditLogger.log(
        'TRANSPORT',
        `[MESH-CORE] Пакет ${packet.id.slice(0, 8)} передан через LoRa-шлюз за ${result.latencyMs ?? 0}мс`,
        { packetId: packet.id, type: packet.type, latencyMs: result.latencyMs }
      );
      return { success: true, latencyMs: result.latencyMs };
    }

    return { success: false, error: result.error ?? 'Меш-канал недоступен' };
  }

  /** Synthetic delivery used only while demo mode is enabled (never for real traffic). */
  private async simulateDelivery(
    packet: TransportPacket
  ): Promise<{ success: boolean; error?: string; latencyMs?: number }> {
    if (!ChaosSimulator.isMeshAvailable()) {
      return { success: false, error: 'Радиомодем MeshCore выключен или находится в мертвой зоне' };
    }
    if (ChaosSimulator.shouldDropPacket()) {
      return { success: false, error: 'Коллизия радиопакета в эфире LoRa Mesh' };
    }

    const hops = Math.floor(Math.random() * 3) + 1;
    const rssi = -70 - Math.floor(Math.random() * 35);
    const latencyMs = process.env.NODE_ENV === 'test' ? DEMO_LATENCY_MS : hops * 150;

    await new Promise((resolve) => setTimeout(resolve, latencyMs));

    AuditLogger.log(
      'TRANSPORT',
      `[MESH-CORE][ДЕМО] Пакет ${packet.id.slice(0, 8)} «передан» через ${hops} хоп(а). RSSI: ${rssi} dBm (синтетика)`,
      { packetId: packet.id, hops, rssi, type: packet.type, simulated: true }
    );

    return { success: true, latencyMs };
  }
}
