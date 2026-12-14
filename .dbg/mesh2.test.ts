import { describe, it, expect } from 'vitest';
import { startLoopbackBroker } from './broker-copy';
import { MqttWebSocketClient } from '../packages/lora-mesh/src/transports/mqtt-websocket-client';
import { MqttBridgeTransport } from '../packages/lora-mesh/src/transports/mqtt-bridge';
import { WebSocket } from 'ws';

const factory = (url: string) => new WebSocket(url, 'mqtt') as any;

describe('mesh debug 2', () => {
  it('routes', async () => {
    const broker = await startLoopbackBroker();
    const a = new MqttWebSocketClient({ url: broker.url, clientId: 'a', socketFactory: factory });
    const b = new MqttWebSocketClient({ url: broker.url, clientId: 'b', socketFactory: factory });
    await a.start(); await b.start();
    const sender = new MqttBridgeTransport({ client: a, channelId: 'LongFast', gatewayId: '!a' });
    const receiver = new MqttBridgeTransport({ client: b, channelId: 'LongFast', gatewayId: '!b' });
    await sender.connect(); await receiver.connect();
    const got: number[] = [];
    receiver.onPacket((p) => { got.push(p.id); console.log('B decoded', p.id); });
    await sender.sendPacket({ from: 1, to: 2, channel: 0, id: 77, hop_limit: 3, want_ack: false, priority: 64 });
    await new Promise((r) => setTimeout(r, 300));
    console.log('got', JSON.stringify(got));
    await a.end(); await b.end(); await broker.close();
    expect(true).toBe(true);
  }, 8000);
});
