/**
 * @fileoverview Core repository contracts (deep facade).
 *
 * `core` describes *what* a repository must do; it never decides *which* implementation runs.
 * Wiring lives in `src/infrastructure/repositories` and is imported from the composition edges
 * (views, providers, app hooks) — not from here, so the layer direction stays `app → infrastructure
 * → core` (audit item P1-3).
 */

export * from './interfaces';
