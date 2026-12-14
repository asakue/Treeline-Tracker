/**
 * @fileoverview File-Backed Driver for Server Data
 *
 * Binds the pure `ServerDataDriver` port to the atomic JSON persistence primitive, so the
 * server state (profiles, groups, routes, live positions, SOS events) survives process
 * restarts instead of living in `globalThis`.
 */

import {
  SERVER_DATA_DOCUMENT_VERSION,
  createEmptyServerDataDocument,
  isServerDataDocument,
  type ServerDataDocument,
  type ServerDataDriver,
} from '@/core/data/server-data-document';
import { JsonDocumentStore } from './json-document-store';

export class FileServerDataDriver implements ServerDataDriver {
  private readonly store: JsonDocumentStore<ServerDataDocument>;

  constructor(dataDirectory: string, fileName = 'server-data.json') {
    this.store = new JsonDocumentStore<ServerDataDocument>({
      dataDirectory,
      fileName,
      version: SERVER_DATA_DOCUMENT_VERSION,
      createEmpty: createEmptyServerDataDocument,
      isDocument: isServerDataDocument,
      onRecovery: (message) => console.error(message),
    });
  }

  /** Path of the persisted document (diagnostics, backups, tests). */
  get path(): string {
    return this.store.path;
  }

  read(): Promise<ServerDataDocument> {
    return this.store.read();
  }

  mutate<R>(mutator: (document: ServerDataDocument) => R | Promise<R>): Promise<R> {
    return this.store.mutate(mutator);
  }
}
