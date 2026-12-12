# Frontend integration foundation

## Source and starting point

- Integration repository: `JCVERSA/n-craft`, existing Arena branch `arena/d39673a7-n-craft`.
- Step 3A starting commit: `8ba189b2054dbf9beb4baa64ca2503dd0f16a29a`.
- At inspection, `n-craft/main` was `85eeef893c23f0278c5ead8d9ecfb2ab5c22004a`; GitHub reported the starting commit as 52 commits ahead and zero behind it. The working tree was clean.
- Original frontend source: [`JCVERSA/ncrafto` at `444e0c63d6da680c2118d3981a0a01fd1b2b4dda`](https://github.com/JCVERSA/ncrafto/tree/444e0c63d6da680c2118d3981a0a01fd1b2b4dda), the tip of its `main` branch at inspection. This is the same pin used in the preceding audit. The original repository was not modified.
- GitHub reported the integration branch as the repository default and unprotected at inspection. The checked-in workflow runs CI, not a deployment; external integrations were not inspected or modified.

The reference is a client-side prototype. Its `src/data/mockPanelData.ts`, `src/state/panelSimulationCore.ts`, `src/state/usePanelSimulation.ts` and `src/views/DemoLoginView.tsx` are **not** real server integration or authentication. The older, separately served demo in this repository was derived from reference commit `43ab94e7663f4047a2493779cb128c0f86a205c9`, not the newer pin above. The reference has no repository-level license file at the pinned commit; preserve existing component/asset notices and verify redistribution rights before distribution.

## Existing application boundary

`index.html` loads `src/main.tsx` → `src/App.tsx` → the existing authenticated `LivePanelView`. Its section navigation currently uses URL hashes. Express in `server.ts` remains the application server: it mounts the existing authentication and server API routers, embeds Vite in development, and serves `dist/` with an `index.html` fallback in production. The existing console bridge upgrades `/api/server/console` on the same server. `demo.html` and `src/demo/` are a separate, explicitly simulated, same-origin build entry pending removal in Step 3F; their CSP blocks connections and forms, but is not a malicious-script sandbox.

The approved interface has **not** yet been integrated by Step 3A. The existing live panel and its current features remain in place. No backend routes, server configuration, authentication behavior, browser storage or production data are changed here.

## Integration shape

1. Adapt the pinned frontend's visual components and interactions to the existing live entry rather than replacing `server.ts` or copying its simulated `App` and state wholesale. Preserve the reference layout and interaction details while supplying actual backend data and truthful unavailable/error states.
2. Centralize browser requests around the existing same-origin `/api/auth` and `/api/server` contracts, inspected in `src/routes/` and `src/types/backend.ts`. Reuse the existing session cookie and server-side role checks; the prototype role picker must never grant authority. Resolve the real account password requirements without weakening them. The WebSocket uses the current origin and `/api/server/console`, not browser-facing localhost.
3. Keep hash navigation or deliberately adapt routing without breaking Express's API mounts, production SPA fallback, development middleware, direct navigation or mobile navigation. No independent Vite server or duplicate backend is required.
4. Connect each view to the existing service first: status/monitoring/worlds/players/snapshots for overview; catalog, configuration and deployment for deploy; world/pack/snapshot services for worlds; network checks and diagnostics for diagnostics; settings, recovery, players and audit for operations; the authenticated console bridge for console. Examine the exact response and permission for each action. An accepted request or a write to stdin is not confirmation of completed execution.
5. Implement genuinely missing capabilities only where supported and tested. World switching needs backend authorization, confirmation, coordination, backups, bounded recovery and evidence of the running world before success. Individual player ping remains unavailable unless a reliable player-specific source is established; endpoint probes are not player ping.
6. Enforce administrator-only raw console and XUID data **on the backend before exposing them in a new view**. Previous audit findings on current log/XUID exposure, diagnostic redaction, command privileges and forwarded-header trust are not fixed by this foundation. Fix and test the relevant HTTP and WebSocket boundaries rather than relying on hidden controls.
7. Remove the old demo and Pixel Studio in their authorized cleanup step, preserving shared Bedrock chatbot AI dependencies and `PixelArtSwitch`. Do not clear browser storage or delete existing local Pixel Studio projects or exports.

The reference and target declare compatible versions of React, Vite, the Vite React/Tailwind plugins, fonts, icon libraries and motion. The reference additionally declares `tailwindcss` directly as a development dependency; the target currently resolves it transitively through `@tailwindcss/vite`. Reassess direct dependency needs when porting; Step 3A adds or updates no dependencies. The existing lockfile remains authoritative.

## Build-time simulation tripwire

`scripts/liveFrontendBoundary.ts` is registered in `vite.config.ts`. During production builds it walks the resolved static and dynamic module graph starting at the actual live HTML entry. The build fails if that graph reaches `src/demo/` or a source file named `mockPanelData`, `panelSimulationCore`, `usePanelSimulation`, or `DemoLoginView`; it also fails if it cannot find the configured live entry. The separate demo entry may still build during the transition. Tests use isolated Vite fixtures, including lazy imports, query-suffixed resources, and missing entry points.

This check does **not** scan inline or renamed simulations or runtime imports the bundler cannot resolve. It does not prove that operational values are real, enforce RBAC, or cover Vite's development server. Code review and feature-specific tests remain necessary. It is not a security sandbox and does not remove the existing demo.

## Owner decisions and release gates

- New servers are to use `online-mode=false`; existing servers retain their current value. Implement this only in the later creation flow, with a clear warning about disabled Xbox authentication and impersonation risk. Step 3A does not change a default or rewrite any installation.
- Audit/diagnostic retention, a separate Bedrock test environment, and downloaded Bedrock artifact verification policy remain undecided. Preserve existing safe behavior, avoid destructive retention changes, and do not claim live Bedrock or production verification. Do not weaken archive validation or execute unverified binaries in production.
- Future checkpoints must test affected features, inspect the diff, commit, push only the designated integration branch and verify the exact remote commit before proceeding. Step 3B requires separate owner authorization after the 3A report.
