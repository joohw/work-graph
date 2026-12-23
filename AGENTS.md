# AGENTS.md - Project Conventions for work-graph

## Overview

work-graph is an open-source, minimalist web app for visualizing and editing data flow graphs. It is built on React Flow (`@xyflow/react`) and Vite.

## Repository Layout

| Path | Role |
| --- | --- |
| `src/` | Application source (React + TypeScript) |
| `index.html` | Vite entry HTML |
| `docs/` | Design notes and decisions |
| `server/` | HTTP adapter over the engine (`POST /api/run`, `POST /api/test`, project routes); reads the project folder |
| `engine/` | Graph model and run engine: ports, blocks, runs, exec child process. No HTTP, no React. Tests in `engine/test/` |
| `protocol/` | Contract between the engine and its clients (behaviour, no code). Conformance cases in `protocol/conformance/` |

## Tech Stack

- UI: React 19, TypeScript (strict)
- Graph canvas: `@xyflow/react` (React Flow v12)
- Build/dev: Vite 6

## Rules

### Commands

- Install: `npm install`
- Dev server: `npm run dev`
- Calculation backend: `npm run server` (port 55554). Run it alongside the dev server (port 55555); Vite proxies `/api` to it.
- Type check: `npm run check`
- Build: `npm run build`

Run `npm test`, `npm run check` and `npm run build` before committing.

### Code

- Keep the core dependency set small. Add a dependency only when it removes real complexity.
- Build interactive UI controls (menus, submenus, dropdowns, selects, popovers) on a mature primitive library: Radix UI (`@radix-ui/*`). Do not hand-write their positioning, focus, keyboard or submenu behaviour.
- Keep graph data (nodes and edges) as plain serializable JSON so it can be saved and loaded without transformation.
- Prefer controlled components: state lives in React and changes flow through `applyNodeChanges` / `applyEdgeChanges`.
- The `version` field of a document identifies its format; documents with an unknown version are refused.
- Each node kind carries a `version` in its registry entry. Changing a kind's data shape bumps that version. A migration is written only for a version that has been shipped to users, as a named function with a test. Data with a version that has no migration is refused with a message; it is never silently reinterpreted.
- Changes that are not yet shipped change the format directly, without a migration.

### Branches

Long-lived branches are only `dev` and `main`.

- `dev` integrates features. Commit and merge feature work here.
- `main` publishes versions. Bring `dev` into `main` when cutting a release, and put release-only commits here (version bump, release notes, release fixes). Do not land feature work directly on `main`.
- Do not create extra long-lived branches. Do not force-push `main`.
- Cut version tags (`v*`) from `main`.

### Versioning

- The version in `package.json` changes only when cutting a release, not on routine feature commits.
- Release tags use the form `v<semver>` and are cut from `main`.

### Commits

- Use short imperative commit messages, for example `Add edge label editing`.
- Keep one logical change per commit.

### UI verification

- UI checks (layout, styling, interaction, browser rendering) are done by the user. Do not claim a visual result as verified; say only what was checked by code, type check, or build.

### Cluster presentation

- A cluster is shown as a single compact node. Do not show internal complexity on the canvas: no member counts, badges, or previews.
- Internal structure is visible only when the user opens the cluster.
