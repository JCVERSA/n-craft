<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/assets/nebula-craft-lockup-horizontal-white.svg">
    <img src="public/assets/nebula-craft-lockup-horizontal-black.svg" alt="Nebula Craft" width="560">
  </picture>
</h1>

<strong>A private, single-instance control panel for Minecraft Bedrock Dedicated Server.</strong><br>
Operate Bedrock from an existing Linux host or container — without Docker-in-Docker or a database.

[![CI](https://github.com/JCVERSA/n-craft/actions/workflows/ci.yml/badge.svg?branch=arena%2Fd39673a7-n-craft)](https://github.com/JCVERSA/n-craft/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-20.19%2B%20%7C%2022.12%2B-339933.svg?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/Platform-Linux%20x86_64-5E6AD2.svg?style=for-the-badge&logo=linux&logoColor=white)](#runtime-requirements)
[![Target](https://img.shields.io/badge/Target-Bedrock%20Dedicated%20Server-65449B.svg?style=for-the-badge)](https://www.minecraft.net/en-us/download/server/bedrock)
[![No Docker](https://img.shields.io/badge/No-Docker%20or%20database-2E7D32.svg?style=for-the-badge)](#what-you-get)

[What You Get](#what-you-get) · [Quick Start](#quick-start) · [Install & Requirements](#installation-and-runtime-requirements) · [RBAC & Operations](#access-control-snapshots-and-operations) · [Tunnels](#network-https-and-tunnels) · [In-Game Assistant](#in-game-chat-assistant) · [Bedrock Packs](#bedrock-world-packs) · [Data & Safety](#persistent-data-and-security) · [Development](#development-and-validation)

</div>

<p align="center">
  <em>Nebula Craft is an independent community project. It is not affiliated with or endorsed by Microsoft or Mojang. Minecraft is a trademark of Microsoft.</em>
</p>

## What You Get

- **One control panel for one Bedrock instance.** Manage deployment, settings, server lifecycle, diagnostics, logs, and tunnel status from a browser dashboard.
- **Runs in an existing Linux environment.** No Docker daemon, nested container, Dockerfile, or database is added. Configuration, state, logs, and tunnel data use local files; persist `DATA_DIR`.
- **Staged deployment.** Deploy checks and stages a server archive before merging it into the existing installation. This is not a crash-atomic update or a verified world switch; keep independent backups.
- **A public UDP tunnel is optional.** Portwarp is the default provider; Localtonet and Playit remain explicit alternatives. Tunnels are created and approved by the operator, not silently provisioned by Nebula Craft.
- **An optional, tightly scoped in-game assistant.** `!aide` and `!joueurs` are local read-only commands; the latter exposes only the online count, never names or XUIDs. Only `.. ` questions go to AI providers. Unknown `!` commands stay local. The assistant has no tools or server-command capability; replies are public to players.
- **Explicit security boundaries & role-based access control.** `PANEL_TOKEN` authenticates the `owner`, who can create scoped `admin`, `operator`, and `viewer` accounts. Secrets stay on the server, sensitive flows require operator/admin action, HTTPS is enforced in production (including WebSocket console upgrades), revoked sessions close active WebSockets immediately, and fonts (`Space Grotesk` and `JetBrains Mono`) are self-hosted locally with zero external CDN requests.
- **Snapshots, crash recovery, and auditability.** Capture online (`save hold` / `save query` / `save resume`, preserving active world pack bindings and root sidecars) or offline `.mcworld` snapshots, configure bounded crash-restart policies and resource alerts, test RakNet UDP reachability, export redacted diagnostics, and inspect a 1,000-event local audit log.

> **Compatibility note:** The chatbot is currently restricted to the Bedrock client `1.21.130` family (protocol 898 / RakNet 11), mapped to BDS `1.21.130.3` and `1.21.130.4`. Its automated protocol test is offline and does **not** prove connectivity to the official BDS binary or real Microsoft authentication. See [In-Game Chat Assistant](#in-game-chat-assistant) before enabling it.

## Quick Start

These instructions were written for an existing Debian/Ubuntu Linux x86_64 environment. The intended VPS deployment is **manual**, and this phase did not test or deploy to a VPS. The steps do not install or start Bedrock automatically. Review them against the target host; only run the installer as root if you intend it to install system packages. Non-root environments must already have the prerequisites below.

### 1. Download and inspect the installer

```bash
curl -fsSL https://raw.githubusercontent.com/JCVERSA/n-craft/arena/d39673a7-n-craft/scripts/install.sh -o /tmp/ncraft-install.sh
less /tmp/ncraft-install.sh
bash /tmp/ncraft-install.sh
```

The script intentionally installs or updates the `arena/d39673a7-n-craft` branch, not `main`. Review the script before running it, especially as root. It does not start the panel or Bedrock when installation finishes.

### 2. Start the panel and retrieve its token

```bash
ncraft start
ncraft env get PANEL_TOKEN --reveal
```

Open the **HTTPS URL** you configured for your server and sign in with the token. Run the second command locally on that server only: never paste the token into chat, a dashboard field, Git, or a public issue.

### 3. Deploy and operate Bedrock

Use the authenticated dashboard to request a Bedrock deployment and manage the server with **Start**, **Stop** and confirmed **Restart**. A deployment request is accepted before startup completes; verify its later state. Starting the panel alone does not necessarily start the game server. **Mondes → Changer de monde** selects an existing same-version world and waits for a startup signal, but cannot verify which world loaded; see [switch and recovery limits](docs/PHASE_3E_OPERATIONS.md).

Check the installation locally with:

```bash
ncraft status
ncraft doctor
ncraft logs
```

## Dashboard

The authenticated dashboard uses the actual session and role, server status, settings, console, worlds, diagnostics, and operations. If status cannot be read, it is shown as unavailable rather than replaced with sample values. The search and display preferences are browser-local. The existing backend does not collect network throughput or per-player ping, so the real dashboard does not fabricate them; its RakNet probe remains a real endpoint reachability test.

The live shell adapts the pinned [ncrafto reference](docs/FRONTEND_INTEGRATION.md) around the existing backend. Its owner confirmed authorization to reuse the referenced UI source and assets; component notices, applicable third-party terms and [asset credits](ASSET-CREDITS.md) remain applicable.

## Installation and Runtime Requirements

### Existing-environment installer

On Debian/Ubuntu amd64, the installer checks prerequisites and, when run as root with `apt`, can install missing system packages and Node.js 22. It clones or fast-forward-updates the repository, runs `npm ci --ignore-scripts`, verifies the prebuilt `raknet-node` binding used by the chatbot, and builds the panel. Optional native install scripts are skipped so `raknet-native` is not compiled. OpenPGP.js verifies Ubuntu metadata; a separate `gpgv` package is not required.

The installer installs the official Portwarp `pwrp` CLI v0.3.7 only after its pinned SHA-256 is verified. It also offers the official Playit v1.0.10 binaries as a fallback, verified by SHA-256. Localtonet is retained as an inactive alternative. The installer does not run an unreviewed Portwarp script as root.

By default, the installer reuses the current directory if it is already a clone of `JCVERSA/n-craft`; otherwise it uses `/root/n-craft` as root or `~/n-craft` as a regular user. Choose another location with:

```bash
bash /tmp/ncraft-install.sh --dir /opt/n-craft
```

The installer and `ncraft update` deliberately target `arena/d39673a7-n-craft`, even after a long period. They use `git pull --ff-only`, refuse a dirty clone or a non-empty unrelated directory, and never replace `.env` secrets, the version catalog, or Bedrock data. The first setup creates `.env` with a random `PANEL_TOKEN` and mode `0600`; if a regular `.env` exists without a token, only that missing token is added. Migration changes the old default `TUNNEL_PROVIDER=localtonet` to `portwarp` once, recording a marker so a later explicit Localtonet choice is respected. A symlinked `.env` is never rewritten automatically: configure its target manually. A build or dependency failure does not delete the world. The installer does not start the panel or Bedrock.

For a manual installation into a clean clone:

```bash
bash scripts/install.sh --dir /path/to/n-craft
# or, from the clone:
ncraft setup
ncraft start
```

### Runtime requirements

- Linux x86_64 / amd64; the Bedrock binary used by this project does not support ARM.
- glibc 2.29 or newer, `libcurl.so.4`, `dpkg-deb`, and `ldd`.
- Node.js 20.19+ or 22.12+; Node.js 22 LTS is recommended; npm is required.

When run as root with `apt`, `scripts/install.sh` installs Node.js 22, `libcurl4`, and basic system tools when needed. `ncraft setup` can install `dpkg` and `libc-bin` if `dpkg-deb` or `ldd` is missing and it has root privileges plus `apt`. In a non-root environment, Node/npm and the system packages must already be available; otherwise setup reports the missing prerequisite and stops without touching worlds. `npm ci --ignore-scripts` installs and verifies OpenPGP.js and the prebuilt `raknet-node` binding; a separate `gpgv` package and a native compiler are not required for installation.

### Legacy OpenSSL runtime

Some older BDS releases require OpenSSL 1.1, which is end-of-life. Before starting or stopping an existing server, Nebula Craft inspects the binary. If those libraries are missing, it prepares them only for that BDS version in `DATA_DIR/runtime/`, after verifying the Ubuntu `InRelease` signature, index hash, and focal package. It does not install a global package, link to OpenSSL 3, or overwrite an incomplete local runtime. Checks and downloads happen before the currently running server is stopped.

### Memory and disk

Available memory below **4 GiB** is a warning, not a hard block. The build, tunnel client, and Bedrock share the available host or container memory budget, so an out-of-memory termination is possible. Check free disk space before Deploy as well.

## `ncraft` Command Reference

The installer creates an `ncraft` link to `manage.sh`: `/usr/local/bin` for root or `~/.local/bin` for a regular user.

| Command | Behavior |
| --- | --- |
| `ncraft setup` | Runs `npm ci --ignore-scripts`, native-binding checks, and the production build. |
| `ncraft start` | Starts the panel in the background. |
| `ncraft stop` | Gracefully stops the panel and its child processes. |
| `ncraft restart` | Restarts the panel. |
| `ncraft status` | Shows panel state, HTTP health, memory, and masked variables. |
| `ncraft logs` | Follows panel logs. |
| `ncraft update` | Fast-forward-updates `arena/d39673a7-n-craft`, runs `npm ci --ignore-scripts`, and builds without deploying Bedrock. |
| `ncraft uninstall` | After confirmation, stops verified owned processes and moves the entire clone to a reported sibling backup. |
| `ncraft uninstall --dry-run [--purge]` | Displays the intended actions and safety blockers without writes or signals. |
| `ncraft uninstall --purge [--yes]` | **Irreversibly deletes all files inside the verified clone**, after explicit confirmation. |
| `ncraft doctor` | Checks Node, OpenPGP, system tools, selected tunnel, build, `.env`, `libcurl`, and memory. |
| `ncraft env` | Opens the interactive configuration manager (categories, validation, backups); secrets are masked. |
| `ncraft env list` | Lists every variable with its description, without revealing secrets. |
| `ncraft env status` | One-line-per-variable summary: configured, missing, or custom. |
| `ncraft env get KEY` | Reads a value; `--reveal` is required for a secret. |
| `ncraft env set KEY VALUE` | Updates one value without replacing unrelated lines or comments. |
| `ncraft env set PANEL_TOKEN` | Opens a masked prompt; the value is not placed in shell history. |
| `ncraft env add KEY VALUE` | Adds a custom variable; refuses to silently overwrite an existing key. |
| `ncraft env reset KEY` | Restores the documented default for a known variable. |
| `ncraft env unset KEY` | Removes one key. |
| `ncraft env validate [--json]` | Checks ports, URLs, booleans, ranges, and tunnel consistency; exits non-zero on blocking errors. |
| `ncraft env import` | Adds only the documented defaults that are missing; never overwrites a value. |
| `ncraft env edit` | Opens `.env` with `$EDITOR` or `vi`. |

### Safe uninstallation

Run `ncraft uninstall --dry-run` first. A normal `ncraft uninstall` asks for confirmation, gracefully stops only a panel whose executable, working directory and entry point prove it belongs to this clone, and moves the **entire clone** to the printed sibling backup. The backup includes `.env`, secrets, worlds, snapshots, Git history, dependencies and unknown personal files with their existing ownership and permissions. Protect it accordingly; moving it does **not** reclaim its disk space. The verified `ncraft` link and installer-created, unchanged, unused tunnel binaries may be removed. Unrecorded legacy, modified, hard-linked, shared or running binaries are retained.

`ncraft uninstall --purge` instead permanently removes **everything inside the verified clone**, including personal files, `.env`, worlds and backups. It requires typing `PURGE`, unless `--yes` was explicitly supplied. `--dry-run` never writes or signals, even with `--purge --yes`. Symlinks are not followed, and a mount at or below the clone blocks either mode. External `DATA_DIR`, `BEDROCK_SERVER_DIR`, secrets, system packages, shell profiles, and independent Playit/Portwarp profiles or daemons are not removed. Back them up and manage them separately.

The operation refuses an unrelated process using the installation, an active lifecycle/installer/manager lock, an unknown runtime path, a hidden `/proc` process, or a child that does not stop gracefully. It never kills an unrelated listener or forcibly kills a panel child. On systems where permissions or `hidepid` prevent complete process inspection, the owner must arrange full visibility or handle removal manually; a command line alone is not proof that a hidden process is unrelated. Stale locks must be inspected manually, never blindly deleted. Missing or unsafe ownership evidence leaves the affected optional binaries in place. Partial failures are reported; inspect the printed backup and remaining files before retrying.

`ncraft start` starts the dashboard; by default, start Bedrock separately with **Start**. Closing a browser tab does not stop the panel. Graceful panel shutdown attempts to stop its child processes; forced host or container shutdown may interrupt writes. Optional recovery settings can request Bedrock startup after a panel restart when the remembered desired state permits it.

The panel token is never printed by `setup`, `status`, `doctor`, or `env list`. To reveal it locally on the server:

```bash
ncraft env get PANEL_TOKEN --reveal
```

Do not publish or share that output. `ncraft env set` preserves unrelated `.env` values; remove an old `PLAYIT_SECRET_KEY` with `ncraft env unset PLAYIT_SECRET_KEY` if needed.

### Interactive environment manager

`ncraft env` with no argument opens a wizard on any real terminal. It reads a single metadata table (`scripts/env-schema.mjs`), so every value has exactly one category, description, default, and validation rule — the old parallel Bash arrays are gone, and with them the `descriptions[$i]: unbound variable` crash.

- **Categories:** General, Dashboard & security, AI providers, Cloudflare & tunnels, Storage & data, Network & services, Advanced. Every supported variable is reachable, plus **View all variables**, **Add custom variable**, **Import missing defaults**, **Validate configuration**, **Open full editor**, and **Restart panel**.
- **Variable browser:** shows the name, the value (or a fixed `(masqué)` placeholder for secrets), whether it is configured, the documented default, a description, and whether a restart is required.
- **Per-variable actions:** edit, reveal a secret (explicit `o/N` confirmation), reset to the documented default, delete (explicit confirmation), and back.
- **Secrets:** masked entry reads the terminal in raw mode with echo disabled, so the value never appears on screen, in scrollback, or in a log. Short values are fully hidden and long ones never show more than the historical `abc…yz` shape in `list`/`get`. An empty answer never deletes anything: removal is always a separate, confirmed action.
- **Custom variables:** names must match `A-Z`, `0-9`, `_` (starting with a letter); an existing key asks before replacement, and any custom key is preserved and managed in later sessions.
- **Non-TTY:** without a terminal the manager prints the supported subcommands and exits with code `2` instead of starting a broken menu.

**Validation** distinguishes `VALIDE`, `AVERTISSEMENT`, `ERREUR`, and `OPTIONNEL` (not configured). A missing optional AI key is never blocking, and a present key is reported as *present, not verified with the provider* — Nebula Craft makes no network call during validation. Blocking scope is limited to what the server enforces: a missing `PANEL_TOKEN`, an out-of-range port, a malformed URL/boolean/number, an unknown tunnel provider, or an invalid timezone value. Tunnel gaps (`LOCALTONET_AUTH_TOKEN` missing while `TUNNEL_PROVIDER=localtonet`) are warnings, not errors.

**Backups and recovery:** every write copies the previous file to `.env.backup-<UTC timestamp>` (mode `0600`, unique even within the same second) and replaces `.env` atomically via a temporary file plus rename. Comments, blank lines, unknown keys, `export` prefixes, quoting, and inline comments on untouched lines are preserved verbatim; duplicate definitions of a key collapse to one line only when that key is written. A symlinked `.env` is refused rather than followed. To roll back: `cp .env.backup-<timestamp> .env && chmod 600 .env`.

**Restart requirements:** changes are saved immediately but never restart the panel automatically. The wizard records which keys need a restart and offers a confirmed **Restart panel** action; otherwise run `ncraft restart`. `NCRAFT_PORT` is the dedicated dashboard port; generic `PORT` is ignored (see below). The manager never stops Railway's `ttyd` on port 8080.

## Network, HTTPS, and Tunnels

The panel listens on `0.0.0.0:<port>`. Both `ncraft` and the Node.js server use the same rules:

1. `NCRAFT_PORT` from the process environment, if present;
2. otherwise `NCRAFT_PORT` from `.env`, if present;
3. otherwise `3000`.

An explicitly empty, non-decimal, or out-of-range `NCRAFT_PORT` is an error, not permission to fall back. Values must be decimal integers in `1–65535`. **The generic `PORT` is never used for the dashboard and is not overwritten.** If you previously set only `PORT` to host the panel on a custom port, set that value as `NCRAFT_PORT` instead. `ncraft start` passes only the dedicated resolved port to the child and checks that the managed process owns the listening socket and that `/api/health` returns HTTP 200 with both `ok: true` and `panelTokenConfigured: true`.

In production, use an HTTPS endpoint: session cookies remain `Secure`, `HttpOnly` and `SameSite=Strict`. Mutations require a matching browser origin; protected actions and console WebSockets also require an authenticated session. For an independently managed Cloudflare Tunnel, route your HTTPS hostname to `http://127.0.0.1:3000` (or the configured dashboard port) and open the hostname in your browser. No proxy environment settings or Cloudflare integration are needed in Nebula Craft. The proxy must preserve the public `Host` and replace `X-Forwarded-Proto` with the actual browser-to-proxy scheme; the panel ignores `X-Forwarded-Host`.

The forwarded protocol is a claim, not proof of TLS: any client that can directly reach the HTTP listener can forge it. Keep that listener inaccessible to untrusted clients and terminate HTTPS at your independently managed proxy. Forwarded client IPs are not trusted for login limiting; visitors behind one proxy share its login-attempt bucket.

**Existing installations:** `.env` files and their old keys are not rewritten. `PANEL_TRUST_PROXY` is ignored. A nonempty legacy `PANEL_ORIGIN` is still honored for installations whose proxy rewrites `Host`; an invalid, mismatched or wrong-scheme value causes origin checks to fail. A proxy that rewrites `Host` and previously relied only on `X-Forwarded-Host` must instead preserve the public `Host`. Neither key is needed for the standard route above or appears in new defaults.

<details>
<summary><strong>Railway — Auto Port Recovery and the Web Terminal</strong></summary>

Railway may inject `PORT=8080` for its Web Terminal (`ttyd`), which can answer HTTP 401. Older n-craft versions used that generic variable for the dashboard and consequently refused to start on the occupied port. The current panel defaults to **3000**, regardless of `PORT`; leave Railway's variable and `ttyd` alone, and keep the dashboard's Cloudflare Tunnel pointing at `localhost:3000`.

On `ncraft start`, Auto Port Recovery is deliberately narrow:

1. It detects an absent `NCRAFT_PORT` and an occupied loopback TCP `PORT` different from 3000: this establishes that the old selection would conflict now, **not** that a previous startup actually failed or why. It only connects to the generic port to diagnose it; it never binds to or stops that service.
2. It checks that 3000 is free and validates the existing configuration, token, build, dependencies, and whether `.env` can be edited safely. An explicit custom `NCRAFT_PORT`, even an invalid one, is never replaced.
3. It makes **one** dashboard start attempt on 3000. Only after the actual managed process owns that port and the health JSON passes both checks does it create a private `.env.backup-<UTC timestamp>` (mode `0600`) and append `NCRAFT_PORT=3000`. This ordering avoids changing `.env` when the application itself fails. The existing file's bytes, owner, group, mode and inode are retained; multiline values and line endings are not rewritten.
4. Later starts are idempotent. A missing `.env`, invalid unrelated configuration, absent build/dependencies, bad authentication or failed application health does not cause a configuration write. If 3000 is occupied, startup fails without taking over any service. The initial conflict and any recovery failure are both reported without printing secret values. If health succeeds but saving fails, the panel is left running; inspect `.env` and the private backup before deciding what to do.

To keep unrelated settings intact, managed starts defer the old Localtonet-to-Portwarp `.env` migration while using the same runtime provider it would choose. Explicit `ncraft setup`/`update` and direct server starts retain that migration.

The safety checks require Linux `/proc`, a regular non-hardlinked UTF-8 `.env`, a writable directory, and unambiguous dotenv syntax. Automatic repair refuses symlinks, shared hardlinks, special set-ID mode bits and malformed/ambiguous files; configure those manually. With a nonempty `DOTENV_KEY`, automatic edits are disabled: the lifecycle manager uses dotenv's plaintext fallback when no vault exists, but refuses to manage an existing `.env.vault` because it cannot safely infer its effective port or data path. Availability is checked before launching, but another process can acquire 3000 in the meantime: in that case the start fails, no takeover is attempted, and no repair is saved. If the generic service cannot be confirmed on loopback, no repair is saved; the normal default is still 3000. Backup files contain your secrets and must remain private. An interrupted or partial filesystem write can require manual restoration from the backup.

To configure explicitly instead, use `ncraft env set NCRAFT_PORT 3000` or the Railway service variables. For a different free port, set your chosen `NCRAFT_PORT` and update your reverse proxy/tunnel accordingly. `ncraft status` reports the selected port and only calls it healthy when the PID, listening socket and health JSON match; a bare HTTP 200 from another service is not proof. A stale lifecycle lock after a forced termination must be inspected and removed manually from `DATA_DIR/.panel-lifecycle.lock` before another start/stop.

</details>

<details>
<summary><strong>Portwarp — default provider</strong></summary>

At setup, Nebula Craft installs `pwrp` from `https://portwarp.com/download/` and checks the official pinned SHA-256 before extracting it. It does not run `curl | bash` as root. A working existing CLI is kept. Credentials stay in the private Portwarp profile of the Linux user running the panel (`~/.portwarp`), never in `.env`, Git, logs, or `data/state.json`.

On panel start or restart, Nebula Craft checks CLI authentication. If the container is not linked, it runs `pwrp login` and shows the official link and temporary device code in the dashboard tunnel section. Approve the link yourself from your authenticated Portwarp session. The code exists only in runner memory and the protected dashboard response, and is cleared when the flow ends. Do not copy it into chat or `.env`.

The tunnel must already exist in your account and have the exact name `Minecraft Bedrock` (change it with `PORTWARP_TUNNEL_NAME`). If it is missing or disabled, create or enable it **manually** in [Portwarp Tunnels](https://portwarp.com/tunnels): UDP, local target `127.0.0.1:19132`. Nebula Craft does not create, modify, or delete it. Once available, the panel detects it and runs `pwrp connect "Minecraft Bedrock" --save --detach`; the CLI saves the selection, and Nebula Craft checks/reconnects it whenever the panel starts or restarts. Bedrock Stop/Start, Deploy, and graceful panel shutdown never run `pwrp stop` or disconnect the tunnel. Nebula Craft does not configure the container to start automatically after a full host reboot.

The dashboard shows the public address and relay session status. This **does not prove** that Bedrock UDP is reachable: Portwarp's local check uses TCP, while Bedrock uses UDP. Validate the connection from a Bedrock client. Portwarp's Free plan currently advertises one active tunnel and UDP without an SLA; terms, availability, and limits may change, so no uptime is guaranteed.

</details>

<details>
<summary><strong>Localtonet — inactive alternative</strong></summary>

Localtonet code is retained, but Portwarp is the default. To deliberately enable Localtonet, set `TUNNEL_PROVIDER=localtonet` in `.env` and restart the panel. Nebula Craft does not download or replace its binary: install the official Linux client from the [Linux documentation](https://localtonet.com/documents/linux) or [downloads page](https://localtonet.com/download), then check it with `ncraft doctor`. The runner uses `--headless --authtoken-file <file>`.

If enabled, configure `LOCALTONET_AUTH_TOKEN` and `LOCALTONET_API_KEY` through `ncraft env`. Input is masked. Localtonet secrets are not returned to the browser, written to application logs, or persisted in `data/state.json`. Create the UDP `19132` tunnel manually. API status does not claim that the tunnel is reachable from the Internet.

</details>

<details>
<summary><strong>Playit — fallback option</strong></summary>

Portwarp is the default. To select Playit, set `TUNNEL_PROVIDER=playit` in `.env` and restart the panel. The installer provides official Playit v1.0.10 binaries verified by SHA-256; an existing binary is not automatically replaced.

When selected, the dashboard launches the official `playit` CLI (`PLAYIT_CLI_BIN`) to generate a claim link; the configured daemon in `PLAYIT_BIN` is attached or started without blindly launching a second daemon. Then:

1. Open the claim link and approve the agent on the Playit website.
2. Manually create/configure a **Minecraft Bedrock / UDP / local port 19132** tunnel in Playit.
3. Wait for the public address to be detected and shown in the dashboard.

`PLAYIT_SECRET_KEY` is not required in `.env` for this flow. The daemon stores its secret in a private local file; it is not exposed through the API or stored in JSON state. If the claim or tunnel is not ready, the dashboard allows Bedrock to start with a warning by default. Availability depends on the installed binary, approved claim, and manual tunnel configuration; validate every step in your environment. An incompatible older agent/CLI (for example, Playit 0.17.x) must be replaced or manually configured with a v1.x build compatible with IPC v2. The local test simulates the IPC protocol and does not prove access to the real Playit service.

</details>

## In-Game Chat Assistant

The assistant replies **in Bedrock server chat**, never in a dashboard conversation window. It has two built-in read-only commands: `!aide` lists the commands and reminds players how to ask a question; `!joueurs` reports only the online count and configured maximum, without names or XUIDs. Unknown `!` commands receive a local help hint and are never sent to an AI provider. These commands do not execute Bedrock commands or change server state.

AI questions use `.. <message>` (two periods, one space, then text). Only messages with this prefix go to Google Gemini first; NVIDIA NIM is tried only if Gemini fails. Other chat messages are ignored. Nebula Craft does not persist chat history. The AI has no tools, world access, or server-command capability. Replies are public in server chat.

### Supported build and validation boundary

Support is strictly limited to the `1.21.130` client family (Bedrock protocol 898, RakNet 11), currently mapped in the catalog to BDS `1.21.130.3` and `1.21.130.4`. Other builds — including `1.21.131.1` — remain disabled until their protocol family is validated. Automated tests perform an offline local RakNet 11/protocol/chat round trip using the `bedrock-protocol` test client and server. They do **not** prove a connection to the official BDS binary or real Microsoft authentication. Diagnostics states this validation level; verify each BDS build in the target environment before expanding support.

### Provider setup and limits

Configure AI secrets **on the server**, through the masked `ncraft env` menu. Running `ncraft env set GEMINI_API_KEY` with no value opens a masked prompt; the same works for `NVIDIA_NIM_API_KEY`. Do not pass a key as a command-line argument, paste it into the dashboard or chat, or add it to Git. For the in-game chatbot, Gemini is primary and NVIDIA NIM is fallback; defaults are `gemini-2.5-flash` and `meta/llama-3.3-70b-instruct` (`CHATBOT_GEMINI_MODEL`, `CHATBOT_NIM_MODEL`). `CHATBOT_DAILY_LIMIT` caps accepted chatbot AI requests per UTC day (100 by default; `0` disables requests). Only one chatbot AI request can run at a time. Local `!` commands are limited to one reply per player every five seconds and one command reply per second server-wide; cooldown keys exist only in memory.

### Bedrock account linking

Linking is a separate action in **Diagnostics**, available only while Bedrock is running a compatible build and at least one AI provider is configured. Use a dedicated Microsoft/Bedrock account that is **not** an operator. Linking never begins during installation or restart: a button followed by an explicit confirmation starts the official device-code flow, which you approve yourself with Microsoft. Nebula Craft never asks for your Microsoft password.

A reconnect using an already-linked profile may happen silently, but Nebula Craft never silently requests a new device code. If Microsoft requires a new code, confirmation is required again. Nebula Craft rejects an account whose XUID appears as an operator in `permissions.json`. The bot occupies a player slot; if `allow-list=true`, add the account to the Bedrock allowlist manually. Nebula Craft does not modify `permissions.json`, `allowlist.json`, or global server settings for the assistant.

### Chatbot data and privacy

The OAuth cache stays server-side in `DATA_DIR/bedrock-chatbot/auth` (directory mode `0700`, files `0600`, atomic writes). It is never stored in `.env`, Git, JSON state, the browser, or application logs. Gemini/NIM keys remain in `.env` mode `0600` and are removed from child-process environments.

Shared player conversation memory contains only the 10 most recent exchanges that began with `..`; it expires after 30 minutes without a request and is never written to disk. It is cleared whenever Bedrock stops/restarts and whenever the panel restarts. Command cooldowns temporarily keep a sender key (XUID when available, otherwise a player name or anonymous fallback) in memory for rate limiting; these keys are never persisted. `DATA_DIR/bedrock-chatbot/quota.json` stores only the UTC day and an aggregate AI-request count — no messages, replies, player names, or XUIDs. The dashboard does not display chat history.

## Server Lifecycle and Deployment

**World-switch limitation:** select a registered same-version world through the confirmed Worlds action, not the legacy deployment flow. A successful switch confirms configuration and a startup signal, **not** the world BDS actually loaded. An interrupted operation may require an admin to stop every external/orphan process and restore the previous configuration. Keep separate restore-tested backups of both worlds and configuration. The preflight remains validation-only, and a new-world deployment returns 202 without these switch guarantees. See [Phase 3E operations and recovery](docs/PHASE_3E_OPERATIONS.md).

- **Deploy requires Bedrock to be stopped.** The ZIP is checked and extracted to a temporary directory, then merged without deleting `BEDROCK_SERVER_DIR`. Download origin and archive safety checks are not a vendor signature verification. After an update the panel attempts to start Bedrock; the request does not prove success or loaded-world identity.
- While Bedrock is online, settings and version selection are locked. After Bedrock stops, **Save Settings** writes changed values to `server.properties`/`permissions.json` without starting Bedrock. Changing version deploys that version and creates a **new** world; it does not migrate the old one, which remains associated with its old version and cannot be selected until a matching version is installed.
- The merge is designed to preserve worlds (`worlds`), backups, custom packs, structures, and files not provided by the archive. Official global packs are refreshed only when manifest UUIDs match; a custom pack with the same name but a different UUID is not replaced. Bedrock permissions outside the panel's admin list are retained by settings updates. The seed applies only when a new world is generated. Interruptions and external writers remain risks; inspect the result and maintain independent backups.
- If preflight, download, extraction, or dependency verification fails before shutdown, an already-running server keeps running and a stopped server stays stopped. Worlds and packs are not deleted. Copy failures are reported so the operator can retry Deploy.
- **Start** launches the installed binary. **Stop** requests a graceful shutdown but can fall back to SIGTERM/SIGKILL, potentially interrupting writes. **Restart** checks the configured world and `level-name` before stopping and again before spawning; it waits for a clean old-process exit and a recognized startup line, and does not force-kill an unresponsive old process to launch a replacement. These restart-specific checks do not verify world integrity, loaded-world identity or public access; ordinary Start and recovery have different guarantees. These actions do not intentionally stop or delete tunnels. Console commands are rejected during lifecycle/world reservations, but previously admitted commands can still execute later. Use panel controls instead of raw `stop` or save commands during coordinated work.
- The dashboard reports player counts observed in Bedrock join/leave logs, uptime since the last server start, and CPU/RAM for the Bedrock child process. Counts can be incomplete; CPU/RAM readings do not include the panel or host.
- By default, a scheduled restart is attempted at **04:00 Africa/Douala**, with a countdown from **03:55**, even if players are connected. It only targets a ready, running instance and can be cancelled or fail; it will not force-kill an unresponsive old child to start a replacement. An admin/owner can stage time, timezone, warning duration and enablement in **Operations**, or configure `BDS_RESTART_TIME`, `BDS_RESTART_TIMEZONE`, `BDS_RESTART_WARNING_MINUTES` and `BDS_RESTART_ENABLED` in `.env`; restart the panel to apply. Separate crash-recovery settings can optionally start Bedrock after the panel restarts.
- New configuration files default to `server-port=19132`, `server-portv6=19133`, `online-mode=false`, and `allow-list=false`. Disabling Xbox authentication permits impersonation. Existing properties are preserved during unrelated settings changes; the panel does not independently verify runtime authentication or allow-list mode.

### Advanced Bedrock properties

Under **Deployment → Options Bedrock avancées**, operators and above can change `tick-distance` (4–12), `player-idle-timeout` (nonnegative minutes), `compression-threshold` (0–65535), and `texturepack-required` (boolean), when the property is safe to edit. Values and ranges follow the [Microsoft Bedrock reference](https://learn.microsoft.com/en-us/minecraft/creator/documents/bedrockserver/server-properties?view=minecraft-bedrock-stable); verify compatibility with your exact BDS build. Duplicate, malformed, unsafe or ambiguous files are refused. An existing key can be edited, but its presence alone does not certify version support. An absent key can be added only for specifically evidenced examples: all four for [`1.20.0.20`](https://pt.minecraft.wiki/w/Server.properties) and tick distance, idle timeout, and texture-pack requirement for [`1.21.130.4`](https://qiita.com/sumiso_c0db8c/items/4bed78c63f022ed32cef); other absent keys require manual verification/configuration. These third-party examples are not a compatibility certification, and support is not extrapolated to every catalog version. Separate `simulation-distance` and `level-type` controls are not offered because their Bedrock support is ambiguous; existing lines are left untouched.

These properties apply to the **entire instance**, not just one world. Stop Bedrock first; saving does not start it, change worlds, or alter per-world pack files. On each actual change the previous `server.properties` inode is retained as `server.properties.ncraft-backup-<unique-id>` in the same server directory, with its existing ownership, permissions, ACLs and extended attributes; the new file is staged with preserved metadata. Backups are not automatically deleted: manage disk space and keep independent backups. A no-op creates none. If hard links, directory syncing, or GNU `cp` metadata preservation are unavailable, the write is refused. Do not edit the file concurrently: checks detect many changes, but cannot prevent a non-cooperating writer racing the final rename, and a process holding the old inode open could also change its hard-link backup. After a failure or interrupted write, inspect the file and backups before retrying; restore manually only while Bedrock and other writers are stopped. The backups are not a substitute for world snapshots.

### Dashboard tunnel and restart settings

**Operations → Tunnel et redémarrage quotidien** is restricted to admin/owner. It stages the tunnel provider and daily restart settings in `DATA_DIR/.ncraft-runtime-settings.json`, not in `.env`; it never stores credentials or changes `PORT`/`NCRAFT_PORT`. Restart the panel for changes to take effect. Selecting a provider does not install its client, create a tunnel, or authenticate it; follow the appropriate manual setup below. Existing host environment variables take priority over dashboard values. Each stored override is tied to a fingerprint of the corresponding `.env` value: if that value changes later, the override is suspended until revalidated or reset in the dashboard. **Utiliser .env / défaut** removes that override; existing startup migration behavior still applies to legacy Localtonet defaults. An ambiguous `.env`, vault, unsafe sidecar, or active manager/uninstall lock disables automatic edits and requires manual inspection. The dashboard never exposes secret values, and reports audit, cleanup, and readback failures separately from a completed write.

### Bedrock world packs

The **Packs** panel imports a single Bedrock resource or behavior pack and lets an admin activate it separately for each ready world. Stop Bedrock before importing or changing activation. Upload one `.mcpack`, or a `.zip`/`.mcaddon` archive containing exactly one `manifest.json`; multi-pack archives are rejected. Archives are limited to **256 MiB**, **10,000 entries**, and **1 GiB** extracted data. Path traversal, symbolic links, malformed manifests, unsupported module types, and UUID collisions are refused. Existing pack files are never overwritten.

Imported files go into the server-wide `resource_packs/ncraft-<uuid>` or `behavior_packs/ncraft-<uuid>` directory. Activation updates only that world's `world_resource_packs.json` or `world_behavior_packs.json`; disabling a pack leaves its installed files intact. UUID-based pack dependencies must be installed at the requested version and active first, and a pack used by another active pack cannot be disabled. Script API `module_name` requirements are retained in the manifest but are not checked against the BDS runtime. Viewer accounts can inspect packs; import and activation require an admin/owner session and same-origin requests.

Pack activation itself does **not** change `texturepack-required`, permissions, or other server settings; the separately confirmed advanced-properties control can change `texturepack-required` instance-wide. Check each pack's compatibility with the selected BDS build yourself before activating it; the panel validates the Bedrock manifest and dependencies but does not certify pack/runtime compatibility. Packs are global to the server installation while activation is per world.

## Access Control, Snapshots, and Operations

### Role-based access control (RBAC)

Sign in with an empty username and `PANEL_TOKEN` for the `owner` session, or create named `scrypt`-hashed accounts in **Operations** (`data/panel-users.json`, mode `0600`). Sessions use `HttpOnly`, `SameSite=Strict` cookies (`Secure` in production), bounded in memory, with WebSocket termination on logout/deletion (`4401`) or role change (`4403`).

| Capability | `viewer` | `operator` | `admin` | `owner` (`PANEL_TOKEN`) |
| --- | :---: | :---: | :---: | :---: |
| View server status, worlds, packs, metrics, RakNet UDP probe, redacted diagnostics | Yes (seeds, `adminXuids`, and setup codes redacted) | Yes | Yes | Yes |
| Start / Stop / Restart Bedrock, validate world preflight, deploy builds, import/rename worlds, edit gameplay settings | No | Yes | Yes | Yes |
| Create snapshots, link tunnels/chatbot | No | Yes | Yes | Yes |
| Export `.mcworld` worlds and download snapshots | No | No | Yes | Yes |
| Send standard Bedrock console commands over `/api/server/console` | No | Yes | Yes | Yes |
| Modify `adminXuids`, send `op` / `deop` / `allowlist` / `permission` / `reload` console commands | No | No | Yes | Yes |
| Delete worlds, restore/delete/schedule snapshots, import/toggle packs, edit recovery & monitoring, stage tunnel/restart settings, view audit log | No | No | Yes | Yes |
| Create, re-role, or revoke panel user accounts | No | No | No | Yes |

### World snapshots, crash recovery, and audit log

- **Snapshots (`data/snapshots/`):** Create `.mcworld` archives while Bedrock is stopped; online capture is limited to the configured active world with matching process/state PID. Stop Bedrock before capturing any other world, because the panel cannot independently identify the loaded world. Online snapshots issue `save hold`, poll `save query`, copy the byte lengths reported by BDS plus validated root sidecars, and attempt `save resume` in a `finally` path (delivery cannot be guaranteed after a process or host failure). Restoring requires Bedrock stopped and creates a `before-restore` snapshot first when the world exists. Scheduled snapshots are opt-in. Archives are subject to retention, not a substitute for independent restore-tested backups.
- **Crash recovery & monitoring (`data/recovery.json`, `data/monitoring.json`):** Configure bounded restart attempts and backoff after unexpected `bedrock_server` exits, optional resume-after-panel-restart, and configurable disk/CPU/RAM alert thresholds. Live 10-second CPU/RAM process metrics stay in memory and broadcast over WebSocket without rewriting `data/state.json`.
- **RakNet UDP probe & redacted diagnostics:** Test real Bedrock `Unconnected Ping` / `Unconnected Pong` responses locally (`127.0.0.1:19132`) or against the detected public tunnel endpoint, and download a selected-field JSON diagnostic bundle that omits console history and identified secrets, XUIDs, seeds and tunnel endpoints. Metrics and timestamps remain sensitive; review it before sharing.
- **Audit trail (`data/audit.json`):** Records up to 1,000 recent attributed events (`actor`, `role`, `action`, `detail`) across authentication, server lifecycle, world/pack/snapshot mutations, tunnel/chatbot setup, and console commands.

## Persistent Data and Security

Pixel Studio was removed in Phase 3F. Existing browser-local projects, including `ncraft.pixel-studio.project.v1`, and downloaded `.ncraft-pixel.json`, PNG and GIF files are not deleted or modified by the panel; the removed editor can no longer open or export them. Preserve copies before clearing browser storage or managing downloads.

Keep `DATA_DIR` and, if needed, `BEDROCK_SERVER_DIR` on persistent storage appropriate to the host. A forced host or container stop can interrupt an in-progress save; allow graceful shutdown to finish and maintain independent backups.

| Path | Purpose and lifetime |
| --- | --- |
| `.env` | Secrets and configuration, including server-side Gemini/NIM keys. Kept by the installer; regular files use mode `0600`. |
| `data/state.json` | Panel, pipeline, server lifecycle, and selected-tunnel state (address/status only). Volatile 10-second CPU/RAM metrics remain in memory. No Portwarp code, tunnel secret, AI key, Bedrock profile, or chat history. |
| `DATA_DIR/.ncraft-runtime-settings.json` | Non-secret staged provider/restart overrides and fingerprints of their corresponding `.env` values. Preserve this sidecar with other persistent state. |
| `BEDROCK_SERVER_DIR/server.properties.ncraft-backup-*` | Previous instance property files retained by the advanced-settings editor; keep or remove manually after inspection. |
| `data/panel-users.json` | Named panel accounts (`admin`, `operator`, `viewer`) with `scrypt` password hashes (`0600` atomic writes). |
| `data/audit.json` | Bounded 1,000-entry local audit trail (`0600` atomic writes); never logs passwords, tokens, or secrets. |
| `data/worlds.json` | Managed Bedrock world registry mapping friendly world names and BDS versions to isolated `worlds/` folders. |
| `data/snapshots/` | Restorable `.mcworld` snapshot archives and `index.json` retention/schedule metadata. |
| `data/recovery.json`, `data/monitoring.json`, `data/players.json` | Crash-recovery policy, 30s resource alert thresholds/history, and observed XUID roster metadata. |
| `data/bedrock-chatbot/auth/` | Private `0700`/`0600` Microsoft OAuth cache for the dedicated Bedrock account, used only after explicit approval. |
| `data/bedrock-chatbot/quota.json` | UTC day and aggregate daily quota count; no message, reply, or player identifier. |
| `~/.portwarp/` | Private Portwarp CLI profile for the current Linux user; managed only by `pwrp`, never copied to `.env` or moved by Nebula Craft. |
| `data/server.log` | Rotating Bedrock log, limited to 10 MiB with a `.1` copy. Pending writes are limited to 4 MiB and 2,000 lines to bound backlog memory; disk lines can be dropped under sustained backlog or storage errors. Check `ncraft logs` for warnings; live/recent console output is separate and is not a durable audit trail. |
| `data/panel.log`, `data/panel.pid` | `ncraft` manager log and PID. |
| `data/playit/` | Private default agent secret file; an existing Playit configuration at `~/.local/share/playit/secret.toml` may also be reused. |
| `data/versions.json` | Manually maintained catalog; never replaced by `.env` or a Deploy operation. |
| `data/runtime/` | Local OpenSSL 1.1 dependencies for older BDS versions; ignored by Git. |
| `bedrock/server/` | Persistent server binary, worlds, global resource/behavior packs, and Bedrock configuration; Deploy updates it without deleting custom packs. Per-world `world_resource_packs.json` and `world_behavior_packs.json` files store pack activation. |

## Development and Validation

```bash
npm ci
npm run lint
npm test
npm run build
npm start
```

Repository `.npmrc` sets `ignore-scripts=true` so optional native lifecycle scripts (`raknet-native`) are never executed during `npm ci` or `npm install`.

### Dependency security and overrides

The 2026-10-31 full and `--omit=dev` npm audits report **one high-severity vulnerable package, `tar@7.5.24`**, with multiple extraction traversal and denial-of-service advisories (for example [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) and [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f)). It is present through `bedrock-protocol → raknet-native → cmake-js`; normal installs skip the native build scripts and the chatbot explicitly uses the separate prebuilt `raknet-node` backend. Do not enable those scripts or use this `tar` to extract untrusted archives. A manually invoked native build or changed backend changes this exposure. Re-run `npm audit` and `npm audit --omit=dev` as advisories evolve; this is not a clean audit. The fixed `tar` 8 line requires Node 22+, and the current `cmake-js` 9 line also excludes supported Node 20, so neither is forced onto Node 20.

The lockfile upgrades directly used `ws` and removes the previously reported critical `tar` 4 and vulnerable `axios`/`unzipper` build-tool chains. Scoped overrides select `cmake-js@8.0.1` and `uuid@11.1.1` across the older upstream-declared major ranges. These are not upstream compatibility guarantees: the unused native addon is not compiled in CI, and a live Microsoft login has not been tested. Offline tests exercise the build tool's benign, checksum-verified extraction, MSAL's UUID v4 interfaces, Prismarine's live-flow cache/device/refresh handling, and the chatbot's RakNet loopback. Reassess the overrides when upstream provides compatible fixes; do not use `npm audit fix --force` as a substitute for compatibility review.

`data/versions.json` is a manually maintained catalog of **160 stable builds**, from BDS `1.6.1.0` through `1.21.131.1` (client versions strictly below `1.21.132`), including `1.19.50.02`. URLs use the official Minecraft HTTPS format, though historical archives may become unavailable. During Deploy, the backend rejects unapproved hosts, checks the response, size, and ZIP format, then extracts without zip-slip or symbolic links. An unavailable URL fails before stopping a running server; the catalog is not automatically trimmed.

The automated suite (`tests/*.test.ts`) covers strict RBAC and role-based redaction across REST and WebSocket channels, immediate WebSocket session revocation, online/offline `.mcworld` snapshots with pack-binding sidecars, bounded crash recovery, non-destructive startup and deploy, conditional ELF/OpenSSL 1.1 runtime verification, global-pack refresh and per-world pack activation, simulated Portwarp/Localtonet/Playit runners, private OAuth caching, chatbot AI quota/memory and provider fallback, child-process environment filtering, offline RakNet 11 round trips, and React panel UI views. These tests do not replace testing against the official BDS `1.21.130.x` binary, a Microsoft flow approved by an operator, real tunnel clients, live BDS archives, or Ubuntu download/signature verification in the target environment.

The GitHub Actions workflow runs TypeScript typechecking, tests, and a production build on Ubuntu with Node.js 20 and 22. The native `raknet-native` addon is intentionally not built or exercised by CI; the chatbot uses the prebuilt `raknet-node` binding.

## Project Links

- [Architecture & security reference](docs/ARCHITECTURE.md)
- [Nebula Craft brand guidelines](docs/branding/nebula-craft-guidelines.md)
- [Install script](scripts/install.sh)
- [CI workflow](https://github.com/JCVERSA/n-craft/actions/workflows/ci.yml)
- [Report a bug or request a feature](https://github.com/JCVERSA/n-craft/issues)

No `LICENSE` file is currently included in this repository, so no license badge is shown.
