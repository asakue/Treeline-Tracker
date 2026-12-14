/**
 * @fileoverview Mesh runtime: a real MQTT-over-WebSocket link into the LoRa bridge.
 *
 * One instance owns the MQTT client, the Meshtastic codec bridge and the packet engine. The app
 * transport layer asks it to deliver `TransportPacket`s; telemetry and chat that arrive from other
 * nodes are handed to whoever subscribes to inbound packets.
 *
 * Every state here is *observable and honest*: `isConnected()` is only true once the broker
 * acknowledged the session, failures carry the broker's reason, and an unconfigured mesh reports
 * `configured: false` instead of pretending to be online.
 */

import {
  LoRaMeshEngine,
  MqttBridgeTransport,
  MqttWebSocketClient,
  PortNum,
  encodeMeshPacket,
  decodeMeshPacket,
  type ILoRaMeshTransport,
  type MeshPacket,
  type MeshTransportStatus,
  type WebSocketLike,
} from '@treeline/lora-mesh';
import type { TransportPacket } from '@/core/transport/interfaces';
import { MESH_URL_ENV, readMeshConfig, type MeshConfig } from './mesh-config';
import {
  RADIO_LABELS,
  createRadioTransport,
  describeRadioError,
  detectRadioSupport,
  type RadioKind,
  type RadioSupport,
} from './radio-link';

/** Where the current frames actually travel: a broker gateway or a radio plugged into this machine. */
export type MeshLinkKind = 'mqtt' | RadioKind;

/** Prefix stored inside the mesh payload so foreign packets can be ignored safely. */
const TREELINE_PAYLOAD_MARKER = 'treeline';

export interface MeshRuntimeState {
  configured: boolean;
  connected: boolean;
  status: MeshTransportStatus | 'NOT_CONFIGURED';
  lastError?: string;
  brokerUrl?: string;
  topicPrefix?: string;
  channelId?: string;
  /** Active path in use, or `null` when nothing is connected. */
  link: MeshLinkKind | null;
  /** True when this tab talks to a radio directly (no gateway involved). */
  directRadio: boolean;
  /** Human label of the connected radio, when one is connected. */
  deviceLabel?: string;
  /** Which direct-radio APIs this browser offers. */
  radioSupport: RadioSupport;
}

export interface MeshSendResult {
  success: boolean;
  latencyMs?: number;
  error?: string;
}

type StateListener = (state: MeshRuntimeState) => void;

export interface MeshRuntimeOptions {
  config?: MeshConfig;
  /** Injectable socket factory (tests use it to talk to a loopback broker). */
  socketFactory?: (url: string) => WebSocketLike;
  clientId?: string;
  /** Injectable HTTP client for the broker ticket (tests, or a custom transport). */
  fetcher?: typeof fetch;
  /** Injectable radio transport factory: tests use it instead of the browser device pickers. */
  radioTransportFactory?: (kind: RadioKind) => ILoRaMeshTransport;
  /** Overrides `detectRadioSupport()` so a headless runtime can be told what it supports. */
  radioSupport?: Partial<RadioSupport>;
}

export class MeshRuntime {
  private config: MeshConfig;
  private readonly socketFactory?: (url: string) => WebSocketLike;
  private readonly clientId: string;
  private readonly fetcher?: typeof fetch;
  private readonly radioTransportFactory?: (kind: RadioKind) => ILoRaMeshTransport;
  private readonly radioSupportOverride?: Partial<RadioSupport>;

  private client: MqttWebSocketClient | null = null;
  private bridge: MqttBridgeTransport | null = null;
  private engine: LoRaMeshEngine | null = null;
  private radio: ILoRaMeshTransport | null = null;
  private link: MeshLinkKind | null = null;

  private connecting: Promise<boolean> | null = null;
  private lastError?: string;
  private status: MeshTransportStatus | 'NOT_CONFIGURED' = 'NOT_CONFIGURED';
  private listeners = new Set<StateListener>();
  private inboundListeners = new Set<(packet: TransportPacket) => void>();
  private unsubscribeEngine: (() => void) | null = null;

  constructor(options: MeshRuntimeOptions = {}) {
    this.config = options.config ?? readMeshConfig();
    this.socketFactory = options.socketFactory;
    this.clientId = options.clientId ?? `treeline-${Math.random().toString(36).slice(2, 10)}`;
    this.fetcher = options.fetcher;
    this.radioTransportFactory = options.radioTransportFactory;
    this.radioSupportOverride = options.radioSupport;
    this.status = this.config.url ? 'DISCONNECTED' : 'NOT_CONFIGURED';
  }

  public getState(): MeshRuntimeState {
    const radioConnected = this.radio?.getStatus() === 'CONNECTED';
    return {
      // A direct radio makes the runtime usable even when no broker is configured.
      configured: this.config.url !== '' || this.radio !== null,
      connected: this.link === 'mqtt' ? this.client?.getState() === 'CONNECTED' : radioConnected,
      status: this.link && this.link !== 'mqtt' ? (this.radio?.getStatus() ?? this.status) : this.status,
      lastError: this.lastError,
      brokerUrl: this.config.url || undefined,
      topicPrefix: this.config.topicPrefix,
      channelId: this.config.channelId,
      link: this.link,
      directRadio: this.link !== null && this.link !== 'mqtt',
      deviceLabel: this.link && this.link !== 'mqtt' ? RADIO_LABELS[this.link] : undefined,
      radioSupport: { ...detectRadioSupport(), ...this.radioSupportOverride },
    };
  }

  public isConfigured(): boolean {
    return this.config.url !== '' || this.radio !== null;
  }

  public isConnected(): boolean {
    if (this.link && this.link !== 'mqtt') return this.radio?.getStatus() === 'CONNECTED';
    return this.client?.getState() === 'CONNECTED';
  }

  /**
   * Connects a radio plugged into this machine (USB serial or Bluetooth LE).
   *
   * The browser shows its device picker here, so this must be called from a user gesture. A radio
   * connected this way carries frames itself: no gateway and no broker are required.
   */
  public async connectRadio(kind: RadioKind): Promise<boolean> {
    const support = { ...detectRadioSupport(), ...this.radioSupportOverride };
    if (!support[kind]) {
      this.lastError = support.secureContext
        ? `Браузер не поддерживает ${RADIO_LABELS[kind]}`
        : 'Прямое подключение рации требует HTTPS (или localhost): браузер блокирует устройства на http://';
      this.status = 'ERROR';
      this.emit();
      return false;
    }

    this.status = 'CONNECTING';
    this.lastError = undefined;
    this.emit();

    try {
      const transport = this.radioTransportFactory
        ? this.radioTransportFactory(kind)
        : createRadioTransport(kind);
      await transport.connect();

      const engine = new LoRaMeshEngine({ transports: [transport] });
      this.unsubscribeEngine?.();
      this.unsubscribeEngine = engine.onPacket((packet) => this.handleIncomingPacket(packet));

      this.radio = transport;
      this.engine = engine;
      this.link = kind;
      this.status = 'CONNECTED';
      this.emit();
      return true;
    } catch (error) {
      this.lastError = describeRadioError(error);
      this.status = 'ERROR';
      this.radio = null;
      this.link = null;
      this.emit();
      return false;
    }
  }

  public onStateChange(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Receives decoded application packets published by other nodes. */
  public onInbound(listener: (packet: TransportPacket) => void): () => void {
    this.inboundListeners.add(listener);
    return () => this.inboundListeners.delete(listener);
  }

  /**
   * Fetches the broker ticket from the server (`GET /api/mesh/ticket`).
   *
   * Preferable to `NEXT_PUBLIC_*` variables: those are inlined into the public bundle, while the
   * ticket keeps the bridge credentials server-side and scoped to an authenticated session.
   */
  public async loadTicket(fetcher: typeof fetch = this.fetcher ?? fetch): Promise<boolean> {
    if (typeof fetcher !== 'function') return false;

    try {
      const response = await fetcher('/api/mesh/ticket', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) {
        if (response.status === 501) {
          this.lastError = `Меш не настроен на сервере (${MESH_URL_ENV} / MESH_BROKER_WS_URL)`;
        }
        return false;
      }

      const payload = (await response.json()) as {
        success?: boolean;
        data?: { url?: string; username?: string; password?: string; topicPrefix?: string; channelId?: string };
      };
      const ticket = payload.data;
      if (!payload.success || !ticket?.url || !/^wss?:\/\//i.test(ticket.url)) return false;

      this.configure({
        url: ticket.url,
        topicPrefix: ticket.topicPrefix || this.config.topicPrefix,
        channelId: ticket.channelId || this.config.channelId,
        gatewayId: this.config.gatewayId,
        username: ticket.username,
        password: ticket.password,
      });
      return true;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  /** Reconfigures the runtime (used when the environment changes between sessions/tests). */
  public configure(config: MeshConfig = readMeshConfig()): void {
    this.config = config;
    this.status = config.url ? 'DISCONNECTED' : 'NOT_CONFIGURED';
    this.emit();
  }

  /** Connects if configured and not connected yet. Returns whether the mesh is usable. */
  public async connect(): Promise<boolean> {
    if (this.link && this.link !== 'mqtt') return this.isConnected();
    if (!this.isConfigured()) {
      // No public configuration: ask the server for a bridge ticket before giving up.
      await this.loadTicket();
    }
    if (!this.isConfigured()) {
      this.status = 'NOT_CONFIGURED';
      this.lastError =
        this.lastError ?? `Меш не настроен: задайте ${MESH_URL_ENV} или MESH_BROKER_WS_URL на сервере`;
      this.emit();
      return false;
    }
    if (this.isConnected()) return true;
    if (this.connecting) return this.connecting;

    this.connecting = this.openConnection().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async openConnection(): Promise<boolean> {
    this.status = 'CONNECTING';
    this.lastError = undefined;
    this.emit();

    try {
      const client = new MqttWebSocketClient({
        url: this.config.url,
        clientId: this.clientId,
        username: this.config.username,
        password: this.config.password,
        socketFactory: this.socketFactory,
      });
      client.on('error', (error) => {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.status = 'ERROR';
        this.emit();
      });
      client.on('close', () => {
        this.status = this.isConnected() ? 'DISCONNECTED' : this.status;
        this.emit();
      });

      await client.start();

      const bridge = new MqttBridgeTransport({
        client,
        channelId: this.config.channelId,
        gatewayId: this.config.gatewayId,
        topicPrefix: `${this.config.topicPrefix}/${this.config.channelId}/x`,
      });
      const engine = new LoRaMeshEngine({ transports: [bridge] });

      this.unsubscribeEngine?.();
      this.unsubscribeEngine = engine.onPacket((packet) => this.handleIncomingPacket(packet));

      await bridge.connect();

      this.client = client;
      this.bridge = bridge;
      this.engine = engine;
      this.link = 'mqtt';
      this.status = 'CONNECTED';
      this.lastError = undefined;
      this.emit();
      return true;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.status = 'ERROR';
      this.client = null;
      this.bridge = null;
      this.engine = null;
      this.emit();
      return false;
    }
  }

  private handleIncomingPacket(packet: MeshPacket): void {
    const payload = packet.decoded?.payload;
    if (!payload || payload.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      return; // Not a Treeline payload (other Meshtastic apps share the channel).
    }

    if (!parsed || typeof parsed !== 'object') return;
    const candidate = parsed as { app?: string; packet?: TransportPacket };
    if (candidate.app !== TREELINE_PAYLOAD_MARKER || !candidate.packet?.id) return;

    for (const listener of this.inboundListeners) {
      try {
        listener(candidate.packet);
      } catch (error) {
        console.error('[MESH] inbound listener failed:', error);
      }
    }
  }

  /** Delivers a transport packet over the mesh. Never reports success unless the frame was sent. */
  public async send(packet: TransportPacket): Promise<MeshSendResult> {
    const started = Date.now();

    if (!this.isConfigured()) {
      return { success: false, error: `Меш не настроен: задайте ${MESH_URL_ENV}` };
    }

    const connected = await this.connect();
    const direct = this.link !== null && this.link !== 'mqtt' ? this.radio : null;
    if (!connected || (!this.bridge && !direct)) {
      return { success: false, error: this.lastError ?? 'Не удалось подключиться к меш-шлюзу' };
    }

    const body = new TextEncoder().encode(
      JSON.stringify({ app: TREELINE_PAYLOAD_MARKER, packet })
    );

    const meshPacket: MeshPacket = {
      from: this.gatewayIdToNodeNum(),
      to: 0xffffffff,
      channel: 0,
      id: Date.now() & 0xffffffff,
      hop_limit: 3,
      want_ack: false,
      priority: packet.priority === 'EMERGENCY_SOS' ? 110 : 64,
      decoded: { portnum: PortNum.PRIVATE_APP, payload: body },
      rx_time: Math.floor(Date.now() / 1000),
    };

    // Encoding up front surfaces codec errors instead of silently "succeeding".
    encodeMeshPacket(meshPacket);

    const result = direct
      ? await direct.sendPacket(meshPacket)
      : await this.bridge!.sendPacket(meshPacket);
    if (!result.success) {
      this.lastError = result.error ?? 'Не удалось передать пакет в эфир';
      this.status = 'ERROR';
      this.emit();
      return { success: false, error: this.lastError };
    }

    return { success: true, latencyMs: Date.now() - started };
  }

  /** Decodes a raw mesh frame — exposed for diagnostics and tests. */
  public decodeFrame(bytes: Uint8Array): MeshPacket | null {
    try {
      return decodeMeshPacket(bytes);
    } catch {
      return null;
    }
  }

  private gatewayIdToNodeNum(): number {
    const hex = this.config.gatewayId.replace(/^!/, '');
    const parsed = Number.parseInt(hex, 16);
    return Number.isFinite(parsed) ? parsed >>> 0 : 1;
  }

  public async disconnect(): Promise<void> {
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
    try {
      await this.radio?.disconnect();
    } catch {
      // The device may already be unplugged; the link is torn down either way.
    }
    await this.bridge?.disconnect();
    await this.client?.end();
    this.radio = null;
    this.client = null;
    this.bridge = null;
    this.engine = null;
    this.link = null;
    this.status = this.config.url ? 'DISCONNECTED' : 'NOT_CONFIGURED';
    this.emit();
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch {
        // A faulty listener must not break the transport.
      }
    }
  }
}

/** Application-wide mesh runtime (one socket per browser tab). */
export const meshRuntime = new MeshRuntime();
