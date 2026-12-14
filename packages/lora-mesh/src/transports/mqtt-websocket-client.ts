/**
 * Minimal MQTT 3.1.1 client over a WebSocket connection.
 *
 * Why hand-written: the app talks to the Mosquitto bridge from the browser (MQTT over WebSocket on
 * `ws://…:9001`), and the mesh package deliberately ships with **zero runtime dependencies**. This
 * client implements exactly what the mesh needs — CONNECT/SUBSCRIBE/PUBLISH (QoS 0)/PINGREQ plus
 * automatic reconnection — and nothing else.
 *
 * It implements `MqttClientLike` from `mqtt-bridge.ts`, so it plugs straight into
 * `MqttBridgeTransport`. `socketFactory` allows tests to drive real MQTT frames through a fake or a
 * real (`ws`) socket without touching the global WebSocket.
 */

import type { MqttClientLike } from './mqtt-bridge';

/** Subset of the browser WebSocket API used here (also satisfied by `ws` in Node). */
export interface WebSocketLike {
  readyState: number;
  binaryType?: string;
  send(data: ArrayBuffer | Uint8Array | string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
}

export interface MqttWebSocketClientOptions {
  /** Broker WebSocket URL, e.g. `ws://localhost:9001`. */
  url: string;
  clientId: string;
  username?: string;
  password?: string;
  /** Keep-alive interval in seconds (0 disables the ping timer). */
  keepaliveSeconds?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  connectTimeoutMs?: number;
  /** Injectable for tests; defaults to the global WebSocket with the `mqtt` subprotocol. */
  socketFactory?: (url: string) => WebSocketLike;
}

export type MqttConnectionState = 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED';

const PACKET_TYPE = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  SUBSCRIBE: 8,
  SUBACK: 9,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const;

const MAX_PACKET_ID = 0xffff;

// ---------------------------------------------------------------------------------------------
// Wire format helpers (exported for tests and for anyone debugging the bridge)
// ---------------------------------------------------------------------------------------------

export function encodeRemainingLength(length: number): Uint8Array {
  const bytes: number[] = [];
  let value = length;
  do {
    let digit = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) digit |= 0x80;
    bytes.push(digit);
  } while (value > 0);
  return new Uint8Array(bytes);
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uint16(value: number): Uint8Array {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function lengthPrefixed(value: string): Uint8Array {
  const bytes = utf8(value);
  return concat([uint16(bytes.length), bytes]);
}

function withFixedHeader(type: number, flags: number, body: Uint8Array): Uint8Array {
  return concat([new Uint8Array([(type << 4) | flags]), encodeRemainingLength(body.length), body]);
}

export interface MqttConnectParams {
  clientId: string;
  username?: string;
  password?: string;
  keepaliveSeconds?: number;
  cleanSession?: boolean;
}

export function encodeConnect(params: MqttConnectParams): Uint8Array {
  const cleanSession = params.cleanSession ?? true;
  let flags = cleanSession ? 0x02 : 0x00;
  if (params.username) flags |= 0x80;
  if (params.password) flags |= 0x40;

  const payload = [lengthPrefixed(params.clientId)];
  if (params.username) payload.push(lengthPrefixed(params.username));
  if (params.password) payload.push(lengthPrefixed(params.password));

  const variableHeader = concat([
    lengthPrefixed('MQTT'),
    new Uint8Array([4 /* protocol level 3.1.1 */, flags]),
    uint16(params.keepaliveSeconds ?? 60),
  ]);

  return withFixedHeader(PACKET_TYPE.CONNECT, 0, concat([variableHeader, ...payload]));
}

export function encodeSubscribe(packetId: number, topic: string, qos = 0): Uint8Array {
  const body = concat([uint16(packetId), lengthPrefixed(topic), new Uint8Array([qos & 0x03])]);
  return withFixedHeader(PACKET_TYPE.SUBSCRIBE, 0x02, body);
}

export function encodePublish(topic: string, payload: Uint8Array, retain = false): Uint8Array {
  const body = concat([lengthPrefixed(topic), payload]);
  return withFixedHeader(PACKET_TYPE.PUBLISH, retain ? 0x01 : 0x00, body);
}

export function encodePingReq(): Uint8Array {
  return new Uint8Array([PACKET_TYPE.PINGREQ << 4, 0]);
}

export function encodeDisconnect(): Uint8Array {
  return new Uint8Array([PACKET_TYPE.DISCONNECT << 4, 0]);
}

export interface DecodedMqttPacket {
  type: number;
  flags: number;
  payload: Uint8Array;
}

/**
 * Pulls complete MQTT packets out of a byte stream. Returns the packets that are fully buffered and
 * the leftover bytes that belong to the next (still incomplete) packet.
 */
export function decodeMqttStream(buffer: Uint8Array): { packets: DecodedMqttPacket[]; rest: Uint8Array } {
  const packets: DecodedMqttPacket[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    if (offset + 1 >= buffer.length) break;

    const header = buffer[offset];
    let multiplier = 1;
    let remaining = 0;
    let index = offset + 1;
    let complete = false;

    while (index < buffer.length) {
      const digit = buffer[index++];
      remaining += (digit & 0x7f) * multiplier;
      multiplier *= 128;
      if ((digit & 0x80) === 0) {
        complete = true;
        break;
      }
      if (multiplier > 128 * 128 * 128) break;
    }

    if (!complete) break;
    if (index + remaining > buffer.length) break;

    packets.push({
      type: header >> 4,
      flags: header & 0x0f,
      payload: buffer.subarray(index, index + remaining),
    });
    offset = index + remaining;
  }

  return { packets, rest: buffer.subarray(offset) };
}

export interface DecodedPublish {
  topic: string;
  payload: Uint8Array;
}

export function decodePublish(packet: DecodedMqttPacket): DecodedPublish {
  const qos = (packet.flags >> 1) & 0x03;
  const view = packet.payload;
  const topicLength = (view[0] << 8) | view[1];
  const topic = new TextDecoder().decode(view.subarray(2, 2 + topicLength));
  const payloadStart = 2 + topicLength + (qos > 0 ? 2 : 0);
  return { topic, payload: view.subarray(payloadStart) };
}

// ---------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------

type Listener = (...args: unknown[]) => void;

export class MqttWebSocketClient implements MqttClientLike {
  private readonly url: string;
  private readonly clientId: string;
  private readonly username?: string;
  private readonly password?: string;
  private readonly keepaliveSeconds: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly connectTimeoutMs: number;
  private readonly socketFactory: (url: string) => WebSocketLike;

  private socket: WebSocketLike | null = null;
  private state: MqttConnectionState = 'IDLE';
  private manualClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  private inbound: Uint8Array = new Uint8Array(0);
  private packetId = 0;
  private pendingSubscribe = new Map<number, (err: Error | null) => void>();
  private subscriptions = new Set<string>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(options: MqttWebSocketClientOptions) {
    if (!options.url) throw new Error('MqttWebSocketClient: url is required');
    if (!options.clientId) throw new Error('MqttWebSocketClient: clientId is required');

    this.url = options.url;
    this.clientId = options.clientId;
    this.username = options.username;
    this.password = options.password;
    this.keepaliveSeconds = options.keepaliveSeconds ?? 30;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 1_000;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 30_000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.socketFactory =
      options.socketFactory ??
      ((url) => {
        const Ctor = (globalThis as { WebSocket?: new (u: string, protocols?: string | string[]) => WebSocketLike })
          .WebSocket;
        if (!Ctor) throw new Error('MqttWebSocketClient: WebSocket is not available in this environment');
        return new Ctor(url, 'mqtt');
      });
  }

  public getState(): MqttConnectionState {
    return this.state;
  }

  public on(event: string, listener: Listener): void {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
  }

  public removeListener(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      try {
        listener(...args);
      } catch {
        // A faulty consumer must not break the transport.
      }
    }
  }

  /** Connects (idempotent) and resolves once the broker accepted the session. */
  public connect(): void {
    if (this.state === 'CONNECTING' || this.state === 'CONNECTED') return;
    this.manualClose = false;
    this.openSocket();
  }

  /** Promise flavour used by callers that need to await the handshake (and its outcome). */
  public connectAsync(): Promise<void> {
    if (this.state === 'CONNECTED') return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const onConnect = () => {
        cleanup();
        resolve();
      };
      const onError = (error: unknown) => {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      const cleanup = () => {
        this.removeListener('connect', onConnect);
        this.removeListener('error', onError);
      };
      this.on('connect', onConnect);
      this.on('error', onError);
      this.connect();
    });
  }

  private openSocket(): void {
    this.state = 'CONNECTING';
    this.inbound = new Uint8Array(0);

    let socket: WebSocketLike;
    try {
      socket = this.socketFactory(this.url);
    } catch (error) {
      this.state = 'DISCONNECTED';
      this.emit('error', error);
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      this.send(encodeConnect({
        clientId: this.clientId,
        username: this.username,
        password: this.password,
        keepaliveSeconds: this.keepaliveSeconds,
      }));
    };
    socket.onmessage = (event) => this.handleFrame(event.data);
    socket.onerror = (event) => {
      this.emit('error', event);
    };
    socket.onclose = () => {
      this.handleClose();
    };

    this.connectTimer = setTimeout(() => {
      if (this.state !== 'CONNECTED') {
        this.emit('error', new Error(`MQTT connect timeout after ${this.connectTimeoutMs}ms`));
        try {
          socket.close();
        } catch {
          // ignore
        }
        this.handleClose();
      }
    }, this.connectTimeoutMs);
  }

  private send(bytes: Uint8Array): void {
    const socket = this.socket;
    if (!socket || socket.readyState > 1) return;
    socket.send(bytes);
  }

  private handleFrame(data: unknown): void {
    // Browsers hand binary frames over as Blob unless `binaryType` was honoured.
    if (
      data &&
      typeof (data as Blob).arrayBuffer === 'function' &&
      !isArrayBufferLike(data) &&
      !ArrayBuffer.isView(data)
    ) {
      void (data as Blob).arrayBuffer().then((buffer) => this.handleFrame(buffer));
      return;
    }

    const bytes = toBytes(data);
    if (!bytes) return;

    this.inbound = concat([this.inbound, bytes]);
    const { packets, rest } = decodeMqttStream(this.inbound);
    this.inbound = rest;

    for (const packet of packets) {
      switch (packet.type) {
        case PACKET_TYPE.CONNACK: {
          const returnCode = packet.payload[1] ?? 0;
          if (returnCode !== 0) {
            const reasons: Record<number, string> = {
              1: 'unacceptable protocol version',
              2: 'identifier rejected',
              3: 'server unavailable',
              4: 'bad username or password',
              5: 'not authorised',
            };
            this.emit('error', new Error(`MQTT connection refused: ${reasons[returnCode] ?? `code ${returnCode}`}`));
            this.handleClose();
            return;
          }
          this.onConnected();
          break;
        }
        case PACKET_TYPE.SUBACK: {
          const packetId = (packet.payload[0] << 8) | packet.payload[1];
          const failure = (packet.payload[2] ?? 0) === 0x80;
          const callback = this.pendingSubscribe.get(packetId);
          this.pendingSubscribe.delete(packetId);
          callback?.(failure ? new Error('MQTT subscribe rejected by the broker') : null);
          if (failure) this.emit('error', new Error('MQTT subscribe rejected by the broker'));
          break;
        }
        case PACKET_TYPE.PUBLISH: {
          const { topic, payload } = decodePublish(packet);
          this.emit('message', topic, payload);
          break;
        }
        case PACKET_TYPE.PINGRESP:
          break;
        default:
          break;
      }
    }
  }

  private onConnected(): void {
    this.state = 'CONNECTED';
    this.reconnectAttempt = 0;
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }

    for (const topic of this.subscriptions) {
      this.sendSubscribe(topic, undefined);
    }
    this.startKeepalive();
    this.emit('connect');
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    if (this.keepaliveSeconds <= 0) return;
    const intervalMs = Math.max(1000, Math.floor((this.keepaliveSeconds * 1000) / 2));
    this.keepaliveTimer = setInterval(() => {
      this.send(encodePingReq());
    }, intervalMs);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private handleClose(): void {
    this.stopKeepalive();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.socket = null;
    this.state = 'DISCONNECTED';

    for (const [, callback] of this.pendingSubscribe) {
      callback(new Error('MQTT connection closed'));
    }
    this.pendingSubscribe.clear();

    this.emit('close');
    if (!this.manualClose) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manualClose) return;

    const delay = Math.min(
      this.reconnectBaseDelayMs * Math.pow(2, this.reconnectAttempt),
      this.reconnectMaxDelayMs
    );
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualClose) return;
      this.emit('reconnect', this.reconnectAttempt);
      this.openSocket();
    }, delay);
  }

  private nextPacketId(): number {
    this.packetId = (this.packetId % MAX_PACKET_ID) + 1;
    return this.packetId;
  }

  private sendSubscribe(topic: string, callback?: (err: Error | null) => void): void {
    if (this.state !== 'CONNECTED') {
      callback?.(new Error('MQTT transport not connected'));
      return;
    }
    const packetId = this.nextPacketId();
    if (callback) this.pendingSubscribe.set(packetId, callback);
    this.send(encodeSubscribe(packetId, topic));
  }

  public subscribe(
    topic: string | string[],
    _options?: unknown,
    callback?: (err: Error | null) => void
  ): void {
    const topics = Array.isArray(topic) ? topic : [topic];
    for (const entry of topics) {
      this.subscriptions.add(entry);
      this.sendSubscribe(entry, callback);
    }
  }

  public unsubscribe(topic: string | string[], _options?: unknown, callback?: (err: Error | null) => void): void {
    const topics = Array.isArray(topic) ? topic : [topic];
    for (const entry of topics) {
      this.subscriptions.delete(entry);
    }
    callback?.(null);
  }

  public publish(
    topic: string,
    message: Uint8Array | string,
    _options?: unknown,
    callback?: (err?: Error) => void
  ): void {
    if (this.state !== 'CONNECTED') {
      callback?.(new Error('MQTT transport not connected'));
      return;
    }
    try {
      const payload = typeof message === 'string' ? utf8(message) : message;
      this.send(encodePublish(topic, payload));
      callback?.();
    } catch (error) {
      callback?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  public async end(_force?: boolean, callback?: () => void): Promise<void> {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopKeepalive();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }

    const socket = this.socket;
    if (socket) {
      try {
        this.send(encodeDisconnect());
      } catch {
        // best effort
      }
      try {
        socket.close();
      } catch {
        // best effort
      }
    }
    this.socket = null;
    this.state = 'DISCONNECTED';
    callback?.();
  }

  /** Opens the socket and waits for the broker's CONNACK. */
  public async start(): Promise<void> {
    await this.connectAsync();
  }
}

/**
 * `instanceof ArrayBuffer` is unreliable here: sockets may deliver buffers from another realm
 * (jsdom vs Node, worker vs window), so the tag is checked structurally instead.
 */
function isArrayBufferLike(value: unknown): boolean {
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
}

function toBytes(data: unknown): Uint8Array | null {
  if (!data) return null;
  if (typeof data === 'string') {
    // Text frames are not used by MQTT, but tolerate them.
    return utf8(data);
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (isArrayBufferLike(data)) {
    return new Uint8Array(data as ArrayBuffer);
  }
  if (Array.isArray(data)) return new Uint8Array(data);
  return null;
}
