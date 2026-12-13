# Nebula Craft — Architecture & Security Reference

Nebula Craft (`n-craft`) is a single-instance control panel for **Minecraft Bedrock Dedicated Server (BDS)** designed for an existing Debian/Ubuntu `x86_64` environment without Docker-in-Docker or an external database. The intended VPS deployment is manual and was not tested in Phase 3D.

---

## 1. System Topology

```text
Browser (React 19 SPA, self-hosted Space Grotesk & JetBrains Mono)
  │  Same-origin HTTPS + HttpOnly/SameSite=Strict session cookie
  ▼
server.ts (Express 4 + ws WebSocket server on /api/server/console)
  ├── Auth & Security     src/auth.ts, src/security.ts, src/audit.ts
  ├── REST Routers        src/routes/{auth,server,pixelStudio}.routes.ts
  ├── Persistent State    src/state.ts (atomic JSON; 5s CPU/RAM kept in memory)
  ├── BDS Core            src/bedrock/
  │   ├── deployPipeline.ts, installRelease.ts, configWriter.ts
  │   ├── console.ts (child_process stdin/stdout + BoundedLogFile + WS gateway)
  │   ├── worldManager.ts, packManager.ts, snapshots.ts, recovery.ts
  │   └── runtimeDependencies.ts, scheduler.ts, processMetrics.ts, playerRoster.ts
  ├── Tunnels             src/portwarp/, src/playit/, src/localtonet/
  ├── Monitoring & Probe  src/preflight.ts, src/monitoring.ts, src/networkProbe.ts, src/diagnostics.ts
  ├── In-Game Chatbot     src/bedrock/chatbot/ (protocol 898 / 1.21.130 only)
  └── Pixel Studio AI     src/pixelStudio/aiService.ts
```

### Dashboard port resolution and recovery

`src/panelPort.mjs` is the shared resolver, re-exported by `src/panelPort.ts` for `server.ts` and used by `scripts/panel-port.mjs` for `manage.sh`. Process `NCRAFT_PORT` wins over `.env` `NCRAFT_PORT`, otherwise the default is `3000`; explicit empty or invalid values fail. Generic system/file `PORT` is ignored by the panel and is never overwritten or exported with a replacement value. The manager passes only `NCRAFT_PORT` to its server child. A deployment that formerly relied on a custom `PORT` must explicitly set `NCRAFT_PORT`.

The narrow recovery path recognizes a would-be legacy startup conflict only when the dedicated setting is absent, a valid generic port differs from 3000, and a loopback TCP connection confirms an existing listener. Occupancy alone does not prove a previous startup failed; the manager starts the corrected default directly rather than reproducing a failing legacy start. It never binds the generic port or signals its occupant. It checks 3000 with a temporary IPv4 bind, validates configuration and local dependencies, then makes one managed start attempt. A successful `/api/health` requires HTTP 200, JSON `ok === true` and `panelTokenConfigured === true`, and `/proc` evidence that the expected Node entry point owns the socket before and after the request. Status and repeated starts use the same identity-aware health check; unverified PID files and unrelated listeners are not signalled. A lifecycle lock serializes managed starts/stops.

Only after successful health does the helper recheck the original configuration fingerprint and legacy conflict, create and sync a unique mode-0600 backup, then append `NCRAFT_PORT=3000` to the original inode. `src/envFile.mjs` mirrors the locked dotenv parser so multiline strings and colon/export syntax are not confused with standalone assignments; it verifies that all existing parsed values remain unchanged. The append retains existing bytes, owner, group, mode and inode rather than replacing `.env` and losing its ACL; symlinks, hardlinks, non-UTF-8, set-ID bits, unsafe/ambiguous syntax and concurrent edits are refused. A partial write is rolled back only when a stable snapshot exactly matches the old bytes plus a prefix of the append; otherwise the private backup may need to be restored. Fingerprint checks detect intervening edits but cannot make an in-place append atomic against non-cooperating writers. Like any pre-bind check, availability is subject to a race; an `EADDRINUSE` startup failure never takes over the new listener or writes a repair.

Missing builds/dependencies/tokens, unrelated invalid configuration, or application/network/tunnel failures do not by themselves trigger port recovery. If a confirmed conflict and a subsequent failure coexist, both are reported and no secret is printed. A healthy panel is left running if persistence fails. To avoid the existing Localtonet-default migration rewriting unrelated `.env` content during recovery or a later managed restart, managed starts defer that migration while passing the provider it would have selected. Explicit setup/update and direct server starts retain the existing migration behavior. A nonempty `DOTENV_KEY` disables automatic edits; when a vault exists, its effective configuration and inaccessible `/proc` state cannot be managed safely by this helper and require manual intervention. When no vault exists, normal managed starts follow dotenv's plaintext fallback without editing it.

---

## 2. Frontend Module Structure

The [frontend integration foundation](FRONTEND_INTEGRATION.md) records the pinned reference, staged integration boundaries, local security work, and remaining release gates.

- `src/App.tsx` — Mounts `DialogProvider` (`NebulaModal`) and `LivePanelView`.
- `src/views/LivePanelView.tsx` — Session lifecycle, status/world polling, `/api/server/console` WebSocket client, hash-synced navigation, and lazy tab orchestration. A `4401` socket close expires the session; `4403` reloads its role. Principal changes cancel dialogs and discard stale API results. Failed status reads clear live state instead of inventing values.
- `src/api/` — Same-origin bounded JSON client, authentication and account wrappers, presentation-only permissions, WebSocket parsing, and runtime contracts for key live data. Server checks remain authoritative.
- `src/components/LiveDashboardShell.tsx` — Responsive authenticated navigation, real role/account, real alerts, search, and local display preferences; no prototype role switching.
- `demo.html` / `src/demo/` — Separate, initially locked prototype copied from `JCVERSA/ncrafto` commit `43ab94e7663f4047a2493779cb128c0f86a205c9`. Its data/actions stay simulated, the banner persists, storage keys are separated, and a `connect-src 'none'; form-action 'none'` CSP blocks requests/submissions. It is same-origin, not a sandbox against malicious scripts; static assets and user-clicked external links still use normal browser navigation. The source repository exposed no root license file at that commit; review redistribution rights and preserved component/asset notices.
- `src/views/panel/`
  - `panelHelpers.ts` — Shared types, tab metadata, API-client re-export, byte/duration formatters, and configuration validators.
  - `PanelPrimitives.tsx` — `PanelHeading`, `StatusPill`, `LiveUptime`, `MetricTile`, `WorldDetail`, `CheckRow`, and `PanelLoadingFallback`.
  - `PanelLoginView.tsx` — Unauthenticated `PANEL_TOKEN` / named-account sign-in view.
  - `OverviewPanel.tsx` — Eagerly loaded landing tab (server lifecycle hero, tunnel relay status, live CPU/RAM chart, active world summary).
  - `DeployPanel.tsx` *(lazy)* — BDS version cartridge picker, world radio selector, gameplay properties, and `admin`+-gated `adminXuids` editor.
  - `WorldsPanel.tsx` *(lazy)* — Isolated per-version world manager (recursive `sizeBytes` display, import/export/rename/delete) and per-world Bedrock pack manager.
  - `DiagnosticsPanel.tsx` *(lazy)* — In-game chatbot status/device-flow controls, real-time deploy pipeline stepper, and container preflight checks.
  - `ServerSettingsControls.tsx` — API-backed instance-wide advanced properties and admin-only staged tunnel/restart settings; no fake values.
  - `ConsolePanel.tsx` *(lazy)* — Role-limited Bedrock commands and administrator-only raw console lines over WebSocket.
- `src/views/OperationsView.tsx` *(lazy)* — Online/offline snapshots, RakNet UDP ping probes, crash recovery, resource alerts, player/XUID roster, `owner` account management, redacted diagnostics export, and audit log.
- `src/views/PixelStudioView.tsx` *(lazy)* — Browser-local sprite & animation editor with optional `operator`+ AI generation.

---

## 3. Security & RBAC Model

> **Scope and release status:** the controls below describe the local Step 3B changes, not a verified remote deployment. They protect the identified API fields and normal roster identities; they do not prove arbitrary user-supplied world names or other free-form content are anonymous. The demo remains separate and simulated. See [the integration foundation](FRONTEND_INTEGRATION.md) for limitations and release gates.

### Settings persistence and safety

- `src/runtimeSettings.ts` keeps only the five non-secret provider/restart overrides and per-key `.env` fingerprints in a mode-0600 `DATA_DIR/.ncraft-runtime-settings.json` sidecar. Host-supplied variables win; changed `.env` keys suspend only their corresponding overrides. Null resets the override. Ambiguous dotenv syntax, vaults, shared/symlinked files, and manager/uninstall lock conflicts fail closed. Settings are staged until startup; provider selection does not install or authenticate a tunnel. Managed Localtonet migration provenance is passed over an inherited FIFO, not trusted from an environment marker alone; on unavailable `/proc` it fails closed as an external override. Existing direct-start legacy migration still applies when no dashboard override is active.
- `src/bedrock/advancedSettings.ts` validates explicitly submitted properties, refuses duplicates/ambiguous syntax and does not invent absent properties outside a small per-version evidence list. `DeployPipeline.saveAdvancedSettings` serializes the write with other in-process operations and requires Bedrock stopped. Settings are instance-wide, not per-world. The editor does not touch world data or unsubmitted keys.
- `src/safeTextFile.ts` stages a replacement, uses GNU `cp` to retain metadata/ACLs/xattrs, checks identities/content, hard-links the original to a unique same-directory backup, syncs that directory entry, then renames the staged file. Failures before rename preserve the original; backups are retained and no-op writes create none. An external writer can still race the final check/rename or modify an open original inode after it becomes the backup; stop independent writers and maintain separate backups. The runtime sidecar uses a unique temporary file plus exclusive link for first creation and guarded replacement thereafter. A failure to remove the temporary link after publication is reported as a completed write requiring inspection, not as an unsaved change.
- Both settings routes require a session, role authorization, and same-origin mutations. Audit and readback failures are reported separately from a completed change; no-op writes do not claim an audit event. These checks are not cross-process mandatory file locks against arbitrary external editors.

### Authentication & Transport
- **Owner credential**: `PANEL_TOKEN` in `.env` (`0600`), verified with constant-time comparison and rejected if left at the example placeholder.
- **Named accounts**: `admin`, `operator`, and `viewer` stored in `DATA_DIR/panel-users.json` (`0600`) using random salts and `crypto.scrypt`. Passwords are 12–128 characters. Unknown valid-length usernames also perform a dummy scrypt; unexpected account-store errors are not returned to clients.
- **Sessions**: In-memory session map (`nebula_panel_session` cookie: `HttpOnly`, `SameSite=Strict`, `Path=/`, 12-hour expiry, `Secure` when `NODE_ENV=production`), capped with oldest-session eviction.
- **Transport & CSRF**: In production, plain HTTP is rejected for interactive routes and the WebSocket (the non-sensitive `/api/health` is exempt). Mutations and WebSocket upgrades require a matching `Origin` or `Referer`. Forwarded host/protocol are honored only for an explicitly trusted socket peer. Configure narrow `PANEL_TRUST_PROXY` IP/CIDRs and preferably the exact `PANEL_ORIGIN`; the edge must replace incoming forwarded headers and the panel must not be reachable around it. Wildcards, universal ranges and unsafe aliases are rejected. Positive numeric hop counts are **ignored**: migrate them to explicit proxy IP/CIDRs before restart or proxied HTTPS access will fail closed.
- **Live revocation**: Server-side authorization uses the current session and role on each request. Active console sockets close with `4401` on revocation/expiry and `4403` on a role change. Without an open console socket, the visible UI rechecks a session every 30 seconds and when the page becomes visible; this is not instantaneous UI notification. Sensitive delayed responses recheck roles and active archive streams are interrupted on demotion. A mutation already admitted may still finish after a role changes; do not assume revocation rolls it back.

### Role Enforcement & Redaction
- **`viewer`**: Read-only access. World seeds, administrator XUIDs, player XUIDs, raw logs, server-directory paths and setup/claim codes are withheld by the relevant APIs. Roster IDs are pseudonymized within the process, while player names may still be visible. No console commands, archive downloads or Pixel Studio AI.
- **`operator`**: Operational control includes start/stop, deploy, gameplay settings, world import/rename, manual snapshots, tunnel/chatbot linking and Pixel Studio AI. Operators can see seeds and use setup codes, but not administrator or player XUIDs or raw logs. Console input is limited to `say`, `tell`, `msg`, `w`, `me` and `list`; all other commands, including `reload`, require an admin. An accepted stdin write does not prove execution. Operators cannot download archives/diagnostics, delete worlds, modify admin XUIDs, restore/delete/schedule snapshots, manage packs or edit recovery/monitoring thresholds.
- **`admin`**: Full server, world, pack, snapshot, recovery, monitoring, XUID, raw console, archive/diagnostic export, and audit-log access.
- **`owner`**: All `admin` privileges plus creating, re-roling, and deleting panel user accounts.

Operator configuration writes merge administrator XUIDs from a trusted stored baseline; a missing baseline fails closed. Conflicting in-process configuration/world writes are serialized or refused, including while the deployment pipeline is active. This is not a cross-process lock against arbitrary external editors. Diagnostic schema 2 uses selected fields and omits free-form logs, but metrics and timestamps remain sensitive and must be reviewed before sharing. World and snapshot archives can contain player identities, so their downloads are administrator-only.

---

## 4. Environment Manager

`ncraft env` is a dependency-free manager shipped as plain ES modules in `scripts/`; it runs directly under Node with no build step.

| Module | Responsibility |
| --- | --- |
| `env-schema.mjs` | Single metadata table: category, label, description, documented default, secret flag, required flag, restart requirement, and validation rule per variable. Exports `isSecretKey` (built-ins, plus a heuristic for custom keys), `validateValue`, and the category list. |
| `env-doc.mjs` | Lossless `.env` document model. `parseQuote`/`encodeValue` handle quotes, escapes, inline comments, and `export` prefixes; writes collapse duplicate keys and preserve every untouched line. `backupEnv` + `atomicWriteEnv` implement backup-then-rename. |
| `env-service.mjs` | Programmatic API (`inspect`, `setVariable`, `unsetVariable`, `importMissingDefaults`, `validateConfiguration`, `initEnvironment`). Both the CLI and the wizard use it, so tests exercise the same path users do. |
| `env-format.mjs` | Pure renderers (main menu, category table, variable card, validation report), status classification, and masking. Colors are opt-in via `colorEnabled`, which requires a TTY without `NO_COLOR`/`TERM=dumb`. |
| `env-wizard.mjs` | The interactive interface plus `readHiddenLine`, the raw-mode reader used for every masked prompt. |
| `env-manager.mjs` | CLI dispatcher: `init`, `list`, `status`, `get`, `set`, `set-stdin`, `add`, `reset`, `unset`, `validate`, `import`, `paths`, `edit`, `menu`, `migrate-tunnel-provider-default`. |

`schema → document → service → (CLI | wizard)` removes the parallel-array design that produced `descriptions[$i]: unbound variable`, and guarantees every supported variable has exactly one description and one validation rule.

### Safety invariants

1. **Secrets never render.** Listings and tables show a fixed `(masqué)` placeholder; only `get KEY --reveal` and the confirmed *Reveal* action print a value, and both are explicit. Secret values are refused as `argv` (`SECRET_KEYS` is derived from the schema) and only accepted through a masked prompt or `set-stdin`.
2. **Masked input is raw-mode.** Canonical-mode terminal echo is produced by the TTY driver, not by Node, so masking requires disabling echo: `readHiddenLine` puts the terminal in raw mode, consumes keystrokes without writing them back, and restores the previous mode. This was verified through a real PTY.
3. **Writes are atomic and reversible.** Every mutation copies the prior file to `.env.backup-<UTC>` (mode `0600`, collision-safe) before a temp-file-plus-rename replacement. A symlinked `.env` is refused. Rolling back is `cp .env.backup-<stamp> .env`.
4. **Nothing unrelated is touched.** Comments, blank lines, unknown keys, `export` prefixes, quoting, and inline comments survive; only the targeted key's line is rewritten, and duplicates of that key collapse to one.
5. **Defaults are additive.** `import` adds only missing, non-blank template entries (including keys shipped commented out, such as `# NCRAFT_PORT=3000`) and never overwrites an existing value.
6. **Validation is local and honest.** No network call is made; a present API key is reported *present, not verified with the provider*. Blocking errors are limited to what the server enforces (missing `PANEL_TOKEN`, invalid port/URL/boolean/number, unknown tunnel provider, unsafe `PANEL_TRUST_PROXY`, unknown timezone); provider gaps are warnings.
7. **No automatic restarts.** The wizard records restart-needed keys and offers a confirmed restart; the dedicated dashboard port is `NCRAFT_PORT` or 3000, independently of Railway's `ttyd`/generic `PORT`.

---

## 5. Uninstall Safety

`scripts/install-manifest.mjs` verifies the clone's physical path, owner, package identity and trusted Git origin, and records only installer-published tunnel binaries using inode, ownership, timestamps and SHA-256. Installer publication is no-clobber. `scripts/uninstall.mjs` requires the same clone identity, checks for nested mounts and cooperating lifecycle/manager/installer locks, and inspects Linux `/proc`; an inaccessible process is a blocker, not evidence of absence. The manager and installers use a two-way lock handshake with uninstall. Only a verified panel process is sent graceful termination; surviving children and unknown processes block removal. No port or PID file is sufficient evidence to signal a process.

The default action moves the entire clone to a unique sibling backup and reports its path. Purge is separately confirmed and deletes only that verified clone, without following symlinks or crossing mounts. External data and shared/system dependencies are preserved. Missing, altered, running or unverified binaries are retained. Dry-run performs no writes or signals. The manifest and temporary locks are ignored by Git; stale locks and partial failures require manual inspection. `tests/uninstall.test.ts` exercises isolated copies and a simulated process-visibility boundary, never a live installation.

---

## 6. Storage & Safety Invariants

The [Phase 3D operations note](PHASE_3D_OPERATIONS.md) describes restart semantics and world-resume preflight; [Phase 3E](PHASE_3E_OPERATIONS.md) describes confirmed same-version selection and interrupted-switch recovery. These are in-process protections, not proof of loaded-world identity or guarantees against external writers, orphan processes or host/storage failure.

1. **Non-destructive `BEDROCK_SERVER_DIR`**: `assertSafeServerDirectory` requires `path.basename(BEDROCK_SERVER_DIR) === 'server'`, forbids overlap with `DATA_DIR` or the repository root, and checks every ancestor against symlinks before mutating files.
2. **Version-associated worlds**: New managed worlds receive a server-generated folder (`worlds/ncraft_<hex>`); legacy worlds may have other safe names or an unassigned version. The panel checks recorded version associations, but they do not independently prove which binary or world was loaded or prevent every form of LevelDB corruption.
3. **Online snapshot consistency (`src/bedrock/snapshots.ts`)**:
   - Sends `save hold`, polls `save query`, copies exact byte lengths for `db/*` and root world metadata (`ONLINE_WORLD_ROOT_FILES`), captures existing non-symlink root sidecar files (`world_behavior_packs.json`, `world_resource_packs.json`, pack history, `levelname.txt`, world icon) within strict entry/byte/disk-headroom limits, and attempts `save resume` in `finally` (including graceful `SIGTERM`/`SIGINT` shutdown). Delivery cannot be guaranteed if the child or host has already failed.
4. **Legacy OpenSSL 1.1 isolation (`src/bedrock/runtimeDependencies.ts`)**:
   - Inspects `bedrock_server` ELF `DT_NEEDED` entries via `ldd`. Only when `libssl.so.1.1` / `libcrypto.so.1.1` are missing does it fetch `focal-updates` metadata, verify Canonical's pinned OpenPGP signature (`InRelease` floor `2025-01-01`, max 24h future skew, minimum patch `1.1.1f-1ubuntu2.22`) and SHA-256 package digest, and unpack into `DATA_DIR/runtime/` scoped via `LD_LIBRARY_PATH` to that child process alone.
5. **Child-process secret scrubbing (`src/bedrock/childEnv.ts`)**: Strips `PANEL_TOKEN`, `GEMINI_API_KEY`, `NVIDIA_NIM_API_KEY`, `LOCALTONET_*`, `PLAYIT_SECRET_KEY`, and other panel secrets before spawning `bedrock_server` or tunnel binaries.
