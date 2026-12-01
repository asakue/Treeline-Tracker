/**
 * @fileoverview TransportManager Orchestrator
 * Conforms to FR-010: Transparent channel selection (Internet -> MeshCore -> OfflineQueue)
 * and FR-014: Automatic queue flushing on reconnection with bounded backoff retry.
 */

import { TransportPacket, TransportStatus } from './interfaces';
import { InternetTransport } from './internet-transport';
import { MockMeshCoreTransport } from './meshcore-transport';
import { OfflineQueue } from './offline-queue';
import { ChaosSimulator } from './chaos-simulator';
import { AuditLogger } from './audit-logger';
import { SecurePacketService } from '@/core/security/secure-packet-service';
import { IdentityManager } from '@/core/security/identity-manager';

type StatusListener = (status: TransportStatus) => void;

const RETRY_BASE_DELAY_MS = 2500;
const RETRY_MAX_DELAY_MS = 30000;

class TransportManagerService {
  private internetTransport = new InternetTransport();
  private meshCoreTransport = new MockMeshCoreTransport();
  private offlineQueue = new OfflineQueue();

  private totalPacketsSent = 0;
  private totalPacketsDropped = 0;
  private lastTransmissionTimestamp?: number;
  private isFlushing = false;
  private pendingReflush = false;
  private retryAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners: Set<StatusListener> = new Set();

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.handleNetworkChange());
      window.addEventListener('offline', () => this.handleNetworkChange());
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            this.handleNetworkChange();
          }
        });
      }
    }
    ChaosSimulator.subscribe(() => this.handleNetworkChange());
  }

  private clearRetryTimer() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetryFlush() {
    if (typeof window === 'undefined') return;
    if (this.retryTimer || this.offlineQueue.count() === 0) return;
    if (!ChaosSimulator.isInternetAvailable() && !ChaosSimulator.isMeshAvailable()) return;

    const delay = Math.min(
      RETRY_BASE_DELAY_MS * Math.pow(2, this.retryAttempt),
      RETRY_MAX_DELAY_MS
    );
    this.retryAttempt = Math.min(this.retryAttempt + 1, 5);

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (
        this.offlineQueue.count() > 0 &&
        (ChaosSimulator.isInternetAvailable() || ChaosSimulator.isMeshAvailable())
      ) {
        this.flushQueue();
      }
    }, delay);
  }

  private handleNetworkChange() {
    this.notifyStatus();
    if (ChaosSimulator.isInternetAvailable() || ChaosSimulator.isMeshAvailable()) {
      this.retryAttempt = 0;
      this.clearRetryTimer();
      this.flushQueue();
    } else {
      this.clearRetryTimer();
    }
  }

  public getStatus(): TransportStatus {
    const isInternetOnline = ChaosSimulator.isInternetAvailable();
    const isMeshOnline = ChaosSimulator.isMeshAvailable();

    let activeChannel: TransportStatus['activeChannel'] = 'OFFLINE_QUEUE';
    if (isInternetOnline) {
      activeChannel = 'INTERNET';
    } else if (isMeshOnline) {
      activeChannel = 'MESH_CORE';
    }

    return {
      activeChannel,
      isInternetOnline,
      isMeshOnline,
      queuedCount: this.offlineQueue.count(),
      totalPacketsSent: this.totalPacketsSent,
      totalPacketsDropped: this.totalPacketsDropped,
      lastTransmissionTimestamp: this.lastTransmissionTimestamp,
      meshSignalDbm: isMeshOnline ? -82 : undefined,
    };
  }

  public async sendPacket(packet: Omit<TransportPacket, 'id' | 'createdAt'>): Promise<{
    delivered: boolean;
    channel: 'INTERNET' | 'MESH_CORE' | 'OFFLINE_QUEUE';
    error?: string;
  }> {
    const fullPacket: TransportPacket = {
      ...packet,
      id: `pkt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      createdAt: Date.now(),
    };

    // Attach E2EE cryptographic envelope (SecurePacket) if not present
    if (!fullPacket.securePacket && fullPacket.payload) {
      try {
        const identity = await IdentityManager.getOrCreateIdentity();
        if (identity.privateKey) {
          const groupId = (fullPacket.payload?.groupId as string) || 'treeline-general';
          const groupKey = await IdentityManager.getOrCreateGroupKey(groupId);
          const securePacket = await SecurePacketService.buildSecurePacket({
            payload: fullPacket.payload,
            senderPublicKey: identity.publicKey,
            senderPrivateKey: identity.privateKey,
            recipientOrGroupId: groupId,
            groupKeyBase64: groupKey,
            sequenceNumber: Date.now(),
            privacyMode: (fullPacket.payload?.privacyMode as any) || 'NORMAL',
          });
          if (securePacket) {
            fullPacket.securePacket = securePacket;
          }
        }
      } catch (err) {
        console.warn('SecurePacket construction error (falling back to plain packet):', err);
      }
    }

    // 1. Try Internet Transport (Primary)
    if (await this.internetTransport.isAvailable()) {
      const result = await this.internetTransport.send(fullPacket);
      if (result.success) {
        this.totalPacketsSent++;
        this.lastTransmissionTimestamp = Date.now();
        this.notifyStatus();
        return { delivered: true, channel: 'INTERNET' };
      }
      AuditLogger.log(
        'TRANSPORT',
        `[ОТКАЗОУСТОЙЧИВОСТЬ] Интернет-канал дал сбой (${result.error || 'таймаут'}), переключение на MeshCore`
      );
    }

    // 2. Try MeshCore Transport (Secondary)
    if (await this.meshCoreTransport.isAvailable()) {
      const meshResult = await this.meshCoreTransport.send(fullPacket);
      if (meshResult.success) {
        this.totalPacketsSent++;
        this.lastTransmissionTimestamp = Date.now();
        this.notifyStatus();
        return { delivered: true, channel: 'MESH_CORE' };
      }
      AuditLogger.log(
        'TRANSPORT',
        `[ОТКАЗОУСТОЙЧИВОСТЬ] Радиоканал MeshCore недоступен (${meshResult.error || 'помехи'}), перевод пакета в оффлайн-буфер`
      );
    }

    // 3. Fallback to Persistent Offline Store-and-Forward Queue
    const enqueued = this.offlineQueue.enqueue(fullPacket);
    if (!enqueued) {
      this.totalPacketsDropped++;
    } else if (this.isFlushing) {
      this.pendingReflush = true;
    } else {
      this.scheduleRetryFlush();
    }
    this.notifyStatus();
    return { delivered: false, channel: 'OFFLINE_QUEUE' };
  }

  private currentFlushPromise: Promise<number> | null = null;

  public async flushQueue(): Promise<number> {
    if (this.currentFlushPromise) {
      this.pendingReflush = true;
      return this.currentFlushPromise;
    }

    const pending = this.offlineQueue.getPendingPackets();
    if (pending.length === 0) {
      this.retryAttempt = 0;
      this.clearRetryTimer();
      return 0;
    }

    this.isFlushing = true;
    this.pendingReflush = false;
    this.clearRetryTimer();

    this.currentFlushPromise = (async () => {
      let flushedCount = 0;
      let hadChannelFailure = false;

      try {
        AuditLogger.log(
          'TRANSPORT',
          `[ОФФЛАЙН-СИНХРОНИЗАЦИЯ] Начат сброс оффлайн-очереди (${pending.length} пакетов)...`
        );

        for (const packet of pending) {
          let sent = false;

          if (await this.internetTransport.isAvailable()) {
            const res = await this.internetTransport.send(packet);
            if (res.success) sent = true;
          }

          if (!sent && (await this.meshCoreTransport.isAvailable())) {
            const res = await this.meshCoreTransport.send(packet);
            if (res.success) sent = true;
          }

          if (sent) {
            this.offlineQueue.markAsDelivered(packet.id);
            this.totalPacketsSent++;
            flushedCount++;
          } else {
            this.offlineQueue.recordFailure(packet.id);
            hadChannelFailure = true;
            // Stop flushing if all active channels failed
            break;
          }
        }
      } finally {
        this.isFlushing = false;
        this.currentFlushPromise = null;
        if (flushedCount > 0) {
          this.lastTransmissionTimestamp = Date.now();
          this.retryAttempt = 0;
        }
        this.notifyStatus();
      }

      if (flushedCount > 0) {
        AuditLogger.log(
          'TRANSPORT',
          `[ОФФЛАЙН-СИНХРОНИЗАЦИЯ] Успешно синхронизировано ${flushedCount} пакетов из очереди. Остаток: ${this.offlineQueue.count()}`
        );
      }

      // If new packets arrived during flush and channels are healthy, flush again immediately
      if (this.pendingReflush && !hadChannelFailure && this.offlineQueue.count() > 0) {
        this.pendingReflush = false;
        const additional = await this.flushQueue();
        return flushedCount + additional;
      }

      // If packets remain after a transient channel failure while online, schedule bounded backoff retry
      if (hadChannelFailure && this.offlineQueue.count() > 0) {
        this.scheduleRetryFlush();
      }

      return flushedCount;
    })();

    return this.currentFlushPromise;
  }

  public getOfflineQueueCount(): number {
    return this.offlineQueue.count();
  }

  public getPendingPackets(): TransportPacket[] {
    return this.offlineQueue.getPendingPackets();
  }

  public clearQueue() {
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.offlineQueue.clear();
    this.notifyStatus();
  }

  public subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => this.listeners.delete(listener);
  }

  private notifyStatus() {
    const status = this.getStatus();
    this.listeners.forEach((l) => {
      try {
        l(status);
      } catch {
        // ignore listener errors so one broken subscriber never breaks transport
      }
    });
  }
}

export const TransportManager = new TransportManagerService();
