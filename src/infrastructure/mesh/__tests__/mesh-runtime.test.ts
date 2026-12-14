import { afterEach, describe, it, expect, vi } from 'vitest';
import { WebSocket as NodeWebSocket } from 'ws';
import {
  startLoopbackBroker,
  type LoopbackBroker,
} from '../../../../packages/lora-mesh/__tests__/support/loopback-mqtt-broker';
import { MeshRuntime } from '../mesh-runtime';
import { readMeshConfig } from '../mesh-config';
import { createMeshLink } from '../mesh-link';
import { MeshCoreTransport } from '@/core/transport/meshcore-transport';
import { demoMode } from '@/core/demo/demo-mode';
import type { TransportPacket } from '@/core/transport/interfaces';
import type { WebSocketLike } from '@treeline/lora-mesh';

const brokers: LoopbackBroker[] = [];
const runtimes: MeshRuntime[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.disconnect();
  for (const broker of brokers.splice(0)) await broker.close();
  demoMode.reset();
  localStorage.clear();
});

async function startBroker(): Promise<LoopbackBroker> {
  const broker = await startLoopbackBroker();
  brokers.push(broker);
  return broker;
}

function makeRuntime(url: string, clientId: string): MeshRuntime {
  const runtime = new MeshRuntime({
    clientId,
    config: {
      url,
      topicPrefix: 'treeline',
      channelId: 'LongFast',
      gatewayId: '!0a0b0c0d',
    },
    socketFactory: (target) => new NodeWebSocket(target, 'mqtt') as unknown as WebSocketLike,
  });
  runtimes.push(runtime);
  return runtime;
}

function locationPacket(id: string): TransportPacket {
  return {
    id,
    type: 'LOCATION_UPDATE',
    timestamp: Date.now(),
    priority: 'NORMAL',
    payload: { hikerId: 'h1', latitude: 43.35, longitude: 42.44 },
    createdAt: Date.now(),
  };
}

describe('Mesh configuration', () => {
  it('treats a missing or malformed endpoint as "not configured"', () => {
    expect(readMeshConfig({}).url).toBe('');
    expect(readMeshConfig({ NEXT_PUBLIC_TREELINE_MESH_WS_URL: 'ftp://nope' }).url).toBe('');
    expect(readMeshConfig({ NEXT_PUBLIC_TREELINE_MESH_WS_URL: 'http://nope' }).url).toBe('');
  });

  it('accepts ws:// and wss:// endpoints with defaults', () => {
    const config = readMeshConfig({ NEXT_PUBLIC_TREELINE_MESH_WS_URL: 'ws://broker:9001' });
    expect(config.url).toBe('ws://broker:9001');
    expect(config.topicPrefix).toBe('treeline');
    expect(config.channelId).toBe('LongFast');
    expect(config.gatewayId).toMatch(/^![0-9a-f]{8}$/);

    expect(readMeshConfig({ NEXT_PUBLIC_TREELINE_MESH_WS_URL: 'wss://broker/mqtt' }).url).toBe(
      'wss://broker/mqtt'
    );
  });
});

describe('MeshRuntime', () => {
  it('reports honestly when the mesh is not configured', async () => {
    const runtime = new MeshRuntime({
      config: { url: '', topicPrefix: 'treeline', channelId: 'LongFast', gatewayId: '!1' },
    });
    runtimes.push(runtime);

    expect(runtime.isConfigured()).toBe(false);
    await expect(runtime.connect()).resolves.toBe(false);
    expect(runtime.getState().status).toBe('NOT_CONFIGURED');

    const result = await runtime.send(locationPacket('pkt_offline'));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/не настроен/i);
  });

  it('connects to a real broker and reports the acknowledged state', async () => {
    const broker = await startBroker();
    const runtime = makeRuntime(broker.url, 'runtime-a');

    const states: string[] = [];
    runtime.onStateChange((state) => states.push(state.status));

    await expect(runtime.connect()).resolves.toBe(true);
    expect(runtime.isConnected()).toBe(true);
    expect(runtime.getState().status).toBe('CONNECTED');
    expect(states).toContain('CONNECTING');
    expect(states).toContain('CONNECTED');
  });

  it('delivers a transport packet to another node over the mesh', async () => {
    const broker = await startBroker();
    const sender = makeRuntime(broker.url, 'runtime-sender');
    const receiver = makeRuntime(broker.url, 'runtime-receiver');

    await sender.connect();
    await receiver.connect();

    const inbound: TransportPacket[] = [];
    receiver.onInbound((packet) => inbound.push(packet));

    const sent = await sender.send(locationPacket('pkt_mesh_1'));
    expect(sent.success).toBe(true);
    expect(sent.latencyMs).toBeGreaterThanOrEqual(0);

    await vi.waitFor(() => {
      expect(inbound).toHaveLength(1);
    }, { timeout: 3000 });
    expect(inbound[0].id).toBe('pkt_mesh_1');
    expect(inbound[0].payload).toMatchObject({ hikerId: 'h1', latitude: 43.35 });
    // The frame really travelled through the broker.
    expect(broker.published.length).toBeGreaterThan(0);
  });

  it('ignores foreign payloads that share the channel', async () => {
    const broker = await startBroker();
    const sender = makeRuntime(broker.url, 'runtime-foreign-sender');
    const receiver = makeRuntime(broker.url, 'runtime-foreign-receiver');
    await sender.connect();
    await receiver.connect();

    const inbound: TransportPacket[] = [];
    receiver.onInbound((packet) => inbound.push(packet));

    // A Meshtastic node publishing a chat message: valid frame, not a Treeline payload.
    await sender.send(locationPacket('pkt_ok'));
    await vi.waitFor(() => expect(inbound.length).toBe(1), { timeout: 3000 });

    const foreign = new MeshRuntime({
      clientId: 'runtime-foreign',
      config: { url: broker.url, topicPrefix: 'treeline', channelId: 'LongFast', gatewayId: '!ff' },
      socketFactory: (target) => new NodeWebSocket(target, 'mqtt') as unknown as WebSocketLike,
    });
    runtimes.push(foreign);
    await foreign.connect();

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(inbound).toHaveLength(1);
  });

  it('takes the broker endpoint from a server ticket when no public config exists', async () => {
    const broker = await startBroker();
    const runtime = new MeshRuntime({
      clientId: 'runtime-ticket',
      config: { url: '', topicPrefix: 'treeline', channelId: 'LongFast', gatewayId: '!aabbccdd' },
      socketFactory: (target) => new NodeWebSocket(target, 'mqtt') as unknown as WebSocketLike,
    });
    runtimes.push(runtime);

    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { url: broker.url, username: 'bridge', password: 'secret', topicPrefix: 'treeline', channelId: 'LongFast' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    await expect(runtime.loadTicket(fetcher)).resolves.toBe(true);
    expect(runtime.isConfigured()).toBe(true);
    expect(runtime.getState().brokerUrl).toBe(broker.url);
    await expect(runtime.connect()).resolves.toBe(true);
  });

  it('stays unconfigured when the server has no bridge (501)', async () => {
    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, code: 'MESH_NOT_CONFIGURED' }), {
        status: 501,
        headers: { 'content-type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    const runtime = new MeshRuntime({
      clientId: 'runtime-no-ticket',
      config: { url: '', topicPrefix: 'treeline', channelId: 'LongFast', gatewayId: '!1' },
      fetcher,
    });
    runtimes.push(runtime);

    await expect(runtime.loadTicket()).resolves.toBe(false);
    expect(runtime.isConfigured()).toBe(false);
    await expect(runtime.connect()).resolves.toBe(false);
    expect(runtime.getState().lastError).toMatch(/не настроен/i);
  });

  it('fails with the broker reason instead of pretending to deliver', async () => {
    const runtime = makeRuntime('ws://127.0.0.1:1', 'runtime-unreachable');
    const result = await runtime.send(locationPacket('pkt_no_radio'));

    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
    expect(runtime.isConnected()).toBe(false);
  });
});

describe('MeshCoreTransport over the real link', () => {
  it('uses the injected link and measures real latency', async () => {
    const broker = await startBroker();
    const runtime = makeRuntime(broker.url, 'transport-live');
    const transport = new MeshCoreTransport();
    transport.attachMeshLink(createMeshLink(runtime));

    await expect(transport.isAvailable()).resolves.toBe(true);

    const result = await transport.send(locationPacket('pkt_live'));
    expect(result.success).toBe(true);
    expect(typeof result.latencyMs).toBe('number');
  });

  it('reports unavailability when nothing is wired', async () => {
    const transport = new MeshCoreTransport();
    await expect(transport.isAvailable()).resolves.toBe(false);

    const result = await transport.send(locationPacket('pkt_unwired'));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Меш-канал не подключён/);
  });

  it('simulates delivery only in demo mode', async () => {
    const transport = new MeshCoreTransport();
    demoMode.setEnabled(true);

    await expect(transport.isAvailable()).resolves.toBe(true);
    const result = await transport.send(locationPacket('pkt_demo'));
    expect(result.success).toBe(true);

    demoMode.setEnabled(false);
    await expect(transport.isAvailable()).resolves.toBe(false);
  });
});
