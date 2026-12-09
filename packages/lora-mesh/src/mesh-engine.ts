/**
 * LoRaMeshEngine: Central multiplexer and event dispatcher for Meshtastic networks.
 * Connects hardware transports, maintains NodeDB, rejects duplicate packets, and routes application messages.
 */

import { ILoRaMeshTransport, DeliveryResult, MeshTransportStatus } from './transports/interfaces';
import { MeshPacket, PortNum, NODENUM_BROADCAST } from './protobuf/types';
import { PacketDeduplicator } from './routing/packet-deduplicator';
import { NodeDB } from './routing/node-db';
import { decodePosition } from './protobuf/position';
import { decodeUser } from './protobuf/user';
import { decodeTelemetry } from './protobuf/telemetry';
import { decodeWaypoint } from './protobuf/waypoint';
import { decodeChatMessage, buildChatPacket } from './codec/chat-codec';
import { buildPositionPacket, decodeGps, DecodedGps } from './codec/gps-codec';
import { DistressCodec, SosBeaconOptions, ParsedSosAlert } from './codec/distress-codec';

export type MeshEngineEventHandler<T> = (data: T) => void;

export interface LoRaMeshEngineOptions {
  myNodeNum?: number;
  transports?: ILoRaMeshTransport[];
  dedupWindowMs?: number;
}

export class LoRaMeshEngine {
  public myNodeNum: number;
  public readonly nodeDb = new NodeDB();

  private readonly deduplicator: PacketDeduplicator;
  private transports = new Map<string, ILoRaMeshTransport>();
  private unsubscribeMap = new Map<string, () => void>();

  private packetListeners = new Set<MeshEngineEventHandler<MeshPacket>>();
  private chatListeners = new Set<MeshEngineEventHandler<{ from: number; to: number; text: string; packet: MeshPacket }>>();
  private positionListeners = new Set<MeshEngineEventHandler<{ from: number; position: DecodedGps; packet: MeshPacket }>>();
  private distressListeners = new Set<MeshEngineEventHandler<{ from: number; alert: ParsedSosAlert; packet: MeshPacket }>>();
  private nodeUpdateListeners = new Set<MeshEngineEventHandler<{ from: number; packet: MeshPacket }>>();
  private statusListeners = new Set<MeshEngineEventHandler<{ transportName: string; status: MeshTransportStatus }>>();

  constructor(options: LoRaMeshEngineOptions = {}) {
    this.myNodeNum = options.myNodeNum ?? Math.floor(Math.random() * 0xffffffff);
    this.deduplicator = new PacketDeduplicator(options.dedupWindowMs ?? 30000);

    if (options.transports) {
      for (const t of options.transports) {
        this.addTransport(t);
      }
    }
  }

  public addTransport(transport: ILoRaMeshTransport): void {
    this.transports.set(transport.name, transport);

    const unsubPacket = transport.onPacket((packet) => {
      this.handleIncomingPacket(packet);
    });

    const unsubStatus = transport.onStatusChange?.((status) => {
      this.emit(this.statusListeners, { transportName: transport.name, status });
    });

    this.unsubscribeMap.set(transport.name, () => {
      unsubPacket();
      unsubStatus?.();
    });
  }

  public removeTransport(name: string): boolean {
    const unsub = this.unsubscribeMap.get(name);
    if (unsub) {
      unsub();
      this.unsubscribeMap.delete(name);
    }
    return this.transports.delete(name);
  }

  public getTransports(): ILoRaMeshTransport[] {
    return Array.from(this.transports.values());
  }

  public async connectAll(): Promise<void> {
    for (const t of this.transports.values()) {
      try {
        await t.connect();
      } catch {
        // Continue attempting other transports
      }
    }
  }

  public async disconnectAll(): Promise<void> {
    for (const t of this.transports.values()) {
      await t.disconnect().catch(() => {});
    }
  }

  public handleIncomingPacket(packet: MeshPacket): void {
    if (this.deduplicator.isDuplicate(packet)) {
      return;
    }

    this.nodeDb.updateFromPacket(packet);
    this.emit(this.packetListeners, packet);

    if (DistressCodec.isDistressPacket(packet)) {
      const alert = DistressCodec.parseSosPacket(packet);
      if (alert) {
        this.emit(this.distressListeners, { from: packet.from, alert, packet });
      }
    }

    if (packet.decoded) {
      this.routeApplicationPayload(packet);
    }
  }

  private emit<T>(listeners: Set<MeshEngineEventHandler<T>>, payload: T): void {
    for (const listener of listeners) {
      listener(payload);
    }
  }

  private subscribe<T>(listeners: Set<MeshEngineEventHandler<T>>, handler: MeshEngineEventHandler<T>): () => void {
    listeners.add(handler);
    return () => listeners.delete(handler);
  }

  private routeApplicationPayload(packet: MeshPacket): void {
    const { portnum, payload } = packet.decoded!;

    switch (portnum) {
      case PortNum.TEXT_MESSAGE_APP: {
        const text = decodeChatMessage(payload);
        this.emit(this.chatListeners, { from: packet.from, to: packet.to, text, packet });
        break;
      }

      case PortNum.POSITION_APP: {
        try {
          const rawPos = decodePosition(payload);
          this.nodeDb.updatePosition(packet.from, rawPos);
          const decodedGps = decodeGps(rawPos);
          this.emit(this.positionListeners, { from: packet.from, position: decodedGps, packet });
        } catch {
          // ignore corrupted position payload
        }
        break;
      }

      case PortNum.NODEINFO_APP: {
        try {
          const user = decodeUser(payload);
          this.nodeDb.updateUser(packet.from, user);
          this.emit(this.nodeUpdateListeners, { from: packet.from, packet });
        } catch {
          // ignore corrupted user payload
        }
        break;
      }

      case PortNum.TELEMETRY_APP: {
        try {
          const telemetry = decodeTelemetry(payload);
          this.nodeDb.updateTelemetry(packet.from, telemetry);
          this.emit(this.nodeUpdateListeners, { from: packet.from, packet });
        } catch {
          // ignore corrupted telemetry payload
        }
        break;
      }

      case PortNum.WAYPOINT_APP: {
        try {
          decodeWaypoint(payload);
        } catch {
          // ignore corrupted waypoint payload
        }
        break;
      }
    }
  }

  public async sendPacket(packet: MeshPacket): Promise<DeliveryResult> {
    const connectedTransports = Array.from(this.transports.values()).filter(
      (t) => t.getStatus() === 'CONNECTED'
    );

    if (connectedTransports.length === 0) {
      return { success: false, packetId: packet.id, error: 'No connected transports available' };
    }

    let lastResult: DeliveryResult = { success: false, packetId: packet.id };
    for (const t of connectedTransports) {
      const res = await t.sendPacket(packet);
      if (res.success) {
        lastResult = res;
      }
    }

    return lastResult;
  }

  public async sendChat(text: string, toNode: number = NODENUM_BROADCAST): Promise<DeliveryResult> {
    const packet = buildChatPacket(this.myNodeNum, toNode, text);
    return this.sendPacket(packet);
  }

  public async sendPosition(latitude: number, longitude: number, altitude?: number): Promise<DeliveryResult> {
    const packet = buildPositionPacket(this.myNodeNum, NODENUM_BROADCAST, latitude, longitude, altitude);
    return this.sendPacket(packet);
  }

  public async sendDistress(
    options: Omit<SosBeaconOptions, 'fromNode'>
  ): Promise<{ textResult: DeliveryResult; positionResult: DeliveryResult }> {
    const beacon = DistressCodec.buildSosBeacon({
      ...options,
      fromNode: this.myNodeNum,
    });

    const textResult = await this.sendPacket(beacon.textPacket);
    const positionResult = await this.sendPacket(beacon.positionPacket);

    return { textResult, positionResult };
  }

  public onPacket(handler: MeshEngineEventHandler<MeshPacket>): () => void {
    return this.subscribe(this.packetListeners, handler);
  }

  public onChat(
    handler: MeshEngineEventHandler<{ from: number; to: number; text: string; packet: MeshPacket }>
  ): () => void {
    return this.subscribe(this.chatListeners, handler);
  }

  public onPosition(
    handler: MeshEngineEventHandler<{ from: number; position: DecodedGps; packet: MeshPacket }>
  ): () => void {
    return this.subscribe(this.positionListeners, handler);
  }

  public onDistress(
    handler: MeshEngineEventHandler<{ from: number; alert: ParsedSosAlert; packet: MeshPacket }>
  ): () => void {
    return this.subscribe(this.distressListeners, handler);
  }

  public onNodeUpdate(handler: MeshEngineEventHandler<{ from: number; packet: MeshPacket }>): () => void {
    return this.subscribe(this.nodeUpdateListeners, handler);
  }

  public onStatus(
    handler: MeshEngineEventHandler<{ transportName: string; status: MeshTransportStatus }>
  ): () => void {
    return this.subscribe(this.statusListeners, handler);
  }
}
