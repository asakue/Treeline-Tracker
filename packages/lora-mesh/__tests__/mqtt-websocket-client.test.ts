/**
 * Real-socket tests for the MQTT-over-WebSocket client: the client speaks MQTT 3.1.1 over a genuine
 * WebSocket connection to the loopback broker, so frame encoding, session handling and topic
 * routing are exercised end to end (no mocked socket).
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  MqttWebSocketClient,
  decodeMqttStream,
  decodePublish,
  encodeConnect,
  encodePublish,
  encodeRemainingLength,
  encodeSubscribe,
} from '../src/transports/mqtt-websocket-client';
import { startLoopbackBroker, type LoopbackBroker } from './support/loopback-mqtt-broker';
import { WebSocket as NodeWebSocket } from 'ws';
import type { WebSocketLike } from '../src/transports/mqtt-websocket-client';
import { MqttBridgeTransport } from '../src/transports/mqtt-bridge';
import type { MeshPacket } from '../src/protobuf/types';

let broker: LoopbackBroker | null = null;
const clients: MqttWebSocketClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.end();
  }
  await broker?.close();
  broker = null;
});

/** Real socket in the Node realm: same implementation as the browser default, same frames. */
const nodeSocketFactory = (url: string): WebSocketLike =>
  new NodeWebSocket(url, 'mqtt') as unknown as WebSocketLike;

function client(options: Omit<ConstructorParameters<typeof MqttWebSocketClient>[0], 'socketFactory'>) {
  return new MqttWebSocketClient({ ...options, socketFactory: nodeSocketFactory });
}

function track(client: MqttWebSocketClient): MqttWebSocketClient {
  clients.push(client);
  return client;
}

describe('MQTT wire format', () => {
  it('encodes remaining length as a varint', () => {
    expect(Array.from(encodeRemainingLength(0))).toEqual([0]);
    expect(Array.from(encodeRemainingLength(127))).toEqual([127]);
    expect(Array.from(encodeRemainingLength(128))).toEqual([0x80, 0x01]);
    expect(Array.from(encodeRemainingLength(16383))).toEqual([0xff, 0x7f]);
    expect(Array.from(encodeRemainingLength(16384))).toEqual([0x80, 0x80, 0x01]);
  });

  it('encodes CONNECT with credentials and clean-session flags', () => {
    const frame = encodeConnect({ clientId: 'hiker-1', username: 'u', password: 'p', keepaliveSeconds: 30 });

    expect(frame[0] >> 4).toBe(1); // CONNECT
    const decoded = decodeMqttStream(frame);
    expect(decoded.packets).toHaveLength(1);
    const body = Buffer.from(decoded.packets[0].payload);
    expect(body.subarray(2, 6).toString()).toBe('MQTT');
    expect(body[6]).toBe(4); // protocol level 3.1.1
    const flags = body[7];
    expect(flags & 0x02).toBe(0x02); // clean session
    expect(flags & 0x80).toBe(0x80); // username
    expect(flags & 0x40).toBe(0x40); // password
    expect(body.readUInt16BE(8)).toBe(30); // keepalive
  });

  it('encodes SUBSCRIBE with the mandatory 0b0010 flags', () => {
    const frame = encodeSubscribe(7, 'treeline/grp_1/#');
    expect(frame[0]).toBe(0x82);
    const body = Buffer.from(decodeMqttStream(frame).packets[0].payload);
    expect(body.readUInt16BE(0)).toBe(7);
  });

  it('round-trips PUBLISH payloads', () => {
    const frame = encodePublish('treeline/grp_1/chat', new TextEncoder().encode('привет'));
    const { packets } = decodeMqttStream(frame);
    expect(packets[0].type).toBe(3);
    const decoded = decodePublish(packets[0]);
    expect(decoded.topic).toBe('treeline/grp_1/chat');
    expect(Buffer.from(decoded.payload).toString('utf8')).toBe('привет');
  });

  it('buffers partial packets until they are complete', () => {
    const frame = Array.from(encodePublish('a/b', new TextEncoder().encode('0123456789')));

    const first = decodeMqttStream(new Uint8Array(frame.slice(0, 6)));
    expect(first.packets).toHaveLength(0);
    expect(first.rest.length).toBe(6);

    const second = decodeMqttStream(new Uint8Array([...frame]));
    expect(second.packets).toHaveLength(1);
    expect(second.rest.length).toBe(0);
  });
});

describe('MqttWebSocketClient against a real broker', () => {
  it('connects, subscribes and receives what another client publishes', async () => {
    broker = await startLoopbackBroker();
    const sender = track(client({ url: broker.url, clientId: 'sender' }));
    const receiver = track(client({ url: broker.url, clientId: 'receiver' }));

    await sender.start();
    await receiver.start();
    expect(sender.getState()).toBe('CONNECTED');
    expect(broker.clients).toEqual(['', '']);

    const received: string[] = [];
    receiver.on('message', (topic: unknown, payload: unknown) => {
      received.push(`${String(topic)}:${Buffer.from(payload as Uint8Array).toString('utf8')}`);
    });
    await new Promise<void>((resolve, reject) => {
      receiver.subscribe('treeline/demo/#', {}, (err) => (err ? reject(err) : resolve()));
    });

    await new Promise<void>((resolve, reject) => {
      sender.publish('treeline/demo/chat', 'новая точка', {}, (err) => (err ? reject(err) : resolve()));
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual(['treeline/demo/chat:новая точка']);
    expect(broker.published).toEqual([{ topic: 'treeline/demo/chat', payload: 'новая точка' }]);
  });

  it('sends credentials the broker can verify', async () => {
    broker = await startLoopbackBroker({ requireCredentials: { username: 'hiker', password: 'secret' } });

    const good = track(client({ url: broker.url, clientId: 'good', username: 'hiker', password: 'secret' }));
    await good.start();
    expect(good.getState()).toBe('CONNECTED');

    const bad = track(client({
      url: broker.url,
      clientId: 'bad',
      username: 'hiker',
      password: 'wrong',
      reconnectBaseDelayMs: 60_000,
    }));
    await expect(bad.start()).rejects.toThrow(/bad username or password/);
    expect(bad.getState()).toBe('DISCONNECTED');
  });

  it('reports an error and disconnects when the broker closes the socket', async () => {
    broker = await startLoopbackBroker();
    const closing = track(client({
      url: broker.url,
      clientId: 'closing',
      reconnectBaseDelayMs: 60_000,
    }));
    await closing.start();

    const closed = new Promise<void>((resolve) => closing.on('close', () => resolve()));
    await broker.close();
    broker = null;

    await closed;
    expect(closing.getState()).toBe('DISCONNECTED');
  });

  it('keeps publishing available after a reconnect', async () => {
    broker = await startLoopbackBroker();
    const resilient = track(client({
      url: broker.url,
      clientId: 'resilient',
      reconnectBaseDelayMs: 20,
    }));
    await resilient.start();

    const reconnected = new Promise<void>((resolve) => resilient.on('reconnect', () => resolve()));
    broker.dropConnections();
    await reconnected;

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = setInterval(() => {
        if (resilient.getState() === 'CONNECTED') {
          clearInterval(check);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(check);
          reject(new Error('client did not reconnect in time'));
        }
      }, 20);
    });

    await new Promise<void>((resolve, reject) => {
      resilient.publish('treeline/demo/location', 'ok', {}, (err) => (err ? reject(err) : resolve()));
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broker.published.at(-1)).toEqual({ topic: 'treeline/demo/location', payload: 'ok' });
  });
});

describe('MqttBridgeTransport over the real client', () => {
  it('delivers a MeshPacket through the broker and decodes it on the other side', async () => {
    broker = await startLoopbackBroker();

    const senderClient = track(client({ url: broker.url, clientId: 'mesh-a' }));
    const receiverClient = track(client({ url: broker.url, clientId: 'mesh-b' }));
    await senderClient.start();
    await receiverClient.start();

    const sender = new MqttBridgeTransport({ client: senderClient, channelId: 'LongFast', gatewayId: '!a' });
    const receiver = new MqttBridgeTransport({ client: receiverClient, channelId: 'LongFast', gatewayId: '!b' });
    await sender.connect();
    await receiver.connect();

    const received: MeshPacket[] = [];
    receiver.onPacket((packet) => received.push(packet));

    const packet: MeshPacket = {
      from: 0x11111111,
      to: 0xffffffff,
      channel: 0,
      id: 4242,
      hop_limit: 3,
      want_ack: false,
      priority: 64,
    };

    const result = await sender.sendPacket(packet);
    expect(result.success).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(1);
    expect(received[0].id).toBe(4242);
    expect(received[0].from).toBe(0x11111111);
  });
});
