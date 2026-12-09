/**
 * @fileoverview Offline Store-and-Forward Queue with IndexedDB & Resilient LocalStorage
 * Conforms to FR-013 & FR-014: Persistent queuing (IndexedDB/LocalStorage),
 * SOS priority protection under quota pressure, corruption recovery, and deduplication.
 */

import type { TransportPacket } from './interfaces';
import { IndexedDBQueueStorage } from './indexeddb-queue-storage';
import { AuditLogger } from './audit-logger';
import { resilientStorage } from '@/shared/lib/resilient-storage';

const QUEUE_STORAGE_KEY = 'treeline_offline_packet_queue';
const DEDUP_CACHE_KEY = 'treeline_dedup_packet_ids';
const MAX_QUEUE_SIZE = 300;
const MAX_DEDUP_SIZE = 500;

function isValidPacket(value: unknown): value is TransportPacket {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<TransportPacket>;
  return (
    typeof p.id === 'string' &&
    p.id.length > 0 &&
    typeof p.type === 'string' &&
    typeof p.timestamp === 'number' &&
    Number.isFinite(p.timestamp) &&
    typeof p.priority === 'string' &&
    typeof p.payload === 'object' &&
    p.payload !== null
  );
}

export class OfflineQueue {
  private queue: TransportPacket[] = [];
  private sentPacketIds: Set<string> = new Set();
  private isHydratedFromIndexedDB = false;

  constructor() {
    this.loadFromLocalStorage();
    this.hydrateFromIndexedDB();
  }

  private isClient(): boolean {
    return typeof window !== 'undefined';
  }

  private sortQueueByPriority(): void {
    const rank = (p: TransportPacket['priority']): number => {
      if (p === 'EMERGENCY_SOS') return 0;
      if (p === 'HIGH') return 1;
      return 2;
    };
    this.queue.sort((a, b) => {
      const diff = rank(a.priority) - rank(b.priority);
      if (diff !== 0) return diff;
      return a.timestamp - b.timestamp;
    });
  }

  private loadFromLocalStorage() {
    if (!this.isClient()) return;
    try {
      const rawQueue = resilientStorage.get(QUEUE_STORAGE_KEY);
      if (rawQueue) {
        const parsed: unknown = JSON.parse(rawQueue);
        if (Array.isArray(parsed)) {
          const validPackets = parsed.filter(isValidPacket);
          this.queue = validPackets;
          this.sortQueueByPriority();
          if (validPackets.length !== parsed.length) {
            AuditLogger.log(
              'TRANSPORT',
              `[ВОССТАНОВЛЕНИЕ] Отфильтровано ${parsed.length - validPackets.length} поврежденных пакетов из локального буфера`
            );
            this.persistToLocalStorage();
          }
        } else {
          // Corrupted non-array payload -> reset safely
          this.queue = [];
          resilientStorage.remove(QUEUE_STORAGE_KEY);
        }
      }
    } catch (e) {
      console.warn('Failed to load offline queue from storage, resetting corrupted buffer:', e);
      this.queue = [];
      resilientStorage.remove(QUEUE_STORAGE_KEY);
    }

    try {
      const rawDedup = resilientStorage.get(DEDUP_CACHE_KEY);
      if (rawDedup) {
        const arr: unknown = JSON.parse(rawDedup);
        if (Array.isArray(arr)) {
          this.sentPacketIds = new Set(arr.filter((id): id is string => typeof id === 'string'));
        } else {
          this.sentPacketIds = new Set();
          resilientStorage.remove(DEDUP_CACHE_KEY);
        }
      }
    } catch (e) {
      console.warn('Failed to load dedup cache from storage, resetting:', e);
      this.sentPacketIds = new Set();
      resilientStorage.remove(DEDUP_CACHE_KEY);
    }
  }

  private async hydrateFromIndexedDB() {
    if (!IndexedDBQueueStorage.isSupported()) return;

    try {
      const [idbPackets, idbDedupIds] = await Promise.all([
        IndexedDBQueueStorage.getAllPackets(),
        IndexedDBQueueStorage.getAllDedupIds(),
      ]);

      if (idbPackets.length > 0) {
        const existingIds = new Set(this.queue.map((p) => p.id));
        for (const p of idbPackets) {
          if (isValidPacket(p) && !existingIds.has(p.id) && !this.sentPacketIds.has(p.id)) {
            this.queue.push(p);
            existingIds.add(p.id);
          }
        }
        this.sortQueueByPriority();
      }

      for (const id of idbDedupIds) {
        if (typeof id === 'string') {
          this.sentPacketIds.add(id);
        }
      }

      this.isHydratedFromIndexedDB = true;
      this.persistToLocalStorage();
    } catch (err) {
      console.warn('Failed to hydrate offline queue from IndexedDB:', err);
    }
  }

  private evictOneLowestPriority(): TransportPacket | undefined {
    // 1. Prefer evicting oldest NORMAL priority packet
    const normalIndex = this.queue.findIndex((p) => p.priority === 'NORMAL');
    if (normalIndex >= 0) {
      return this.queue.splice(normalIndex, 1)[0];
    }
    // 2. Next evict oldest HIGH priority packet
    const highIndex = this.queue.findIndex((p) => p.priority === 'HIGH');
    if (highIndex >= 0) {
      return this.queue.splice(highIndex, 1)[0];
    }
    // 3. Only if 100% of packets are EMERGENCY_SOS, evict the oldest SOS
    return this.queue.pop();
  }

  private persistToLocalStorage() {
    if (!this.isClient()) return;

    let attempts = 0;
    while (attempts < 10) {
      const res = resilientStorage.set(QUEUE_STORAGE_KEY, JSON.stringify(this.queue));
      if (res.ok) {
        break;
      }

      // If localStorage is still full (QuotaExceededError) even after low-priority cache eviction,
      // trim oldest non-SOS packets to protect critical EMERGENCY_SOS messages
      const nonSosIdx = this.queue.findIndex((p) => p.priority !== 'EMERGENCY_SOS');
      if (nonSosIdx === -1) {
        break;
      }
      const removed = this.queue.splice(nonSosIdx, 1)[0];
      if (removed) {
        IndexedDBQueueStorage.removePacket(removed.id).catch(() => {});
      }
      attempts++;
    }

    resilientStorage.set(
      DEDUP_CACHE_KEY,
      JSON.stringify(Array.from(this.sentPacketIds).slice(-MAX_DEDUP_SIZE))
    );
  }

  public enqueue(packet: TransportPacket): boolean {
    if (!isValidPacket(packet)) {
      return false;
    }

    // Deduplication check
    if (this.sentPacketIds.has(packet.id)) {
      AuditLogger.log(
        'SECURITY',
        `[ОФФЛАЙН-ОЧЕРЕДЬ] Дубликат пакета ${packet.id} проигнорирован (Anti-Replay / Dedup)`
      );
      return false;
    }

    // Check if already in queue
    if (this.queue.some((p) => p.id === packet.id)) {
      return false;
    }

    // Emergency priority items jump to front of queue
    if (packet.priority === 'EMERGENCY_SOS') {
      this.queue.unshift(packet);
    } else if (packet.priority === 'HIGH') {
      const firstNormalIdx = this.queue.findIndex((p) => p.priority === 'NORMAL');
      if (firstNormalIdx >= 0) {
        this.queue.splice(firstNormalIdx, 0, packet);
      } else {
        this.queue.push(packet);
      }
    } else {
      this.queue.push(packet);
    }

    while (this.queue.length > MAX_QUEUE_SIZE) {
      const removed = this.evictOneLowestPriority();
      if (removed) {
        IndexedDBQueueStorage.removePacket(removed.id).catch(() => {});
      } else {
        break;
      }
    }

    this.persistToLocalStorage();
    IndexedDBQueueStorage.putPacket(packet).catch(() => {});

    AuditLogger.log(
      'TRANSPORT',
      `[ОФФЛАЙН-ОЧЕРЕДЬ (IndexedDB)] Пакет ${packet.id} (${packet.type}, ${packet.priority}) помещен в оффлайн-буфер. В очереди: ${this.queue.length}`
    );
    return true;
  }

  public recordFailure(packetId: string): number {
    const packet = this.queue.find((p) => p.id === packetId);
    if (!packet) return 0;
    packet.retryCount = (packet.retryCount ?? 0) + 1;
    this.persistToLocalStorage();
    IndexedDBQueueStorage.putPacket(packet).catch(() => {});
    return packet.retryCount;
  }

  public markAsDelivered(packetId: string) {
    this.queue = this.queue.filter((p) => p.id !== packetId);
    this.sentPacketIds.add(packetId);

    this.persistToLocalStorage();
    IndexedDBQueueStorage.removePacket(packetId).catch(() => {});
    IndexedDBQueueStorage.putDedupId(packetId).catch(() => {});
  }

  public getPendingPackets(): TransportPacket[] {
    return [...this.queue];
  }

  public count(): number {
    return this.queue.length;
  }

  public clear() {
    this.queue = [];
    this.persistToLocalStorage();
    IndexedDBQueueStorage.clearAll().catch(() => {});
  }
}
