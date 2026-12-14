/**
 * Test-only MQTT 3.1.1 broker over WebSocket (`ws`).
 *
 * It is intentionally tiny but real: it speaks the wire protocol (CONNECT/CONNACK, SUBSCRIBE/
 * SUBACK, PUBLISH routing by topic filter, PINGREQ/PINGRESP) so the client under test is verified
 * over genuine WebSocket frames instead of a hand-rolled mock. Used only by the test suite.
 */

import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import {
  decodeMqttStream,
  decodePublish,
  encodeRemainingLength,
} from '../../src/transports/mqtt-websocket-client';

export interface LoopbackBrokerOptions {
  /** Reject connections whose CONNECT carries these credentials. */
  requireCredentials?: { username: string; password: string };
  port?: number;
}

export interface LoopbackBroker {
  url: string;
  port: number;
  /** Topics the broker saw published, in order. */
  published: { topic: string; payload: string }[];
  /** Usernames from successful CONNECTs. */
  clients: string[];
  /** Terminates every client socket but keeps listening — used to test reconnection. */
  dropConnections: () => void;
  close: () => Promise<void>;
}

function concatBuffers(parts: Buffer[]): Buffer {
  return Buffer.concat(parts);
}

function packet(type: number, flags: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([(type << 4) | flags]), encodeRemainingLength(body.length), body]);
}

function readString(body: Buffer, offset: number): { value: string; next: number } {
  const length = body.readUInt16BE(offset);
  return { value: body.subarray(offset + 2, offset + 2 + length).toString('utf8'), next: offset + 2 + length };
}

function parseConnectFlags(body: Buffer): { username?: string; password?: string } {
  // variable header: 2-byte "MQTT" len + 4 chars + level + flags + keepalive
  const protocolLength = body.readUInt16BE(0);
  const flagsOffset = 2 + protocolLength + 1;
  const flags = body[flagsOffset];
  let offset = flagsOffset + 1 + 2;

  const clientId = readString(body, offset);
  offset = clientId.next;

  let username: string | undefined;
  let password: string | undefined;

  if (flags & 0x80) {
    const parsed = readString(body, offset);
    username = parsed.value;
    offset = parsed.next;
  }
  if (flags & 0x40) {
    const parsed = readString(body, offset);
    password = parsed.value;
    offset = parsed.next;
  }

  return { username, password };
}

function topicMatches(filter: string, topic: string): boolean {
  if (filter === '#') return true;
  if (filter.endsWith('/#')) {
    const prefix = filter.slice(0, -1);
    return topic.startsWith(prefix);
  }
  if (filter.endsWith('+')) {
    return topic.startsWith(filter.slice(0, -1));
  }
  return filter === topic;
}

export async function startLoopbackBroker(options: LoopbackBrokerOptions = {}): Promise<LoopbackBroker> {
  const published: { topic: string; payload: string }[] = [];
  const clients: string[] = [];
  const subscriptions = new Map<WebSocket, Set<string>>();
  const sockets = new Set<WebSocket>();

  const server = new WebSocketServer({ port: options.port ?? 0, host: '127.0.0.1' });
  if (!server.address()) {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  }

  server.on('connection', (socket) => {
    sockets.add(socket);
    subscriptions.set(socket, new Set());
    let buffer: Buffer = Buffer.alloc(0);

    socket.on('message', (raw: Buffer) => {
      buffer = concatBuffers([buffer, raw]);
      const { packets, rest } = decodeMqttStream(new Uint8Array(buffer));
      buffer = Buffer.from(rest);

      for (const parsed of packets) {
        const body = Buffer.from(parsed.payload);

        if (parsed.type === 1) {
          const credentials = parseConnectFlags(body);
          const required = options.requireCredentials;
          if (required && (credentials.username !== required.username || credentials.password !== required.password)) {
            socket.send(packet(2, 0, Buffer.from([0, 4]))); // bad username or password
            socket.close();
            return;
          }
          clients.push(credentials.username ?? '');
          socket.send(packet(2, 0, Buffer.from([0, 0]))); // CONNACK accepted
          continue;
        }

        if (parsed.type === 8) {
          const packetId = body.readUInt16BE(0);
          let offset = 2;
          const granted: number[] = [];
          while (offset < body.length) {
            const filter = readString(body, offset);
            offset = filter.next;
            if (offset >= body.length) break;
            offset += 1; // requested QoS
            subscriptions.get(socket)?.add(filter.value);
            granted.push(0);
          }
          socket.send(packet(9, 0, Buffer.from([packetId >> 8, packetId & 0xff, ...granted])));
          continue;
        }

        if (parsed.type === 3) {
          const { topic, payload } = decodePublish(parsed);
          published.push({ topic, payload: Buffer.from(payload).toString('utf8') });
          const frame = packet(3, 0, concatBuffers([
            Buffer.from([topic.length >> 8, topic.length & 0xff]),
            Buffer.from(topic, 'utf8'),
            Buffer.from(payload),
          ]));
          for (const [peer, filters] of subscriptions) {
            if (peer.readyState !== 1) continue;
            for (const filter of filters) {
              if (topicMatches(filter, topic)) {
                peer.send(frame);
                break;
              }
            }
          }
          continue;
        }

        if (parsed.type === 12) {
          socket.send(packet(13, 0, Buffer.alloc(0)));
          continue;
        }
      }
    });

    socket.on('close', () => {
      sockets.delete(socket);
      subscriptions.delete(socket);
    });
  });

  const address = server.address() as AddressInfo;

  return {
    url: `ws://127.0.0.1:${address.port}`,
    port: address.port,
    published,
    clients,
    dropConnections: () => {
      for (const socket of sockets) socket.terminate();
    },
    close: async () => {
      for (const socket of sockets) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
