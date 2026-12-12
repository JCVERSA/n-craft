#!/usr/bin/env bash
# Nebula Craft — install/runtime manager for the existing Bedrock container.
set -uo pipefail

SELF="${BASH_SOURCE[0]}"
while [[ -L "$SELF" ]]; do
  SELF_DIR="$(cd -P "$(dirname "$SELF")" >/dev/null 2>&1 && pwd)"
  TARGET="$(readlink "$SELF")"
  if [[ "$TARGET" = /* ]]; then SELF="$TARGET"; else SELF="$SELF_DIR/$TARGET"; fi
done
APP_DIR="$(cd -P "$(dirname "$SELF")" >/dev/null 2>&1 && pwd)"
if [[ -n "${HOME:-}" && -d "$HOME/.local/bin" ]]; then PATH="$HOME/.local/bin:$PATH"; fi
export PATH
ENV_FILE="$APP_DIR/.env"
ENV_HELPER="$APP_DIR/scripts/env-manager.mjs"
PORT_HELPER="$APP_DIR/scripts/panel-port.mjs"
UPDATE_BRANCH="${NCRAFT_BRANCH:-arena/d39673a7-n-craft}"
PID_FILE=""
LOG_FILE=""
PANEL_DATA_DIR=""
PANEL_PID=""
PANEL_PORT=""
PANEL_PORT_SOURCE=""
LEGACY_PORT=0
PANEL_TOKEN_VALID=0
PANEL_CONFIG_UNSAFE=0
DEFERRED_PROVIDER="-"
CONFIG_FINGERPRINT=""
PID_BLOCKED=0
PID_STALE=""
LIFECYCLE_LOCK=""
MANAGER_LOCK=""

if [[ -t 1 ]]; then
  C_GREEN=$'\033[1;32m'; C_RED=$'\033[1;31m'; C_YELLOW=$'\033[1;33m'; C_CYAN=$'\033[1;36m'; C_RESET=$'\033[0m'
else
  C_GREEN=""; C_RED=""; C_YELLOW=""; C_CYAN=""; C_RESET=""
fi
ok() { printf '%sOK%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn() { printf '%s⚠%s %s\n' "$C_YELLOW" "$C_RESET" "$*"; }
info() { printf '%sINFO%s %s\n' "$C_CYAN" "$C_RESET" "$*"; }
fail() { printf '%sERREUR:%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; return 1; }
step() { printf '\n%s==> %s%s\n' "$C_CYAN" "$*" "$C_RESET"; }

read_env() {
  [[ -f "$ENV_FILE" && -f "$ENV_HELPER" ]] || return 0
  node "$ENV_HELPER" get "$1" --reveal 2>/dev/null || true
}

is_executable_setting() {
  local setting="$1"
  [[ -n "$setting" ]] || return 1
  if [[ "$setting" == */* ]]; then
    if [[ "$setting" == /* ]]; then [[ -x "$setting" ]]; else [[ -x "$APP_DIR/$setting" ]]; fi
  else
    command -v "$setting" >/dev/null 2>&1
  fi
}

has_openpgp_module() {
  (cd "$APP_DIR" && node --input-type=module -e 'await import("openpgp")') >/dev/null 2>&1
}

has_raknet_node_module() {
  (cd "$APP_DIR" && node -e 'require("raknet-node")') >/dev/null 2>&1
}

ensure_system_command() {
  local binary="$1" package="$2" hint="$3"
  command -v "$binary" >/dev/null 2>&1 && return 0
  if [[ "$EUID" -ne 0 ]] || ! command -v apt-get >/dev/null 2>&1; then
    fail "$hint"
    return 1
  fi
  step "Installation automatique du prérequis $binary ($package)"
  if ! DEBIAN_FRONTEND=noninteractive apt-get update ||
    ! DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$package"; then
    fail "Impossible d’installer $package automatiquement ; aucune donnée Bedrock n’a été modifiée."
    return 1
  fi
  command -v "$binary" >/dev/null 2>&1 || { fail "$binary reste introuvable après l’installation de $package."; return 1; }
  ok "$binary installé et prêt."
}

# Resolve DATA_DIR exactly as the Node server does, without changing the
# inherited DATA_DIR or the host's generic PORT.
load_runtime_paths() {
  [[ -f "$PORT_HELPER" ]] || { fail 'Vérifications du panneau absentes ; installation incomplète.'; return 1; }
  local resolved
  resolved="$(node "$PORT_HELPER" data-dir)" || { fail 'Impossible de déterminer DATA_DIR sans risque.'; return 1; }
  [[ -n "$resolved" ]] || { fail 'DATA_DIR invalide.'; return 1; }
  PANEL_DATA_DIR="$resolved"
  PID_FILE="$PANEL_DATA_DIR/panel.pid"
  LOG_FILE="$PANEL_DATA_DIR/panel.log"
}

load_panel_config() {
  [[ -f "$PORT_HELPER" ]] || { fail 'Vérifications du panneau absentes ; installation incomplète.'; return 1; }
  local details
  details="$(node "$PORT_HELPER" inspect)" || { fail 'Impossible de résoudre NCRAFT_PORT ; vérifie la configuration.'; return 1; }
  IFS=' ' read -r PANEL_PORT PANEL_PORT_SOURCE LEGACY_PORT PANEL_TOKEN_VALID PANEL_CONFIG_UNSAFE DEFERRED_PROVIDER CONFIG_FINGERPRINT <<< "$details"
  if [[ ! "$PANEL_PORT" =~ ^[0-9]+$ || ! "$LEGACY_PORT" =~ ^[0-9]+$ || ! "$PANEL_TOKEN_VALID" =~ ^[01]$ ||
        ! "$PANEL_CONFIG_UNSAFE" =~ ^[01]$ || ! "$CONFIG_FINGERPRINT" =~ ^[0-9a-f]{64}$ ]]; then
    fail 'Résultat de vérification de configuration invalide.'
    return 1
  fi
}

require_repo() {
  [[ -d "$APP_DIR/.git" ]] || { fail "Le gestionnaire doit être exécuté depuis un clone Git de n-craft ($APP_DIR)."; return 1; }
  [[ -f "$APP_DIR/package.json" && -f "$ENV_HELPER" ]] || { fail "Fichiers de l’application ou du gestionnaire .env manquants."; return 1; }
  command -v node >/dev/null 2>&1 || { fail "Node.js est introuvable."; return 1; }
  [[ ! -e "$APP_DIR/.ncraft-uninstall.lock" && ! -L "$APP_DIR/.ncraft-uninstall.lock" ]] || {
    fail 'Une désinstallation est en cours ou son verrou doit être inspecté manuellement.'; return 1;
  }
}

read_memory_limit_mb() {
  local value=""
  if [[ -r /sys/fs/cgroup/memory.max ]]; then
    value="$(cat /sys/fs/cgroup/memory.max 2>/dev/null)"
    [[ "$value" == max ]] && value=""
  elif [[ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]]; then
    value="$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null)"
  fi
  if [[ "$value" =~ ^[0-9]+$ ]] && (( value > 0 && value < 1152921504606846976 )); then
    echo $((value / 1048576))
  fi
}

# A PID is considered ours only when its executable, cwd and exact server
# entry point match this checkout. Never signal a process on port evidence alone.
panel_pid_is_running() {
  node "$PORT_HELPER" is-panel "$1" >/dev/null 2>&1
}

pid_is_zombie() {
  grep -qE '^State:[[:space:]]+Z' "/proc/$1/status" 2>/dev/null
}

get_panel_pid() {
  local pid=""
  PANEL_PID=""; PID_BLOCKED=0; PID_STALE=""
  if [[ -L "$PID_FILE" || ( -e "$PID_FILE" && ! -f "$PID_FILE" ) ]]; then PID_BLOCKED=1; return 1; fi
  if [[ -f "$PID_FILE" ]]; then
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ ! "$pid" =~ ^[1-9][0-9]*$ ]]; then PID_BLOCKED=1; return 1; fi
    if panel_pid_is_running "$pid"; then PANEL_PID="$pid"; return 0; fi
    # An inaccessible or unrelated live PID must never be removed or signalled.
    if [[ -d "/proc/$pid" ]] && ! pid_is_zombie "$pid"; then PID_BLOCKED=1; return 1; fi
    PID_STALE="$pid"
  fi
  return 1
}

remove_stale_pid() {
  [[ -n "$PID_STALE" ]] || return 0
  if [[ -L "$PID_FILE" || ! -f "$PID_FILE" || "$(cat "$PID_FILE" 2>/dev/null || true)" != "$PID_STALE" ]] ||
    { [[ -d "/proc/$PID_STALE" ]] && ! pid_is_zombie "$PID_STALE"; }; then
    fail 'Le fichier PID a changé ; aucune action automatique.'
    return 1
  fi
  rm -f -- "$PID_FILE" || { fail 'Impossible de retirer le fichier PID périmé.'; return 1; }
  PID_STALE=""
}

other_panel_exists() {
  local found
  found="$(node "$PORT_HELPER" find)" || { fail 'Impossible de vérifier les processus du panneau.'; return 2; }
  [[ -n "$found" ]]
}

panel_healthy() {
  node "$PORT_HELPER" health "$1" "$PANEL_PORT" >/dev/null 2>&1
}

wait_for_panel() {
  local pid="$1" seconds="$2" deadline
  deadline=$((SECONDS + seconds))
  while (( SECONDS < deadline )); do
    if [[ ! -d "/proc/$pid" ]] || pid_is_zombie "$pid"; then return 2; fi
    if panel_pid_is_running "$pid" && panel_healthy "$pid"; then return 0; fi
    sleep 1
  done
  return 1
}

release_lifecycle_lock() {
  if [[ -n "$LIFECYCLE_LOCK" ]]; then
    rmdir -- "$LIFECYCLE_LOCK" 2>/dev/null || warn 'Verrou de démarrage non retiré ; inspecte le répertoire de données.'
    LIFECYCLE_LOCK=""
  fi
}

release_manager_lock() {
  if [[ -n "$MANAGER_LOCK" ]]; then
    rmdir -- "$MANAGER_LOCK" 2>/dev/null || warn 'Verrou du gestionnaire non retiré ; inspecte le clone.'
    MANAGER_LOCK=""
  fi
}

release_operation_locks() {
  release_lifecycle_lock
  release_manager_lock
}

# setup, update and env can write for longer than a lifecycle operation. The
# two-way handshake prevents an uninstall starting between their check and use.
with_manager_lock() {
  [[ ! -e "$APP_DIR/.ncraft-uninstall.lock" && ! -L "$APP_DIR/.ncraft-uninstall.lock" ]] || {
    fail 'Désinstallation en cours ; opération du gestionnaire refusée.'; return 1;
  }
  local result
  if ! (umask 077; mkdir -- "$APP_DIR/.ncraft-manager.lock") 2>/dev/null; then
    fail 'Une autre opération du gestionnaire est en cours (ou son verrou existe encore).'
    return 1
  fi
  MANAGER_LOCK="$APP_DIR/.ncraft-manager.lock"
  trap release_operation_locks EXIT
  if [[ -e "$APP_DIR/.ncraft-uninstall.lock" || -L "$APP_DIR/.ncraft-uninstall.lock" ]]; then
    release_operation_locks
    trap - EXIT
    fail 'Désinstallation en cours ; opération du gestionnaire refusée.'
    return 1
  fi
  "$@"; result=$?
  release_operation_locks
  trap - EXIT
  return "$result"
}

with_lifecycle_lock() {
  [[ ! -e "$APP_DIR/.ncraft-uninstall.lock" && ! -L "$APP_DIR/.ncraft-uninstall.lock" ]] || {
    fail 'Désinstallation en cours ; opération du panneau refusée.'; return 1;
  }
  mkdir -p -- "$PANEL_DATA_DIR" || { fail 'Impossible de créer DATA_DIR.'; return 1; }
  local lock="$PANEL_DATA_DIR/.panel-lifecycle.lock" result
  if ! (umask 077; mkdir -- "$lock") 2>/dev/null; then
    fail 'Une autre opération du panneau est en cours (ou le verrou existe encore) ; aucune action automatique.'
    return 1
  fi
  LIFECYCLE_LOCK="$lock"
  trap release_operation_locks EXIT
  if [[ -e "$APP_DIR/.ncraft-uninstall.lock" || -L "$APP_DIR/.ncraft-uninstall.lock" ]]; then
    release_lifecycle_lock
    if [[ -n "$MANAGER_LOCK" ]]; then trap release_operation_locks EXIT; else trap - EXIT; fi
    fail 'Désinstallation en cours ; opération du panneau refusée.'
    return 1
  fi
  "$@"; result=$?
  release_lifecycle_lock
  if [[ -n "$MANAGER_LOCK" ]]; then trap release_operation_locks EXIT; else trap - EXIT; fi
  return "$result"
}

require_tty() {
  [[ -r /dev/tty && -w /dev/tty ]]
}

# The interactive .env manager lives in scripts/env-wizard.mjs: one central
# metadata table (scripts/env-schema.mjs) instead of parallel Bash arrays, so a
# key can no longer be rendered without its description.
cmd_env_menu() {
  require_repo || return 1
  require_tty || { fail 'Le menu env interactif exige un terminal. Utilise ncraft env list/get/set/add/reset/unset/validate.'; return 1; }
  node "$ENV_HELPER" menu
}

cmd_env() {
  require_repo || return 1
  local sub="${1:-menu}"
  shift || true
  case "$sub" in
    menu) cmd_env_menu ;;
    list|get|unset|help|--help|-h|validate|status|import|paths|add|reset|migrate-tunnel-provider-default)
      node "$ENV_HELPER" "$sub" "$@" ;;
    set)
      # Secrets are typed at a masked prompt; they never reach argv or history.
      if [[ "${1:-}" =~ ^(PANEL_TOKEN|GEMINI_API_KEY|NVIDIA_NIM_API_KEY|LOCALTONET_AUTH_TOKEN|LOCALTONET_API_KEY)$ ]]; then
        local secret_value secret_name="${1:-}"
        [[ $# -eq 1 ]] || { fail "Ne passe pas $secret_name en argument; saisis-le au prompt masqué."; return 1; }
        require_tty || { fail "Utilise un terminal pour saisir $secret_name sans l’exposer dans l’historique."; return 1; }
        printf 'Nouvelle valeur pour %s (saisie masquée) : ' "$secret_name" > /dev/tty
        IFS= read -r -s secret_value < /dev/tty || return 1
        printf '\n' > /dev/tty
        if [[ -z "$secret_value" ]]; then warn 'Valeur vide : aucun changement (une valeur vide ne supprime jamais une variable).'; return 1; fi
        printf '%s' "$secret_value" | node "$ENV_HELPER" set-stdin "$secret_name"
        secret_value=""
      else
        node "$ENV_HELPER" set "$@"
      fi
      ;;
    edit)
      node "$ENV_HELPER" init >/dev/null || return 1
      "${EDITOR:-vi}" "$ENV_FILE"
      if [[ ! -L "$ENV_FILE" ]]; then chmod 600 "$ENV_FILE" 2>/dev/null || true; fi
      ;;
    *) fail "Sous-commande env inconnue : $sub (utilise ncraft env help)." ;;
  esac
}

cmd_setup() {
  require_repo || return 1
  local no_prompt=0 env_preexisted=0 node_version memory_mb playit_daemon playit_cli localtonet_bin tunnel_provider
  for arg in "$@"; do [[ "$arg" == --no-prompt ]] && no_prompt=1; done
  [[ -f "$ENV_FILE" ]] && env_preexisted=1
  node_version="$(node -p 'process.versions.node' 2>/dev/null || true)"
  [[ -n "$node_version" ]] || { fail 'Node.js ne peut pas être exécuté.'; return 1; }
  if ! node -e 'const [a,b,c]=process.versions.node.split(".").map(Number); process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)'; then
    fail "Node.js $node_version détecté ; n-craft exige 20.19+ ou 22.12+ (Node 22 recommandé)."
    return 1
  fi
  command -v npm >/dev/null 2>&1 || { fail 'npm est introuvable.'; return 1; }
  ensure_system_command dpkg-deb dpkg 'dpkg-deb est requis pour extraire, dans DATA_DIR uniquement, le paquet OpenSSL local vérifié.' || return 1
  ensure_system_command ldd libc-bin 'ldd est requis pour vérifier les dépendances ELF de Bedrock.' || return 1
  node "$ENV_HELPER" init || return 1
  node "$ENV_HELPER" migrate-tunnel-provider-default >/dev/null || warn 'Migration du fournisseur .env impossible ; vérifie les permissions de .env.'
  if [[ -n "${HOME:-}" && -d "$HOME/.local/bin" ]]; then PATH="$HOME/.local/bin:$PATH"; export PATH; fi
  if ! bash "$APP_DIR/scripts/install-portwarp.sh"; then
    warn 'CLI Portwarp non installé automatiquement ; le tunnel restera indisponible jusqu’à l’installation vérifiée de pwrp.'
  fi
  if [[ -n "${HOME:-}" && -d "$HOME/.local/bin" ]]; then PATH="$HOME/.local/bin:$PATH"; export PATH; fi
  if [[ ! -L "$ENV_FILE" ]]; then chmod 600 "$ENV_FILE" 2>/dev/null || true; fi
  memory_mb="$(read_memory_limit_mb || true)"
  if [[ -n "$memory_mb" ]] && (( memory_mb < 4096 )); then
    warn "Conteneur limité à ${memory_mb} Mio ; le build et Bedrock partagent cette mémoire. Un OOM reste possible, l’installation continue."
  fi
  step 'Installation reproductible des dépendances (npm ci --ignore-scripts)'
  (cd "$APP_DIR" && npm ci --no-audit --no-fund --ignore-scripts) || { fail 'npm ci a échoué ; aucune donnée Bedrock n’a été supprimée.'; return 1; }
  step 'Vérification du vérificateur de signature Ubuntu (OpenPGP.js)'
  if has_openpgp_module; then
    ok 'OpenPGP.js est installé ; gpgv système n’est pas requis.'
  else
    fail 'OpenPGP.js est absent après npm ci ; vérifie le réseau npm et relance ncraft setup.'
    return 1
  fi
  step 'Vérification du binding RakNet précompilé'
  if has_raknet_node_module; then
    ok 'raknet-node est chargeable ; aucun script de compilation native n’a été exécuté.'
  else
    fail 'Le binding raknet-node est absent ou incompatible ; le chatbot Bedrock resterait inutilisable.'
    return 1
  fi
  step 'Build du panneau'
  (cd "$APP_DIR" && npm run build) || { fail 'Build échoué ; aucune donnée Bedrock n’a été supprimée.'; return 1; }
  [[ -f "$APP_DIR/build/server.js" && -f "$APP_DIR/dist/index.html" ]] || { fail 'Fichiers de build attendus absents.'; return 1; }
  ok 'Dépendances et build prêts.'
  tunnel_provider="${TUNNEL_PROVIDER:-$(read_env TUNNEL_PROVIDER)}"; tunnel_provider="${tunnel_provider:-portwarp}"
  tunnel_provider="${tunnel_provider,,}"
  case "$tunnel_provider" in portwarp|localtonet|playit) ;; *) tunnel_provider=portwarp ;; esac
  if [[ "$tunnel_provider" == portwarp ]]; then
    local portwarp_bin portwarp_name
    portwarp_bin="${PORTWARP_BIN:-$(read_env PORTWARP_BIN)}"; portwarp_bin="${portwarp_bin:-pwrp}"
    portwarp_name="${PORTWARP_TUNNEL_NAME:-$(read_env PORTWARP_TUNNEL_NAME)}"; portwarp_name="${portwarp_name:-Minecraft Bedrock}"
    if ! is_executable_setting "$portwarp_bin"; then warn "$portwarp_bin absent ; lier le compte et connecter « $portwarp_name » sera impossible."; fi
    info 'Aucun code Portwarp ni jeton de compte ne doit être ajouté à .env ; l’autorisation se fait dans le dashboard.'
  elif [[ "$tunnel_provider" == playit ]]; then
    playit_daemon="${PLAYIT_BIN:-$(read_env PLAYIT_BIN)}"; playit_daemon="${playit_daemon:-playitd}"
    playit_cli="${PLAYIT_CLI_BIN:-$(read_env PLAYIT_CLI_BIN)}"; playit_cli="${playit_cli:-playit}"
    if ! is_executable_setting "$playit_daemon"; then warn "$playit_daemon absent ; le daemon Playit ne démarrera pas."; fi
    if ! is_executable_setting "$playit_cli"; then warn "$playit_cli absent ; le dashboard ne pourra pas générer le claim."; fi
  else
    localtonet_bin="${LOCALTONET_BIN:-$(read_env LOCALTONET_BIN)}"; localtonet_bin="${localtonet_bin:-localtonet}"
    if ! is_executable_setting "$localtonet_bin"; then warn "$localtonet_bin absent ; installe le client Localtonet Linux officiel avec support headless pour le tunnel facultatif."; fi
    [[ -n "${LOCALTONET_AUTH_TOKEN:-$(read_env LOCALTONET_AUTH_TOKEN)}" ]] || warn 'LOCALTONET_AUTH_TOKEN absent ; le client Localtonet ne pourra pas s’authentifier.'
    [[ -n "${LOCALTONET_API_KEY:-$(read_env LOCALTONET_API_KEY)}" ]] || warn 'LOCALTONET_API_KEY absente ; l’adresse publique ne pourra pas être détectée.'
  fi
  if (( env_preexisted == 0 && no_prompt == 0 )) && require_tty; then
    printf 'Ouvrir maintenant le menu ncraft env ? [Y/n] ' > /dev/tty
    local answer
    IFS= read -r answer < /dev/tty || answer='n'
    case "$answer" in n|N|no|NO) ;; *) cmd_env_menu ;; esac
  fi
}

prepare_start() {
  require_repo || return 1
  [[ -f "$APP_DIR/build/server.js" && -f "$APP_DIR/dist/index.html" ]] || { fail 'Build absent ; lance ncraft setup.'; return 1; }
  [[ -d "$APP_DIR/node_modules" ]] || { fail 'Dépendances npm absentes ; lance ncraft setup.'; return 1; }
  [[ -f "$ENV_FILE" ]] || { fail '.env absent ; lance ncraft setup puis ncraft env.'; return 1; }
  load_runtime_paths || return 1
  load_panel_config || return 1
  (( PANEL_TOKEN_VALID == 1 )) || { fail 'PANEL_TOKEN absent ou trop court ; configure-le avec ncraft env.'; return 1; }
}

start_locked() {
  local recovery=0 probe_result bind_result found_result old_umask pid_fd server_pid wait_result backup
  local expected_config="$CONFIG_FINGERPRINT" expected_dir="$PANEL_DATA_DIR" failure_detail
  load_runtime_paths || return 1
  [[ "$PANEL_DATA_DIR" == "$expected_dir" ]] || { fail 'DATA_DIR a changé ; démarrage annulé sans modification.'; return 1; }
  load_panel_config || return 1
  if [[ "$CONFIG_FINGERPRINT" != "$expected_config" ]] || (( PANEL_TOKEN_VALID != 1 )); then
    fail 'La configuration a changé ; démarrage annulé sans modification.'
    return 1
  fi
  if get_panel_pid; then
    if panel_healthy "$PANEL_PID"; then
      ok "Le panneau est déjà actif et sain sur le port $PANEL_PORT (PID $PANEL_PID)."
      return 0
    fi
    fail "Un panneau géré (PID $PANEL_PID) existe mais n’est pas sain sur le port $PANEL_PORT ; aucun processus n’a été arrêté."
    return 1
  fi
  if (( PID_BLOCKED )); then
    fail 'Le fichier PID désigne un processus non vérifié ou est invalide ; aucun processus n’a été arrêté.'
    return 1
  fi
  other_panel_exists; found_result=$?
  if (( found_result == 0 )); then fail 'Un panneau de ce clone existe sans PID géré ; démarrage concurrent refusé.'; return 1; fi
  (( found_result == 1 )) || return 1

  if (( LEGACY_PORT > 0 )); then
    node "$PORT_HELPER" legacy >/dev/null 2>&1; probe_result=$?
    if (( probe_result == 0 )); then
      recovery=1
      warn "Conflit de l’ancien choix détecté : PORT=$LEGACY_PORT est occupé, sans preuve d’un échec précédent. PORT et son service restent inchangés."
    elif (( probe_result != 1 )); then
      warn 'Contrôle du port historique indéterminé : aucune récupération automatique ne sera effectuée.'
    fi
  fi

  node "$PORT_HELPER" bind "$PANEL_PORT" >/dev/null 2>&1; bind_result=$?
  if (( bind_result != 0 )); then
    if (( bind_result == 1 )); then
      if (( recovery )); then
        fail "Récupération impossible : le port $PANEL_PORT est occupé ; .env inchangé et aucun service arrêté."
      else
        fail "Le port $PANEL_PORT est occupé sans PID ncraft vérifié ; aucun service n’a été arrêté."
      fi
    else
      fail "Impossible de vérifier la disponibilité du port $PANEL_PORT ; aucune modification de .env."
    fi
    return 1
  fi

  if (( recovery )); then
    if (( PANEL_CONFIG_UNSAFE )); then
      fail 'Récupération refusée : configuration invalide ou syntaxe .env ambiguë ; vérifie les paramètres. .env inchangé.'
      return 1
    fi
    if ! printf '%s\n' "$CONFIG_FINGERPRINT" | node "$PORT_HELPER" preflight; then
      fail 'Récupération refusée après le conflit historique ; vérifie la configuration, les dépendances et les permissions. .env inchangé.'
      return 1
    fi
    info 'Une seule tentative de récupération sur 3000 ; sauvegarde et ajout seulement après une santé vérifiée.'
  fi

  # Do not override an explicit port or data path added while preflight ran.
  load_runtime_paths || return 1
  [[ "$PANEL_DATA_DIR" == "$expected_dir" ]] || { fail 'DATA_DIR a changé ; démarrage annulé.'; return 1; }
  load_panel_config || return 1
  [[ "$CONFIG_FINGERPRINT" == "$expected_config" ]] || { fail '.env a changé ; démarrage annulé.'; return 1; }
  remove_stale_pid || return 1
  if [[ -L "$LOG_FILE" || ( -e "$LOG_FILE" && ! -f "$LOG_FILE" ) ]]; then
    fail 'Le fichier de log du panneau n’est pas un fichier régulier ; démarrage refusé.'
    return 1
  fi
  old_umask="$(umask)"
  umask 077
  set -o noclobber
  if ! { exec {pid_fd}>"$PID_FILE"; } 2>/dev/null; then
    set +o noclobber; umask "$old_umask"
    fail 'Impossible de créer le fichier PID sans écraser un fichier existant.'
    return 1
  fi
  set +o noclobber
  umask "$old_umask"
  step "Démarrage du panneau sur le port $PANEL_PORT"
  (
    cd "$APP_DIR" || exit 1
    # PORT is inherited untouched; only the dedicated panel setting is passed.
    export NCRAFT_PORT="$PANEL_PORT" NODE_ENV=production
    # Do not let the separate legacy tunnel migration rewrite .env during a
    # managed start; the effective provider is what that migration would choose.
    if [[ "$DEFERRED_PROVIDER" != '-' ]]; then
      # A private pipe identifies this value as manager-generated. A regular
      # inherited TUNNEL_PROVIDER (even with an unrelated marker) remains a
      # host override in the panel. The process still sees the same effective
      # TUNNEL_PROVIDER as prior managed starts.
      exec {deferred_fd}< <(printf '%s' "$DEFERRED_PROVIDER") || exit 1
      deferred_writer=$!
      wait "$deferred_writer" || exit 1
      export TUNNEL_PROVIDER="$DEFERRED_PROVIDER" NCRAFT_MANAGED_DEFERRED_FD="$deferred_fd"
    else
      unset NCRAFT_MANAGED_DEFERRED_FD
    fi
    umask 077
    nohup node build/server.js >>"$LOG_FILE" 2>&1 </dev/null {pid_fd}>&- &
    server_pid=$!
    if [[ "$DEFERRED_PROVIDER" != '-' ]]; then exec {deferred_fd}<&-; fi
    if ! printf '%s\n' "$server_pid" >&"$pid_fd"; then
      if panel_pid_is_running "$server_pid"; then kill -TERM "$server_pid" 2>/dev/null || true; fi
      exit 1
    fi
  )
  local launch_result=$?
  exec {pid_fd}>&-
  if (( launch_result != 0 )); then
    fail 'Impossible de créer le processus ou son fichier PID ; vérifie les logs en privé.'
    return 1
  fi
  PANEL_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  [[ "$PANEL_PID" =~ ^[1-9][0-9]*$ ]] || { fail 'PID du panneau indisponible ; aucune nouvelle tentative.'; return 1; }
  wait_for_panel "$PANEL_PID" 30; wait_result=$?
  if (( wait_result != 0 )); then
    if panel_pid_is_running "$PANEL_PID"; then
      warn 'Le processus reste actif mais sa santé ou son identité ne sont pas vérifiées ; aucun arrêt forcé.'
    elif [[ ! -d "/proc/$PANEL_PID" ]] || pid_is_zombie "$PANEL_PID"; then
      PID_STALE="$PANEL_PID"
      remove_stale_pid || true
    fi
    if (( wait_result == 2 )); then failure_detail='le processus s’est terminé avant une santé vérifiée';
    else failure_detail='la santé ou l’identité ne sont pas vérifiées dans le délai'; fi
    if (( recovery )); then
      fail "La tentative unique de récupération a échoué après le conflit historique : $failure_detail ; .env inchangé. Consulte les logs en privé."
    else
      fail "Démarrage échoué : $failure_detail ; aucune nouvelle tentative. Consulte les logs en privé."
    fi
    return 1
  fi

  if (( recovery )); then
    if ! backup="$(printf '%s\n' "$CONFIG_FINGERPRINT" | node "$PORT_HELPER" recover "$PANEL_PID")"; then
      fail 'Le panneau a démarré mais la récupération après le conflit historique n’a pas pu être enregistrée ; il reste actif. Vérifie .env et les sauvegardes privées.'
      return 1
    fi
    ok "Récupération du port enregistrée : NCRAFT_PORT=3000 (sauvegarde privée $backup)."
  fi
  ok "Dashboard disponible sur le port $PANEL_PORT (PID $PANEL_PID). Bedrock se lance depuis le dashboard."
}

cmd_start() {
  prepare_start || return 1
  with_lifecycle_lock start_locked
}

stop_locked() {
  if ! get_panel_pid; then
    if (( PID_BLOCKED )); then
      fail 'Le fichier PID désigne un processus non vérifié ou est invalide ; aucun processus n’a été arrêté.'
      return 1
    fi
    local found_result bind_result
    other_panel_exists; found_result=$?
    if (( found_result == 0 )); then fail 'Un panneau de ce clone existe sans PID géré ; aucun processus n’a été arrêté.'; return 1; fi
    (( found_result == 1 )) || return 1
    load_panel_config || return 1
    node "$PORT_HELPER" bind "$PANEL_PORT" >/dev/null 2>&1; bind_result=$?
    if (( bind_result == 1 )); then
      fail "Le port $PANEL_PORT est occupé sans PID ncraft vérifié ; aucun processus n’a été arrêté."
      return 1
    elif (( bind_result != 0 )); then
      fail 'Impossible de vérifier le port du panneau ; aucun processus n’a été arrêté.'
      return 1
    fi
    remove_stale_pid || return 1
    info 'Le panneau est déjà arrêté.'
    return 0
  fi
  local pid="$PANEL_PID" deadline=$((SECONDS + 35))
  step "Arrêt gracieux du panneau et de ses processus enfants (PID $pid)"
  if ! panel_pid_is_running "$pid" || ! kill -TERM "$pid" 2>/dev/null; then
    fail 'Identité du panneau modifiée ou arrêt impossible ; aucun autre processus n’a été signalé.'
    return 1
  fi
  while panel_pid_is_running "$pid" && (( SECONDS < deadline )); do sleep 1; done
  if [[ -d "/proc/$pid" ]] && ! pid_is_zombie "$pid"; then
    fail 'Le panneau ne s’est pas arrêté ou son identité a changé ; aucun arrêt forcé. Vérifie les logs en privé.'
    return 1
  fi
  PID_STALE="$pid"
  remove_stale_pid || return 1
  ok 'Panneau arrêté ; le serveur Bedrock a reçu son arrêt gracieux.'
}

cmd_stop() {
  require_repo || return 1
  if [[ "${1:-}" == --force ]]; then
    fail 'Arrêt forcé refusé par sécurité pour éviter d’abandonner Bedrock ; inspecte les logs et le processus avant toute action manuelle.'
    return 1
  fi
  load_runtime_paths || return 1
  with_lifecycle_lock stop_locked
}

restart_locked() {
  if get_panel_pid; then
    stop_locked || return 1
  elif (( PID_BLOCKED )); then
    fail 'PID non vérifié ; redémarrage refusé sans arrêter de processus.'
    return 1
  fi
  start_locked
}

cmd_restart() {
  # Validate before stopping an otherwise healthy panel.
  prepare_start || return 1
  with_lifecycle_lock restart_locked
}

cmd_status() {
  require_repo || return 1
  load_runtime_paths || return 1
  load_panel_config || return 1
  local memory_mb bind_result
  printf 'Port résolu : %s (source : %s ; NCRAFT_PORT explicite, sinon 3000 ; PORT ignoré)\n' "$PANEL_PORT" "$PANEL_PORT_SOURCE"
  if get_panel_pid; then
    if panel_healthy "$PANEL_PID"; then
      ok "Panel actif (PID $PANEL_PID, port $PANEL_PORT) ; health API et identité vérifiées."
    else
      warn "Processus géré (PID $PANEL_PID), mais identité du port ou health API non vérifiée."
    fi
  elif (( PID_BLOCKED )); then
    warn 'Fichier PID invalide ou processus non vérifié ; aucun processus ne sera arrêté automatiquement.'
  else
    node "$PORT_HELPER" bind "$PANEL_PORT" >/dev/null 2>&1; bind_result=$?
    if (( bind_result == 1 )); then warn "Port $PANEL_PORT occupé sans PID ncraft vérifié.";
    elif (( bind_result != 0 )); then warn 'Disponibilité du port indéterminée.';
    else warn 'Panel arrêté.'; fi
  fi
  memory_mb="$(read_memory_limit_mb || true)"
  if [[ -n "$memory_mb" ]]; then
    printf 'Limite mémoire du conteneur : %s Mio\n' "$memory_mb"
    (( memory_mb < 4096 )) && warn 'Moins de 4 Gio : essai autorisé, mais OOM possible.'
  else
    warn 'Limite mémoire cgroup non détectée.'
  fi
  # A line-based listing can mistake a multiline secret's continuation for a
  # new value. Status should not print configuration values at all.
  if [[ -f "$ENV_FILE" ]]; then
    if (( PANEL_TOKEN_VALID )); then info 'PANEL_TOKEN configuré (valeur masquée).';
    else warn 'PANEL_TOKEN absent ou trop court.'; fi
  else warn '.env absent.'; fi
  [[ -f "$LOG_FILE" ]] && printf 'Log : %s\n' "$LOG_FILE"
  return 0
}

cmd_logs() {
  require_repo || return 1
  load_runtime_paths || return 1
  [[ -f "$LOG_FILE" ]] || { warn "Log absent : $LOG_FILE"; return 0; }
  tail -n 100 -F "$LOG_FILE"
}

cmd_doctor() {
  require_repo || return 1
  load_runtime_paths || return 1
  load_panel_config || return 1
  local failed=0 node_version memory_mb playit_daemon playit_cli localtonet_bin portwarp_bin tunnel_provider libcurl_found=0 candidate bind_result
  node_version="$(node -p 'process.versions.node' 2>/dev/null || true)"
  if node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)' 2>/dev/null; then ok "Node.js $node_version"; else warn "Node.js $node_version ; 20.19+ ou 22.12+ requis."; failed=1; fi
  command -v npm >/dev/null 2>&1 && ok "npm $(npm -v)" || { warn 'npm absent.'; failed=1; }
  command -v git >/dev/null 2>&1 && ok "git $(git --version | awk '{print $3}')" || warn 'git absent.'
  if has_openpgp_module; then
    ok 'OpenPGP.js présent pour vérifier les signatures Ubuntu ; gpgv système n’est pas requis.'
  else
    warn 'OpenPGP.js absent ; lance ncraft setup pour installer toutes les dépendances.'
    failed=1
  fi
  command -v dpkg-deb >/dev/null 2>&1 && ok 'dpkg-deb présent.' || { warn 'dpkg-deb absent ; lance ncraft setup en root pour installer dpkg automatiquement.'; failed=1; }
  command -v ldd >/dev/null 2>&1 && ok 'ldd présent.' || { warn 'ldd absent ; lance ncraft setup en root pour installer libc-bin automatiquement.'; failed=1; }
  tunnel_provider="${TUNNEL_PROVIDER:-$(read_env TUNNEL_PROVIDER)}"; tunnel_provider="${tunnel_provider:-portwarp}"
  tunnel_provider="${tunnel_provider,,}"
  case "$tunnel_provider" in portwarp|localtonet|playit) ;; *) tunnel_provider=portwarp ;; esac
  if [[ "$tunnel_provider" == portwarp ]]; then
    portwarp_bin="${PORTWARP_BIN:-$(read_env PORTWARP_BIN)}"; portwarp_bin="${portwarp_bin:-pwrp}"
    if is_executable_setting "$portwarp_bin"; then ok "CLI Portwarp présent : $portwarp_bin."; else warn "CLI Portwarp absent : $portwarp_bin ; relance ncraft setup."; fi
    info 'L’état du compte est visible dans le panneau authentifié; aucun code Portwarp n’est lu ni affiché par doctor.'
  elif [[ "$tunnel_provider" == playit ]]; then
    playit_daemon="${PLAYIT_BIN:-$(read_env PLAYIT_BIN)}"; playit_daemon="${playit_daemon:-playitd}"
    playit_cli="${PLAYIT_CLI_BIN:-$(read_env PLAYIT_CLI_BIN)}"; playit_cli="${playit_cli:-playit}"
    if is_executable_setting "$playit_daemon"; then ok "Daemon Playit présent : $playit_daemon."; else warn "Daemon Playit absent : $playit_daemon."; fi
    if is_executable_setting "$playit_cli"; then ok "CLI Playit présent : $playit_cli."; else warn "CLI Playit absent : $playit_cli."; fi
  else
    localtonet_bin="${LOCALTONET_BIN:-$(read_env LOCALTONET_BIN)}"; localtonet_bin="${localtonet_bin:-localtonet}"
    if is_executable_setting "$localtonet_bin"; then ok "Client Localtonet présent : $localtonet_bin."; else warn "Client Localtonet absent : $localtonet_bin."; fi
    [[ -n "${LOCALTONET_AUTH_TOKEN:-$(read_env LOCALTONET_AUTH_TOKEN)}" ]] && ok 'LOCALTONET_AUTH_TOKEN configuré.' || warn 'LOCALTONET_AUTH_TOKEN absent.'
    [[ -n "${LOCALTONET_API_KEY:-$(read_env LOCALTONET_API_KEY)}" ]] && ok 'LOCALTONET_API_KEY configurée.' || warn 'LOCALTONET_API_KEY absente.'
  fi
  [[ -f "$APP_DIR/build/server.js" ]] && ok 'Build serveur présent.' || { warn 'Build absent ; lance ncraft setup.'; failed=1; }
  [[ -f "$APP_DIR/dist/index.html" ]] && ok 'Build frontend présent.' || { warn 'Build frontend absent ; lance ncraft setup.'; failed=1; }
  [[ -f "$ENV_FILE" ]] && { (( PANEL_TOKEN_VALID )) && ok 'PANEL_TOKEN configuré.' || { warn 'PANEL_TOKEN absent/trop court.'; failed=1; }; } || { warn '.env absent.'; failed=1; }
  if command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libcurl\.so\.4'; then libcurl_found=1; fi
  for candidate in /lib/x86_64-linux-gnu/libcurl.so.4 /usr/lib/x86_64-linux-gnu/libcurl.so.4 /usr/local/lib/libcurl.so.4; do
    [[ -e "$candidate" ]] && libcurl_found=1
  done
  if (( libcurl_found )); then ok 'libcurl.so.4 présente.'; else warn 'libcurl.so.4 non détectée.'; failed=1; fi
  memory_mb="$(read_memory_limit_mb || true)"
  if [[ -n "$memory_mb" ]]; then printf 'Mémoire cgroup : %s Mio\n' "$memory_mb"; (( memory_mb < 4096 )) && warn 'Sous 4 Gio : avertissement seulement ; risque d’OOM.'; else warn 'Limite cgroup inconnue.'; fi
  if get_panel_pid; then
    if panel_healthy "$PANEL_PID"; then ok "Panel actif et sain (PID $PANEL_PID)."; else warn 'PID du panneau présent mais santé non vérifiée.'; fi
  elif (( PID_BLOCKED )); then
    warn 'Fichier PID invalide ou processus non vérifié.'
  else
    node "$PORT_HELPER" bind "$PANEL_PORT" >/dev/null 2>&1; bind_result=$?
    if (( bind_result == 1 )); then warn 'Port occupé par un service sans PID ncraft vérifié.';
    elif (( bind_result != 0 )); then warn 'Disponibilité du port indéterminée.';
    else info 'Panel actuellement arrêté.'; fi
  fi
  (( failed == 0 ))
}

cmd_update() {
  require_repo || return 1
  load_runtime_paths || return 1
  load_panel_config || return 1
  local dirty was_running=0 old_rev new_rev bind_result
  dirty="$(git -C "$APP_DIR" status --porcelain --untracked-files=normal)"
  [[ -z "$dirty" ]] || { fail 'Modifications locales détectées ; update annulé sans toucher aux fichiers.'; return 1; }
  ensure_system_command dpkg-deb dpkg 'dpkg-deb est requis pour extraire, dans DATA_DIR uniquement, le paquet OpenSSL local vérifié.' || return 1
  ensure_system_command ldd libc-bin 'ldd est requis pour vérifier les dépendances ELF de Bedrock.' || return 1
  get_panel_pid && was_running=1
  if (( was_running )); then
    cmd_stop || return 1
  else
    if (( PID_BLOCKED )); then fail 'Fichier PID non vérifié ; update refusé.'; return 1; fi
    node "$PORT_HELPER" bind "$PANEL_PORT" >/dev/null 2>&1; bind_result=$?
    if (( bind_result != 0 )); then
      fail 'Port occupé ou indisponible à vérifier sans PID ncraft ; update refusé.'
      return 1
    fi
  fi
  old_rev="$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo '?')"
  step 'Mise à jour fast-forward du dépôt'
  if ! git -C "$APP_DIR" pull --ff-only origin "$UPDATE_BRANCH"; then
    warn 'Pull impossible ; tentative de redémarrage de la version existante.'
    (( was_running )) && cmd_start || true
    return 1
  fi
  new_rev="$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo '?')"
  node "$ENV_HELPER" migrate-tunnel-provider-default >/dev/null || warn 'Migration du fournisseur .env impossible ; vérifie les permissions de .env.'
  if ! bash "$APP_DIR/scripts/install-portwarp.sh"; then
    warn 'CLI Portwarp non installé automatiquement ; le panneau pourra être utilisé, mais son tunnel restera indisponible.'
  fi
  if [[ -n "${HOME:-}" && -d "$HOME/.local/bin" ]]; then PATH="$HOME/.local/bin:$PATH"; export PATH; fi
  step "Dépendances et build ($old_rev → $new_rev)"
  if ! (cd "$APP_DIR" && npm ci --no-audit --no-fund --ignore-scripts && node --input-type=module -e 'await import("openpgp")' && node -e 'require("raknet-node")' && npm run build); then
    warn 'Installation des dépendances OpenPGP/npm ou build échoué. Les données Bedrock et .env sont conservés.'
    (( was_running )) && cmd_start || true
    return 1
  fi
  ok "Code mis à jour vers $new_rev ; aucune opération Deploy/Wipe n’a été lancée."
  (( was_running )) && cmd_start || printf 'Le panneau était arrêté ; démarre-le avec ncraft start.\n'
}

cmd_help() {
  cat <<'EOF'
Nebula Craft — gestion de l’installation et du panneau

Usage : ncraft <commande>

  setup                 Vérifie les prérequis, installe pwrp et npm ci + build (apt si root)
  start                 Démarre le panneau en arrière-plan dans le conteneur
  stop                  Arrêt gracieux du panneau et de ses enfants
  restart               Redémarre le panneau
  status                État du processus, santé HTTP, mémoire et configuration masquée
  logs                  Suit les logs du panneau
  update                Pull --ff-only + npm ci + build, sans toucher au monde Bedrock
  uninstall             Désinstalle avec sauvegarde complète et confirmation
                        Options : --dry-run, --purge (destructif), --yes, --help
  doctor                Vérifie runtime, OpenPGP, outils système, fichiers, tunnel, libcurl et mémoire
  env                   Gestionnaire interactif .env (catégories, validation)
  env list              Liste .env en masquant les secrets
  env status             Résumé court : définies, manquantes, personnalisées
  env get CLE [--reveal] Lit une valeur (secrets masqués par défaut)
  env set CLE VALEUR    Modifie une variable sans écraser les autres
  env set PANEL_TOKEN|GEMINI_API_KEY|NVIDIA_NIM_API_KEY|LOCALTONET_AUTH_TOKEN|LOCALTONET_API_KEY
                        Saisie masquée des secrets, sans les exposer dans l’historique
  env add CLE VALEUR    Ajoute une variable personnalisée (jamais un écrasement silencieux)
  env reset CLE         Rétablit la valeur par défaut documentée
  env unset CLE         Supprime une variable
  env validate [--json] Vérifie la configuration (ports, URL, booléens, tunnels, IA)
  env import            Ajoute les valeurs par défaut absentes sans rien écraser
  env edit              Ouvre le .env dans l’éditeur

Le serveur Bedrock se démarre et s’arrête depuis le dashboard. Deploy recrée
bedrock/server ; Start/Stop ne modifient pas le monde déjà installé.
EOF
}

case "${1:-help}" in
  setup) shift; with_manager_lock cmd_setup "$@" ;;
  start) shift; cmd_start "$@" ;;
  stop) shift; cmd_stop "$@" ;;
  restart) shift; cmd_restart "$@" ;;
  status) shift; cmd_status "$@" ;;
  logs) shift; cmd_logs "$@" ;;
  update) shift; with_manager_lock cmd_update "$@" ;;
  uninstall)
    shift
    [[ -f "$APP_DIR/scripts/uninstall.mjs" ]] || { fail 'Script de désinstallation absent.'; exit 1; }
    command -v node >/dev/null 2>&1 || { fail 'Node.js est requis pour désinstaller sans risque.'; exit 1; }
    exec node "$APP_DIR/scripts/uninstall.mjs" "$@"
    ;;
  unistall) fail 'Commande inconnue : unistall. Veux-tu dire ncraft uninstall ?'; exit 2 ;;
  doctor) shift; cmd_doctor "$@" ;;
  env) shift; with_manager_lock cmd_env "$@" ;;
  help|--help|-h) cmd_help ;;
  *) fail "Commande inconnue : $1 (utilise ncraft help)."; exit 2 ;;
esac
