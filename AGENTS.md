# Treeline-Tracker Engineering & Architecture Guide (AGENTS.md)

This repository follows the design principles of *A Philosophy of Software Design* (deep modules, narrow interfaces, clear information hiding, and strict unidirectional layering) enforced by the official [`deslop-please`](https://github.com/deterministic-machines/deslop-please) linter.

## Mandatory Quality Gates

Before completing any change, run and verify all checks pass with **zero errors**:

```bash
npm run deslop      # Official deslop-please (both workspace packages AND isolated root src/)
npm run typecheck   # tsc --noEmit
npm run test        # Vitest unit, integration & architecture suite
npm run lint        # ESLint
npm run build       # Production Next.js build
```

If `deslop-please` is not installed in the current environment, install the official binary from GitHub Releases:

```bash
curl -fsSL https://raw.githubusercontent.com/deterministic-machines/deslop-please/main/install.sh | sh
```

## Layering & Module Design Rules

1. **Strict unidirectional layering in `src/`**:
   - `src/shared/` is the bottom foundation layer. **Never** import from `@/core`, `@/entities`, `@/features`, `@/infrastructure`, `@/views`, or `@/app` inside `src/shared/`.
   - `src/shared/ui/` is organized into semantic subdirectories (`primitives/`, `forms/`, `overlays/`, `layout/`, `feedback/`) with one-way dependencies toward `primitives/` and `src/shared/hooks/`.
   - `src/views/` groups top-level screens cleanly with navigation (`src/views/navigation/`) and info (`src/views/info/`) subdirectories to keep directory fan-out `<= 15`.
2. **Deep modules & narrow interfaces**:
   - Prefer cohesive facades (e.g., `resilientStorage`, `mapLeafletKit`, `offlineMapCache`, `mountApiRoutes`) over exporting dozens of micro-helpers.
   - Keep internal helper functions, validation schemas, and low-level cache/DOM/radio details non-exported inside their owning module.
   - Do not add redundant barrel files (`index.ts`) or legacy compatibility shims (`src/components/`, `src/hooks/`, `src/lib/` duplicates) in `src/`.
3. **Preserve workspace public contracts**:
   - Maintain the external public API of `@treeline/lora-mesh` (`packages/lora-mesh/src/index.ts`).
   - Keep backend route registration behind the single narrow `mountApiRoutes` facade in `backend/src/api/routes/index.ts` sharing `RouteContext`, `asyncHandler`, and `sendOk`.

## Handling `deslop-please` Diagnostics

When `npm run deslop` reports an issue, **fix the underlying design** — never mechanically shuffle code or weaken checks:

- `module-cycle` / `tangle`: Invert dependencies (inject callbacks/interfaces) or move domain-specific helpers up to the owning layer.
- `shallow-module`: Consolidate related exports behind a single deep facade and hide internal implementation helpers.
- `field-leak`: Encapsulate internal state behind methods rather than exposing mutable internal fields.
- `wide-directory`: Group related files into cohesive domain subdirectories (max 15 entries per directory).
- `long-file`: Decompose monolithic files along natural domain boundaries (state, pure helpers, subcomponents).

### Allowlist Policy

- The target baseline is **0 diagnostics** across both workspace packages and `src/`.
- Do **not** hide new architectural debt in `.deslop-please.allow`. Only use `deslop-please --update-allow .deslop-please.allow` when an explicit, reviewed architectural exception is approved.
