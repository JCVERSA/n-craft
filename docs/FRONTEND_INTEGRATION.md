# Frontend integration foundation

## Source and starting point

- Integration repository: `JCVERSA/n-craft`, existing Arena branch `arena/d39673a7-n-craft`.
- Step 3A starting commit: `8ba189b2054dbf9beb4baa64ca2503dd0f16a29a`.
- At inspection, `n-craft/main` was `85eeef893c23f0278c5ead8d9ecfb2ab5c22004a`; GitHub reported the starting commit as 52 commits ahead and zero behind it. The working tree was clean.
- Original frontend source: [`JCVERSA/ncrafto` at `444e0c63d6da680c2118d3981a0a01fd1b2b4dda`](https://github.com/JCVERSA/ncrafto/tree/444e0c63d6da680c2118d3981a0a01fd1b2b4dda), the tip of its `main` branch at inspection. This is the same pin used in the preceding audit. The original repository was not modified.
- GitHub reported the integration branch as the repository default and unprotected at inspection. The checked-in workflow runs CI, not a deployment; external integrations were not inspected or modified.

The reference is a client-side prototype. Its `src/data/mockPanelData.ts`, `src/state/panelSimulationCore.ts`, `src/state/usePanelSimulation.ts` and `src/views/DemoLoginView.tsx` are **not** real server integration or authentication. The older, separately served demo in this repository was derived from reference commit `43ab94e7663f4047a2493779cb128c0f86a205c9`, not the newer pin above. The reference has no repository-level license file at the pinned commit. The repository owner confirmed authorization to reuse the referenced UI source and assets for this integration; retain the Uiverse notices and other applicable third-party asset credits and terms.

## Existing application boundary

`index.html` loads `src/main.tsx` → `src/App.tsx` → the existing authenticated `LivePanelView`. Its section navigation currently uses URL hashes. Express in `server.ts` remains the application server: it mounts the existing authentication and server API routers, embeds Vite in development, and serves `dist/` with an `index.html` fallback in production. The existing console bridge upgrades `/api/server/console` on the same server. Phase 3F removed the simulated demo entry and its implementation; the retired `/demo.html` path returns 404 before the SPA fallback in both development and production.

Step 3A did not integrate the approved interface; Step 3B hardened the existing API/session boundary. Phase 3C adapted the pinned shell and overview to the same authenticated application without importing the reference simulator. Phase 3D added bounded operational controls and validation-only world preflight; Phase 3E adds confirmed same-version selection and interrupted-switch recovery without claiming loaded-world verification. See [the historical 3C checklist](PHASE_3C_FEATURE_PARITY.md), [3D](PHASE_3D_OPERATIONS.md), and [current 3E limits](PHASE_3E_OPERATIONS.md). Phase 3F also removed Pixel Studio, without automatically changing its browser-local projects or downloaded exports. Old Pixel Studio model entries in an existing `.env` are inert custom values and are not automatically removed. The former `PixelArtSwitch` was used only in the removed demo; the live ambient-backdrop preference remains separate and tested.

## Integration shape

1. Adapt the pinned frontend's visual components and interactions to the existing live entry rather than replacing `server.ts` or copying its simulated `App` and state wholesale. Preserve the reference layout and interaction details while supplying actual backend data and truthful unavailable/error states.
2. Reuse the Step 3B same-origin client and the real `/api/auth` and `/api/server` contracts, inspected in `src/routes/` and `src/types/backend.ts`. The existing session cookie and server-side role checks remain authoritative; the prototype role picker must never grant authority. Named-account passwords remain 12–128 characters. The WebSocket uses the page origin and `/api/server/console`, not browser-facing localhost.
3. Keep hash navigation or deliberately adapt routing without breaking Express's API mounts, production SPA fallback, development middleware, direct navigation or mobile navigation. No independent Vite server or duplicate backend is required.
4. Connect each view to the existing service first: status/monitoring/worlds/players/snapshots for overview; catalog, configuration and deployment for deploy; world/pack/snapshot services for worlds; network checks and diagnostics for diagnostics; settings, recovery, players and audit for operations; the authenticated console bridge for console. Examine the exact response and permission for each action. An accepted request or a write to stdin is not confirmation of completed execution.
5. Implement genuinely missing capabilities only where supported and tested. Phase 3E's same-version switch confirms configuration and a startup signal, but not loaded-world identity; independent restore-tested backups and external-process exclusion remain operational requirements. Individual player ping remains unavailable unless a reliable player-specific source is established; endpoint probes are not player ping.
6. Preserve and test the Step 3B backend restrictions on raw console, XUIDs, diagnostic exports, operator commands and forwarded headers when adding any new view or endpoint. Hidden controls are not authorization, and unreviewed free-form fields or new routes can reintroduce disclosure.
7. Do not clear browser storage or delete existing Pixel Studio projects or downloaded `.ncraft-pixel.json`, PNG or GIF exports. The removed editor is no longer available to open them; preserve copies before clearing browser storage.

The reference and target declare compatible versions of React, Vite, the Vite React/Tailwind plugins, fonts, icon libraries and motion. Both declare `tailwindcss` directly. Reassess dependency needs when porting; the existing lockfile remains authoritative.

## Build-time simulation tripwire

`scripts/liveFrontendBoundary.ts` is registered in `vite.config.ts`. During production builds it walks the resolved static and dynamic module graph starting at the actual live HTML entry. The build fails if that graph reaches `src/demo/` or a source file named `mockPanelData`, `panelSimulationCore`, `usePanelSimulation`, or `DemoLoginView`; it also fails if it cannot find the configured live entry. The production configuration builds only the live entry; artifact checks also reject recognized demo or Pixel Studio markers. Tests use isolated Vite fixtures, including lazy imports, query-suffixed resources, and missing entry points.

This check does **not** scan inline or renamed simulations or runtime imports the bundler cannot resolve. It does not prove that operational values are real, enforce RBAC, or cover Vite's development server. Code review and feature-specific tests remain necessary. It is not a security sandbox; the retired entry is independently removed and explicitly rejected by the application server.

## Step 3B local security boundary

The existing panel now uses `src/api/` for same-origin requests and server-derived session roles. JSON reads are bounded, selected status/world/player/socket payloads are runtime-validated, and stale responses are discarded after a principal change. Reads time out; most mutations deliberately do not, because aborting the browser request cannot roll back an accepted server action. A 401 clears private UI state; role changes clear it and dismiss outstanding confirmations. Client checks are presentation only.

Raw console lines, XUIDs, audit/diagnostic exports, and world/snapshot downloads require admin/owner on the server. Operators may issue only the documented small command allowlist, see world seeds, and use setup/device codes; viewers cannot. Non-admin configuration writes preserve administrator XUIDs from server-side state or fail closed if no baseline exists. In-process HTTP configuration operations are serialized and conflicting background deployment/world operations are refused; this is not protection from arbitrary external writers. A request already accepted can still finish if its role is changed while work is underway. Selected sensitive responses recheck the current role after async work, and active archive streams stop on demotion.

Diagnostic schema 2 omits logs and free-form error strings by selecting fields rather than relying on regex redaction. Metrics and timestamps remain sensitive, and archives may contain player data. Non-admin responses redact selected error details, roster identifiers and server-directory paths; arbitrary user-controlled names or other fields are not guaranteed anonymous. An external HTTPS terminator must preserve the public Host and replace the forwarded protocol; the HTTP listener must not be accessible to untrusted clients. See [architecture](ARCHITECTURE.md#3-security--rbac-model) and README for legacy-setting behavior.

### Verification

`npm run lint`, `npm test` and `npm run build` exercise the standard local checks. After a build, `node tests/productionBuild.smoke.mjs` also starts the compiled panel in a temporary directory, checks HTTPS-proxy login, secure cookies, WebSocket and origin validation without proxy settings, verifies the production bundle and retired routes, and initializes both chatbot providers with inert fixture keys and a zero quota. It does not contact Cloudflare, AI providers or a real Bedrock server.

For optional real-browser regression coverage, install `playwright-core` separately and provide an existing Chromium executable. These tests are not part of default CI. Both use temporary project/data directories, random test credentials and a missing tunnel binary; the session suite uses a non-executable fixture, while the operations suite needs `cc` to compile a small synthetic ELF process. Neither starts real Bedrock or modifies the checkout's `.env`:

```sh
npm install --prefix /tmp/ncraft-browser --no-save --package-lock=false --ignore-scripts playwright-core@1.66.0
NCRAFT_PLAYWRIGHT_MODULE=/tmp/ncraft-browser/node_modules/playwright-core/index.mjs \
NCRAFT_BROWSER_EXECUTABLE=/path/to/chromium node tests/browserSession.smoke.mjs
NCRAFT_PLAYWRIGHT_MODULE=/tmp/ncraft-browser/node_modules/playwright-core/index.mjs \
NCRAFT_BROWSER_EXECUTABLE=/path/to/chromium node tests/browserOperations.smoke.mjs
```

If Chromium needs additional shared libraries, set `NCRAFT_BROWSER_LIB_PATH` for each test. Their temporary HTTP panels listen on random ports; run only in a trusted local/test environment. The session suite covers live overview data and failure recovery, responsive/hash navigation, account creation, operator settings with preserved XUIDs, out-of-order refreshes, delayed audit and role changes, focus/dialogs and revocation. The operations suite covers restart, preflight, confirmed switch/recovery, console/roster, drafts, session changes and panel shutdown against its synthetic process. Neither establishes production proxy, real Bedrock, VPS or public-network behavior.

## Owner decisions and release gates

- New servers use `online-mode=false`; existing configurations retain their current value. Disabled Xbox authentication permits impersonation. Phase 3C does not rewrite any installation.
- Audit/diagnostic retention, a separate Bedrock test environment, and downloaded Bedrock artifact verification policy remain undecided. Preserve existing safe behavior, avoid destructive retention changes, and do not claim live Bedrock or production verification. Do not weaken archive validation or execute unverified binaries in production.
- Checkpoints test affected features, inspect the diff, commit, push only the designated integration branch and verify the exact remote commit. The intended VPS is manually managed: a Git checkpoint or passing CI is not an instruction to deploy, and no VPS deployment is implied.
