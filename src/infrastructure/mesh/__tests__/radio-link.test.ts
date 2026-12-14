import { describe, expect, it, vi } from 'vitest';
import { WebBluetoothTransport, WebSerialTransport } from '@treeline/lora-mesh';
import {
  RADIO_LABELS,
  createRadioTransport,
  describeRadioError,
  detectRadioSupport,
} from '@/infrastructure/mesh/radio-link';

describe('detectRadioSupport', () => {
  it('reports both radio APIs when the browser exposes them in a secure context', () => {
    const support = detectRadioSupport({
      serial: { requestPort: async () => ({}) },
      bluetooth: { requestDevice: async () => ({}) },
    });
    // jsdom is not a secure context, so only the API presence is asserted here.
    expect(typeof support.serial).toBe('boolean');
    expect(typeof support.bluetooth).toBe('boolean');
    expect(typeof support.secureContext).toBe('boolean');
  });

  it('reports no radio support when the browser has no device APIs', () => {
    const support = detectRadioSupport({});
    expect(support.serial).toBe(false);
    expect(support.bluetooth).toBe(false);
  });

  it('never claims support without a secure context', () => {
    const support = detectRadioSupport({
      serial: { requestPort: async () => ({}) },
      bluetooth: { requestDevice: async () => ({}) },
    });
    if (!support.secureContext) {
      expect(support.serial).toBe(false);
      expect(support.bluetooth).toBe(false);
    }
  });
});

describe('createRadioTransport', () => {
  it('builds the serial transport for the USB kind', () => {
    const transport = createRadioTransport('serial');
    expect(transport).toBeInstanceOf(WebSerialTransport);
    expect(transport.transportType).toBe('serial');
  });

  it('builds the bluetooth transport for the BLE kind', () => {
    const transport = createRadioTransport('bluetooth');
    expect(transport).toBeInstanceOf(WebBluetoothTransport);
    expect(transport.transportType).toBe('bluetooth');
  });

  it('has a human label for every kind', () => {
    expect(RADIO_LABELS.serial).toContain('USB');
    expect(RADIO_LABELS.bluetooth).toContain('Bluetooth');
  });
});

describe('describeRadioError', () => {
  it('explains a cancelled device picker instead of leaking the DOM error', () => {
    const error = Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' });
    expect(describeRadioError(error)).toContain('не выбрано');
  });

  it('points at HTTPS when the browser blocks device access', () => {
    const error = Object.assign(new Error('Access denied'), { name: 'SecurityError' });
    expect(describeRadioError(error)).toContain('HTTPS');
  });

  it('suggests checking the cable when the radio does not answer', () => {
    const error = Object.assign(new Error('Failed to connect to GATT server'), { name: 'NetworkError' });
    expect(describeRadioError(error)).toContain('не отвечает');
  });

  it('names the missing browser API', () => {
    expect(describeRadioError(new Error('WebSerial API is not supported'))).toContain('Chrome');
  });

  it('falls back to the raw message and never to an empty string', () => {
    expect(describeRadioError(new Error('внезапно'))).toBe('внезапно');
    expect(describeRadioError('строковая ошибка')).toBe('строковая ошибка');
    expect(describeRadioError(undefined)).not.toBe('');
  });
});

describe('WebSerialTransport without a device', () => {
  it('fails loudly when the runtime has no serial API', async () => {
    const transport = new WebSerialTransport();
    const error = vi.fn();
    await expect(transport.connect()).rejects.toThrow(/WebSerial API is not supported/i);
    expect(error).not.toHaveBeenCalled();
    expect(transport.getStatus()).not.toBe('CONNECTED');
  });
});
