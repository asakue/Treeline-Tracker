/**
 * @fileoverview Server Data Composition Root
 *
 * Wires the pure `ServerDataStore` domain module to durable storage. Route handlers only ever
 * see this narrow facade, so swapping the backend (file → SQLite/Postgres) touches one line.
 */

import { createServerDataStore, type ServerDataStore } from '@/core/data/server-data-store';
import { resolveDataDirectory } from '@/infrastructure/config/paths';
import { FileServerDataDriver } from './file-server-data-driver';

declare global {
  // eslint-disable-next-line no-var
  var __treeline_server_data_store__: ServerDataStore | undefined;
}

/**
 * Process-wide server data store (survives Next.js hot reloads in development).
 * Resolution is deferred so builds never touch the filesystem.
 */
export function getServerDataStore(): ServerDataStore {
  if (!globalThis.__treeline_server_data_store__) {
    globalThis.__treeline_server_data_store__ = createServerDataStore(
      new FileServerDataDriver(resolveDataDirectory())
    );
  }
  return globalThis.__treeline_server_data_store__;
}
