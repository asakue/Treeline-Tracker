/**
 * @fileoverview Direct LoRa radio links: USB serial (WebSerial) and Bluetooth (Web Bluetooth).
 *
 * Two ways to reach a real radio exist and both are supported here:
 *
 * 1. **Direct radio** — the browser talks to a Meshtastic device plugged into this machine over
 *    USB serial, or over Bluetooth LE. No server, no gateway: the tab opens the device picker and
 *    the radio itself transmits.
 * 2. **Broker gateway** (`mesh-runtime.ts`) — a gateway radio publishes to MQTT, so several clients
 *    share one transmission.
 *
 * The browser APIs are only available in a secure context (HTTPS or localhost) and only in
 * Chromium-based browsers; `detectRadioSupport()` reports that honestly instead of letting the user
 * press a button that cannot work.
 */

import { WebSerialTransport, WebBluetoothTransport, type ILoRaMeshTransport } from '@treeline/lora-mesh';

export type RadioKind = 'serial' | 'bluetooth';

export interface RadioSupport {
  serial: boolean;
  bluetooth: boolean;
  /** Secure context is required by both APIs; LAN `http://` addresses make them disappear. */
  secureContext: boolean;
}

interface NavigatorWithDevices {
  serial?: { requestPort(): Promise<unknown> };
  bluetooth?: { requestDevice(options: unknown): Promise<unknown> };
}

export function detectRadioSupport(
  nav: NavigatorWithDevices | undefined = typeof navigator === 'undefined'
    ? undefined
    : (navigator as unknown as NavigatorWithDevices)
): RadioSupport {
  const secureContext = typeof window === 'undefined' ? false : window.isSecureContext !== false;
  return {
    serial: Boolean(nav?.serial) && secureContext,
    bluetooth: Boolean(nav?.bluetooth) && secureContext,
    secureContext,
  };
}

/** Human label used in the UI and in status messages. */
export const RADIO_LABELS: Record<RadioKind, string> = {
  serial: 'USB-рация (WebSerial)',
  bluetooth: 'Bluetooth-рация (BLE)',
};

export function createRadioTransport(kind: RadioKind): ILoRaMeshTransport {
  return kind === 'serial' ? new WebSerialTransport() : new WebBluetoothTransport();
}

/** Turns a browser exception into a sentence a hiker can act on. */
export function describeRadioError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);

  if (name === 'NotFoundError' || /No port selected|User cancelled|no device/i.test(message)) {
    return 'Устройство не выбрано — подключите рацию и повторите попытку';
  }
  if (name === 'SecurityError') {
    return 'Браузер запретил доступ к устройству: откройте страницу по HTTPS или через localhost';
  }
  if (name === 'NetworkError' || /failed to connect|gatt/i.test(message)) {
    return 'Рация не отвечает: проверьте кабель, питание и что устройство не занято другим приложением';
  }
  if (/not supported/i.test(message)) {
    return 'Этот браузер не поддерживает подключение раций напрямую (нужен Chrome или Edge)';
  }
  return message || 'Не удалось подключить рацию';
}
