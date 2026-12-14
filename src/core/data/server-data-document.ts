/**
 * @fileoverview Server Data Document & Driver Port
 *
 * The persisted server state (profiles, groups, routes, live positions, SOS events) is one
 * versioned document. A `ServerDataDriver` only knows how to read and mutate that document;
 * all business rules (defaults, optimistic concurrency, pagination, ordering) live in
 * `server-data-store.ts`, so they cannot diverge between storage backends.
 *
 * Adapters:
 * - `InMemoryServerDataDriver` (below) — deterministic tests, no I/O
 * - `JsonDocumentStore`-backed file driver — `src/infrastructure/persistence/`
 */

import type { EmergencyEvent, Group, LocationUpdate, PrivacyMode, Route } from '@/core/domain/types';

export const SERVER_DATA_DOCUMENT_VERSION = 1;

export interface UserProfileRecord {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  avatarUrl?: string;
  bio?: string;
  phone?: string;
  emergencyContact?: string;
  experienceLevel?: 'Beginner' | 'Intermediate' | 'Advanced' | 'Expert';
  privacyMode: PrivacyMode;
  publicKey?: string;
  updatedAt: number;
}

export interface ServerDataDocument {
  version: number;
  profiles: Record<string, UserProfileRecord>;
  groups: Group[];
  routes: Route[];
  locations: Record<string, LocationUpdate>;
  emergencies: EmergencyEvent[];
}

export interface ServerDataDriver {
  read(): Promise<ServerDataDocument>;
  mutate<R>(mutator: (document: ServerDataDocument) => R | Promise<R>): Promise<R>;
}

export function createEmptyServerDataDocument(): ServerDataDocument {
  return {
    version: SERVER_DATA_DOCUMENT_VERSION,
    profiles: {},
    groups: [],
    routes: [],
    locations: {},
    emergencies: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Structural guard used by the persistence layer to reject foreign/corrupt documents. */
export function isServerDataDocument(value: unknown): value is ServerDataDocument {
  if (!isRecord(value)) return false;
  return (
    typeof value.version === 'number' &&
    isRecord(value.profiles) &&
    Array.isArray(value.groups) &&
    Array.isArray(value.routes) &&
    isRecord(value.locations) &&
    Array.isArray(value.emergencies)
  );
}

/** In-memory driver: same contract as the file driver, no I/O. */
export class InMemoryServerDataDriver implements ServerDataDriver {
  private document: ServerDataDocument;

  constructor(initial?: ServerDataDocument) {
    this.document = initial ? structuredClone(initial) : createEmptyServerDataDocument();
  }

  async read(): Promise<ServerDataDocument> {
    return structuredClone(this.document);
  }

  async mutate<R>(mutator: (document: ServerDataDocument) => R | Promise<R>): Promise<R> {
    const draft = structuredClone(this.document);
    const result = await mutator(draft);
    this.document = draft;
    return result;
  }

  /** Test helper: inspect the persisted state without cloning semantics. */
  snapshot(): ServerDataDocument {
    return structuredClone(this.document);
  }
}
