#!/bin/sh
# templaitor setup — install, update, reinstall or uninstall templaitor.
#
#   curl -fsSL https://jgermade.github.io/templaitor/setup.sh | sh                 # interactive menu
#   curl -fsSL https://jgermade.github.io/templaitor/setup.sh | sh -s -- install   # non-interactive
#
# Usage: setup.sh [install|update|reinstall|uninstall|status] [options]
#
# Methods (--method):
#   binary  (default) self-contained bundle with its own Node.js runtime, linked into <prefix>/bin
#   docker  the hosted service (templaitor serve) as a container with a persistent volume
#   helm    the hosted service on Kubernetes (Helm chart from oci://ghcr.io/jgermade/charts)
#
# Options:
#   --method <m>        binary · docker · helm
#   --version <v>       release to install (e.g. 0.2.0); default: latest
#   --prefix <dir>      binary: install prefix (default: /usr/local as root, ~/.local otherwise)
#   --port <n>          docker: host port (default: 3000)
#   --namespace <ns>    helm: namespace (default: templaitor)
#   --values <file>     helm: extra values file
#   --domain <host>     helm: public domain (asked on install when not given): sets config.baseUrl to
#                       https://<host> and an ingress with TLS for it
#   --ingress-class <c> helm: ingress class (default: the cluster's default class)
#   Certificate of the ingress (helm; one of them, default: what the cluster already has, looked for with kubectl):
#   --tls-issuer <i>    from this cert-manager ClusterIssuer (also --cluster-issuer)
#   --tls-secret <s>    from this TLS secret of the namespace
#   --tls-certresolver <r>  from this Traefik ACME certificate resolver
#   --letsencrypt       from Let's Encrypt: installs cert-manager when missing and creates a ClusterIssuer
#   --acme-email <e>    with --letsencrypt: email of the ACME account (optional)
#   --no-tls            none: TLS is terminated in front of the cluster
#   --purge             uninstall: also delete data (docker volume / helm PVC and secret)
#   -y, --yes           do not ask for confirmation
#   -h, --help          this help
#
# Environment: TEMPLAITOR_METHOD, TEMPLAITOR_VERSION, TEMPLAITOR_PREFIX, TEMPLAITOR_PORT, TEMPLAITOR_BASE_URL,
# TEMPLAITOR_NAMESPACE, TEMPLAITOR_DOMAIN, TEMPLAITOR_INGRESS_CLASS, TEMPLAITOR_CLUSTER_ISSUER, TEMPLAITOR_DOWNLOAD_URL (release mirror), TEMPLAITOR_IMAGE, TEMPLAITOR_CHART.
#
# Everything runs inside main() at the end, so a partially downloaded script does nothing.

set -eu

REPO_URL="https://github.com/jgermade/templaitor"
DOWNLOAD_URL="${TEMPLAITOR_DOWNLOAD_URL:-$REPO_URL/releases}"
IMAGE="${TEMPLAITOR_IMAGE:-ghcr.io/jgermade/templaitor}"
CHART="${TEMPLAITOR_CHART:-oci://ghcr.io/jgermade/charts/templaitor}"
NAME="templaitor"

ACTION=""
METHOD="${TEMPLAITOR_METHOD:-}"
VERSION="${TEMPLAITOR_VERSION:-}"
PREFIX="${TEMPLAITOR_PREFIX:-}"
PORT="${TEMPLAITOR_PORT:-}"
NAMESPACE="${TEMPLAITOR_NAMESPACE:-templaitor}"
VALUES=""
DOMAIN="${TEMPLAITOR_DOMAIN:-}"
INGRESS_CLASS="${TEMPLAITOR_INGRESS_CLASS:-}"
# How the ingress gets its certificate: issuer (cert-manager), secret, certresolver (Traefik ACME),
# traefikdefault (only detected: the default certificate of Traefik), letsencrypt (becomes issuer), values
# (the --values file says it) or none. TLS_VALUE names the issuer, secret or resolver.
TLS_MODE=""
TLS_VALUE=""
ACME_EMAIL=""
CERT_MANAGER_CHART="oci://quay.io/jetstack/charts/cert-manager"
CERT_MANAGER_VERSION="v1.21.3"
LETSENCRYPT_ISSUER="letsencrypt-prod"
TLS_FLAGS="--letsencrypt, --tls-issuer, --tls-secret, --tls-certresolver or --no-tls"
HOST="" # host name of $DOMAIN, checked
PURGE=0
YES=0
TMP=""

# ── output ────────────────────────────────────────────────────────────────────
if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
  B="$(printf '\033[1m')"; G="$(printf '\033[32m')"; Y="$(printf '\033[33m')"; R="$(printf '\033[31m')"; D="$(printf '\033[2m')"; X="$(printf '\033[0m')"
else
  B=""; G=""; Y=""; R=""; D=""; X=""
fi
say()  { printf '%s\n' "$*" >&2; }
info() { say "${B}→${X} $*"; }
ok()   { say "${G}✓${X} $*"; }
warn() { say "${Y}⚠${X} $*"; }
die()  { say "${R}✗${X} $*"; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required${2:+: $2}"; }

usage() {
  if [ -f "$0" ] && grep -q '^# templaitor setup' "$0" 2>/dev/null; then
    sed -n '2,/^# Everything/p' "$0" | sed -e 's/^# \{0,1\}//' -e '/^Everything/d'
    return
  fi
  echo "Usage: setup.sh [install|update|reinstall|uninstall|status] [--method binary|docker|helm] [--version v] [--purge] [-y]"
}

cleanup() { [ -n "$TMP" ] && rm -rf "$TMP"; return 0; }

# Reads an answer from the terminal, also when the script itself comes from a pipe (curl | sh).
has_tty() { [ -r /dev/tty ] && (: < /dev/tty) 2>/dev/null; }
ask() { # ask "question" default → answer
  if [ "$YES" = 1 ] || ! has_tty; then printf '%s' "$2"; return; fi
  printf '%s ' "$1" > /dev/tty
  read -r answer < /dev/tty || answer=""
  printf '%s' "${answer:-$2}"
}
confirm() { # confirm "question" → 0 when yes
  [ "$YES" = 1 ] && return 0
  has_tty || die "Confirmation needed: run again with --yes"
  case "$(ask "$1 [y/N]" n)" in y|Y|yes|YES|s|S|si|sí) return 0 ;; *) return 1 ;; esac
}

strip_v() { printf '%s' "${1#v}"; }

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else printf ''; fi
}

download() { # download url file
  curl -fsSL --retry 3 -o "$2" "$1" || die "Download failed: $1"
}

# Latest release tag through the /releases/latest redirect (no API, no rate limit). Empty when unknown.
latest_version() {
  url="$(curl -fsSIL -o /dev/null -w '%{url_effective}' "$DOWNLOAD_URL/latest" 2>/dev/null || true)"
  case "$url" in */tag/*) strip_v "${url##*/tag/}" ;; *) printf '' ;; esac
}

# ── binary ────────────────────────────────────────────────────────────────────
bin_prefix() {
  if [ -n "$PREFIX" ]; then printf '%s' "$PREFIX"
  elif [ "$(id -u)" = 0 ]; then printf '/usr/local'
  else printf '%s/.local' "$HOME"; fi
}
bin_home() { printf '%s/lib/templaitor' "$(bin_prefix)"; }
bin_link() { printf '%s/bin/templaitor' "$(bin_prefix)"; }
bin_installed() { [ -x "$(bin_home)/bin/templaitor" ]; }
bin_current() { cat "$(bin_home)/VERSION" 2>/dev/null || printf ''; }

bin_target() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) die "No binary for $(uname -s): use --method docker (or npx templaitor)" ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) die "No binary for $(uname -m): use --method docker" ;;
  esac
  if [ "$os" = linux ] && [ -f /etc/alpine-release ]; then
    die "The binary needs glibc (Alpine uses musl): use --method docker"
  fi
  printf '%s-%s' "$os" "$arch"
}

bin_url() { # bin_url file
  if [ -n "$VERSION" ]; then printf '%s/download/v%s/%s' "$DOWNLOAD_URL" "$(strip_v "$VERSION")" "$1"
  else printf '%s/latest/download/%s' "$DOWNLOAD_URL" "$1"; fi
}

# Downloads, verifies and extracts the bundle into $TMP/templaitor
bin_fetch() {
  need curl; need tar
  file="templaitor-$(bin_target).tar.gz"
  TMP="$(mktemp -d)"
  info "Downloading $file${VERSION:+ (v$(strip_v "$VERSION"))}"
  download "$(bin_url "$file")" "$TMP/$file"
  if curl -fsSL -o "$TMP/$file.sha256" "$(bin_url "$file.sha256")" 2>/dev/null; then
    expected="$(cut -d' ' -f1 < "$TMP/$file.sha256")"
    actual="$(sha256 "$TMP/$file")"
    if [ -z "$actual" ]; then warn "sha256sum/shasum not found: checksum not verified"
    elif [ "$expected" != "$actual" ]; then die "Checksum mismatch for $file"
    else ok "Checksum verified"; fi
  else
    warn "No checksum published for $file: not verified"
  fi
  tar -xzf "$TMP/$file" -C "$TMP"
  [ -x "$TMP/templaitor/bin/templaitor" ] || die "Unexpected archive layout"
}

bin_place() {
  home="$(bin_home)"; link="$(bin_link)"
  mkdir -p "$(dirname "$home")" "$(dirname "$link")" || die "Cannot write to $(bin_prefix) (try --prefix or sudo)"
  rm -rf "$home.new"
  mv "$TMP/templaitor" "$home.new"
  rm -rf "$home.old"
  [ -d "$home" ] && mv "$home" "$home.old"
  mv "$home.new" "$home"
  ln -sf "$home/bin/templaitor" "$link"
  if ! "$link" version >/dev/null 2>&1; then
    rm -rf "$home"
    if [ -d "$home.old" ]; then mv "$home.old" "$home"; die "The new binary does not run: previous version restored"; fi
    rm -f "$link"
    die "The downloaded binary does not run on this system"
  fi
  rm -rf "$home.old"
  ok "templaitor $(bin_current) → $link"
  case ":$PATH:" in
    *":$(dirname "$link"):"*) ;;
    *) warn "$(dirname "$link") is not in your PATH. Add it, e.g.: echo 'export PATH=\"$(dirname "$link"):\$PATH\"' >> ~/.profile" ;;
  esac
  command -v weasyprint >/dev/null 2>&1 || say "${D}  Accessible PDFs (PDF/UA-1) need WeasyPrint: pip install weasyprint${X}"
}

bin_install() {
  if bin_installed; then
    ok "templaitor $(bin_current) is already installed in $(bin_home)"
    say "  Use ${B}update${X} or ${B}reinstall${X}."
    return
  fi
  bin_fetch; bin_place
  say "  Try: templaitor --help · templaitor editor --cwd path/to/project"
}

bin_update() {
  bin_installed || { warn "templaitor is not installed: installing"; bin_install; return; }
  current="$(bin_current)"
  wanted="$(strip_v "${VERSION:-$(latest_version)}")"
  if [ -n "$wanted" ] && [ "$wanted" = "$current" ]; then ok "templaitor $current is up to date"; return; fi
  bin_fetch
  new="$(cat "$TMP/templaitor/VERSION")"
  if [ "$new" = "$current" ]; then ok "templaitor $current is up to date"; return; fi
  info "Updating $current → $new"
  bin_place
}

bin_reinstall() {
  bin_fetch
  bin_installed && info "Replacing templaitor $(bin_current)"
  bin_place
}

bin_uninstall() {
  bin_installed || [ -L "$(bin_link)" ] || { ok "templaitor is not installed in $(bin_prefix)"; return; }
  confirm "Remove templaitor $(bin_current) from $(bin_home)?" || die "Cancelled"
  rm -rf "$(bin_home)"
  [ -L "$(bin_link)" ] && rm -f "$(bin_link)"
  ok "templaitor uninstalled (your projects and data folders are untouched)"
}

bin_status() {
  if bin_installed; then say "binary: templaitor $(bin_current) in $(bin_home) → $(bin_link)"
  else say "binary: not installed (prefix $(bin_prefix))"; fi
}

# ── setup token ───────────────────────────────────────────────────────────────
# An instance with no owner prints a setup token when it starts, valid for 1 hour (src/service/serve.js).
# Shows it, so nobody has to look for it in the logs. Whoever has it can claim the instance: it is written
# only to a terminal, never to the output of a script or of a CI job, which gets the command instead.
show_setup_token() { # show_setup_token <logs function> <seconds to wait> "<logs command>" "<restart command>"
  tries="$2"
  while :; do
    log="$("$1" 2>/dev/null || true)"
    case "$log" in *"templaitor service →"*) break ;; esac
    [ "$tries" -gt 0 ] || break
    tries=$((tries - 1)); sleep 1
  done
  # the last start only: `docker logs` keeps the previous ones
  log="$(printf '%s\n' "$log" | awk '/templaitor service →/ { b = "" } { b = b $0 "\n" } END { printf "%s", b }')"
  # claimed since then, or never without an owner
  case "$log" in *"has no owner"*) ;; *) return 0 ;; esac
  case "$log" in *"(setup completed)"*) return 0 ;; esac
  url="$(printf '%s\n' "$log" | sed -n 's/.*has no owner\. Open \([^ ]*\).*/\1/p' | tail -n 1)"
  say ""
  say "${B}templaitor has no owner yet:${X} open $url to claim it"
  token="$("$1" --since=1h 2>/dev/null | sed -n '/has no owner/,/└/s/^[^A-Za-z0-9_-]*\([A-Za-z0-9_-]\{40,\}\)[[:space:]]*$/\1/p' | tail -n 1)"
  if [ -z "$token" ]; then
    say "  Its setup token has expired. Restart it for a new one, then run ${B}setup.sh status${X}:"
    say "    $4"
  elif [ -t 2 ]; then
    say "  Setup token: ${B}$token${X}"
    say "  ${D}Valid for 1 hour, until the next restart. Whoever has it can claim the instance.${X}"
  else
    say "  Its setup token is in the logs (valid for 1 hour):"
    say "    $3 | grep -A4 'has no owner'"
  fi
}

# ── docker ────────────────────────────────────────────────────────────────────
dk_env() { printf '%s/templaitor/docker.env' "${XDG_CONFIG_HOME:-$HOME/.config}"; }
dk_image() { printf '%s:%s' "$IMAGE" "$( [ -n "$VERSION" ] && strip_v "$VERSION" || printf latest)"; }
dk_exists() { docker container inspect "$NAME" >/dev/null 2>&1; }
dk_need() { need docker "https://docs.docker.com/get-docker/"; docker info >/dev/null 2>&1 || die "Docker is not running (or this user cannot use it)"; }
dk_port() { # port of the existing container, else --port / 3000
  p="$(docker inspect -f '{{range $k, $v := .HostConfig.PortBindings}}{{(index $v 0).HostPort}}{{end}}' "$NAME" 2>/dev/null || true)"
  printf '%s' "${PORT:-${p:-3000}}"
}

random_secret() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32
  else od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; fi
}

dk_write_env() {
  env="$(dk_env)"
  [ -f "$env" ] && return
  mkdir -p "$(dirname "$env")"
  umask 077
  cat > "$env" <<EOF
# templaitor (docker) — edit, then: setup.sh reinstall --method docker
TEMPLAITOR_BASE_URL=${TEMPLAITOR_BASE_URL:-http://localhost:$1}
# Encrypts the organizations' SMTP passwords: keep it stable
TEMPLAITOR_SECRET=$(random_secret)
TEMPLAITOR_SIGNUP=invite
# System SMTP for sign-in codes (empty: codes are printed in the logs: docker logs templaitor)
TEMPLAITOR_SMTP_HOST=
TEMPLAITOR_SMTP_PORT=587
TEMPLAITOR_SMTP_USER=
TEMPLAITOR_SMTP_PASS=
TEMPLAITOR_SMTP_FROM=templaitor <no-reply@example.com>
EOF
  ok "Configuration → $env (secret generated)"
}

dk_logs() { docker logs "$@" "$NAME" 2>&1; }
dk_setup_token() { show_setup_token dk_logs "$1" "docker logs $NAME" "docker restart $NAME"; }

dk_run() {
  port="$1"
  dk_write_env "$port"
  docker run -d --name "$NAME" --restart unless-stopped \
    -p "$port:3000" --env-file "$(dk_env)" -v templaitor-data:/data \
    "$(dk_image)" >/dev/null
  ok "templaitor is running → http://localhost:$port (logs: docker logs -f $NAME)"
  dk_setup_token 20
}

dk_install() {
  dk_need
  if dk_exists; then ok "The $NAME container already exists"; say "  Use ${B}update${X} or ${B}reinstall${X}."; return; fi
  info "Pulling $(dk_image)"
  docker pull -q "$(dk_image)" >/dev/null
  dk_run "$(dk_port)"
}

dk_update() {
  dk_need
  dk_exists || { warn "templaitor is not installed: installing"; dk_install; return; }
  port="$(dk_port)"
  info "Pulling $(dk_image)"
  docker pull -q "$(dk_image)" >/dev/null
  if [ "$(docker inspect -f '{{.Image}}' "$NAME")" = "$(docker image inspect -f '{{.Id}}' "$(dk_image)")" ]; then
    ok "templaitor is up to date"; return
  fi
  docker rm -f "$NAME" >/dev/null
  dk_run "$port"
}

dk_reinstall() {
  dk_need
  port="$(dk_port)"
  info "Pulling $(dk_image)"
  docker pull -q "$(dk_image)" >/dev/null
  dk_exists && docker rm -f "$NAME" >/dev/null
  dk_run "$port"
}

dk_uninstall() {
  dk_need
  if [ "$PURGE" = 1 ]; then
    confirm "Remove the $NAME container AND its data (volume templaitor-data, $(dk_env))?" || die "Cancelled"
  else
    confirm "Remove the $NAME container (data volume kept)?" || die "Cancelled"
  fi
  dk_exists && docker rm -f "$NAME" >/dev/null
  docker image rm "$(dk_image)" >/dev/null 2>&1 || true
  if [ "$PURGE" = 1 ]; then
    docker volume rm templaitor-data >/dev/null 2>&1 || true
    rm -f "$(dk_env)"
    ok "templaitor uninstalled, data deleted"
  else
    ok "templaitor uninstalled (data kept in the templaitor-data volume; --purge deletes it)"
  fi
}

dk_status() {
  if command -v docker >/dev/null 2>&1 && dk_exists; then
    say "docker: $(docker inspect -f '{{.Config.Image}} · {{.State.Status}}' "$NAME") · port $(dk_port)"
    [ "$ACTION" != status ] || dk_setup_token 0
  else say "docker: not installed"; fi
}

# ── helm ──────────────────────────────────────────────────────────────────────
hm_need() { need helm "https://helm.sh/docs/intro/install/"; }
hm_exists() { helm status "$NAME" -n "$NAMESPACE" >/dev/null 2>&1; }
hm_run() { # hm_run install|upgrade [extra]
  verb="$1"; shift
  set -- "$verb" "$NAME" "$CHART" -n "$NAMESPACE" --wait --timeout 5m "$@"
  [ -n "$VERSION" ] && set -- "$@" --version "$(strip_v "$VERSION")"
  [ -n "$DOMAIN" ] && set -- "$@" --values "$TMP/domain-values.yaml"
  [ -n "$VALUES" ] && set -- "$@" --values "$VALUES"
  helm "$@"
}

# The host of a domain or URL as typed: no scheme, path, port or trailing dot; lower case.
hm_host() {
  printf '%s' "$1" | sed -e 's|^[A-Za-z]*://||' -e 's|[/?#].*$||' -e 's|:[0-9]*$||' -e 's|\.$||' | tr 'A-Z' 'a-z'
}

# Asks for the public domain (unless given, or a values file sets it up). On an update, the
# current public URL is shown and an empty answer keeps it.
hm_ask_domain() { # hm_ask_domain [current URL]
  [ -z "$DOMAIN" ] && [ -z "$VALUES" ] && [ "$YES" = 0 ] && has_tty || return 0
  say ""
  say "Public domain for templaitor, e.g. templaitor.example.com. Its DNS must point to the cluster's"
  if [ -n "${1:-}" ]; then
    say "ingress controller. Now: $1. Empty: keep it."
  else
    say "ingress controller. Empty: reachable only inside the cluster (kubectl port-forward)."
  fi
  DOMAIN="$(ask "Domain []:" "")"
  [ -n "$DOMAIN" ] || return 0
  [ -n "$INGRESS_CLASS" ] || {
    found="$(hm_detect_class)"
    INGRESS_CLASS="$(ask "Ingress class (empty: the cluster's default) [$found]:" "$found")"
  }
}

# Checks $DOMAIN and leaves its host name in $HOST.
hm_check_domain() {
  HOST="$(hm_host "$DOMAIN")"
  printf '%s' "$HOST" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' \
    || die "Not a domain: $DOMAIN (e.g. templaitor.example.com)"
}

# ── helm: the certificate of the ingress ──
# Without one the controller serves its own self-signed certificate ("TRAEFIK DEFAULT CERT"), which browsers
# and TLS-inspecting proxies reject. These look for what the cluster already has; they print nothing when
# there is nothing (or no permission to look) and never fail.
kc() { kubectl "$@" 2>/dev/null || true; }

# The default IngressClass, else the only one.
hm_detect_class() {
  command -v kubectl >/dev/null 2>&1 || return 0
  kc get ingressclass -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.metadata.annotations.ingressclass\.kubernetes\.io/is-default-class}{"\n"}{end}' \
    | awk 'NF { n++; only = $1 } $2 == "true" && def == "" { def = $1 } END { if (def != "") print def; else if (n == 1) print only }'
}

# Traefik's own certificates only serve ingresses of a Traefik class (an unknown one gets the benefit of the doubt).
hm_is_traefik() {
  [ -n "$INGRESS_CLASS" ] || return 0
  case "$(kc get ingressclass "$INGRESS_CLASS" -o jsonpath='{.spec.controller}')" in ""|*traefik*) return 0 ;; *) return 1 ;; esac
}

# hm_secret_covers <namespace> <name>: the secret has a current certificate for $HOST (exact, or a wildcard one
# level up). The names are read from `openssl x509 -text`: LibreSSL (macOS) has no `-ext`.
hm_secret_covers() {
  crt="$(kc get secret -n "$1" "$2" -o jsonpath='{.data.tls\.crt}' | openssl base64 -d -A 2>/dev/null || true)"
  [ -n "$crt" ] || return 1
  printf '%s\n' "$crt" | openssl x509 -noout -checkend 0 >/dev/null 2>&1 || return 1
  printf '%s\n' "$crt" | openssl x509 -noout -text 2>/dev/null | grep -o 'DNS:[^,[:space:]]*' \
    | sed 's/^DNS://' | tr 'A-Z' 'a-z' | grep -Fxq -e "$HOST" -e "*.${HOST#*.}"
}

# The ClusterIssuer that issued templaitor-tls for a previous install. That secret outlives the release, but
# only the ingress annotation keeps it renewed: it must not be taken for a certificate managed elsewhere.
hm_detect_previous_issuer() {
  issuer="$(kc get secret -n "$NAMESPACE" templaitor-tls -o jsonpath='{.metadata.annotations.cert-manager\.io/issuer-kind}{" "}{.metadata.annotations.cert-manager\.io/issuer-name}')"
  case "$issuer" in "ClusterIssuer "?*) issuer="${issuer#* }" ;; *) return 0 ;; esac
  [ -z "$(kc get clusterissuers.cert-manager.io "$issuer" -o name)" ] || printf '%s' "$issuer"
}

# A TLS secret of $NAMESPACE that covers $HOST (an ingress only uses secrets of its own namespace).
hm_detect_secret() {
  for name in $(kc get secrets -n "$NAMESPACE" --field-selector type=kubernetes.io/tls -o jsonpath='{.items[*].metadata.name}'); do
    if hm_secret_covers "$NAMESPACE" "$name"; then printf '%s' "$name"; return 0; fi
  done
}

# One in another namespace, as <namespace>/<name>: of no use to the ingress, but worth telling.
hm_detect_foreign_secret() {
  kc get secrets -A --field-selector type=kubernetes.io/tls -o jsonpath='{range .items[*]}{.metadata.namespace}{" "}{.metadata.name}{"\n"}{end}' \
    | while read -r ns name; do
        if [ -n "$name" ] && [ "$ns" != "$NAMESPACE" ] && hm_secret_covers "$ns" "$name"; then printf '%s/%s' "$ns" "$name"; break; fi
      done
}

# The secret of Traefik's default TLSStore, as <namespace>/<name>, when it covers $HOST: Traefik serves it for
# every TLS router without a certificate of its own.
hm_detect_traefik_default() {
  for crd in tlsstores.traefik.io tlsstores.traefik.containo.us; do
    kc get "$crd" -A -o jsonpath='{range .items[*]}{.metadata.namespace}{" "}{.metadata.name}{" "}{.spec.defaultCertificate.secretName}{"\n"}{end}' \
      | while read -r ns store name; do
          if [ "$store" = default ] && [ -n "$name" ] && hm_secret_covers "$ns" "$name"; then printf '%s/%s\n' "$ns" "$name"; break; fi
        done
  done | head -n 1
}

# From a list of names, one per line: the first with "prod", else the first that is not for staging, else the
# only one.
hm_pick() {
  awk 'NF && !seen[$1]++ { n++; only = $1; l = tolower($1); if (l !~ /staging/) { if (l ~ /prod/ && prod == "") prod = $1; if (first == "") first = $1 } }
    END { if (prod != "") print prod; else if (first != "") print first; else if (n == 1) print only }'
}

hm_detect_issuer() {
  kc get clusterissuers.cert-manager.io -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' | hm_pick
}

# An ACME resolver in the arguments of Traefik, a Deployment or a DaemonSet (its Helm values and the
# HelmChartConfig of k3s end up there too).
hm_detect_resolver() {
  for kind in deployments daemonsets; do
    kc get "$kind" -A -o jsonpath='{range .items[*].spec.template.spec.containers[*]}{.args}{"\n"}{end}'
  done | tr ',' '\n' | sed -n 's/.*--certificates[Rr]esolvers\.\([A-Za-z0-9_-]*\)\.acme.*/\1/p' | hm_pick
}

hm_check_tls_name() {
  printf '%s' "$TLS_VALUE" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9_.-]*[A-Za-z0-9])?$' || die "Invalid name for the certificate source: $TLS_VALUE"
}

# Decides where the certificate comes from, unless an option or the --values file says it.
hm_choose_tls() {
  if [ -z "$TLS_MODE" ] && [ -n "$VALUES" ] && grep -Eq '^[[:space:]]+tls:' "$VALUES" 2>/dev/null; then TLS_MODE=values; fi
  [ -z "$TLS_MODE" ] || return 0
  info "Looking for a certificate for $HOST in the cluster"
  what=""
  if ! command -v kubectl >/dev/null 2>&1; then
    warn "kubectl was not found: the certificates of the cluster cannot be looked up"
  else
    command -v openssl >/dev/null 2>&1 || warn "openssl was not found: existing certificates cannot be checked"
    if found="$(hm_detect_previous_issuer)" && [ -n "$found" ]; then
      mode=issuer; what="the cert-manager ClusterIssuer $found (it issued the current certificate)"
    elif found="$(hm_detect_secret)" && [ -n "$found" ]; then
      mode=secret; what="the TLS secret $found"
    elif hm_is_traefik && found="$(hm_detect_traefik_default)" && [ -n "$found" ]; then
      mode=traefikdefault; what="the default certificate of Traefik (secret $found)"
    elif found="$(hm_detect_issuer)" && [ -n "$found" ]; then
      mode=issuer; what="the cert-manager ClusterIssuer $found"
    elif hm_is_traefik && found="$(hm_detect_resolver)" && [ -n "$found" ]; then
      mode=certresolver; what="the Traefik certificate resolver $found"
    fi
  fi
  if [ -n "$what" ]; then
    ok "Found $what"
    case "$(ask "Use it for $HOST? [Y/n]" y)" in
      n|N|no|NO) ;;
      *) TLS_MODE="$mode"; TLS_VALUE="$found"; return 0 ;;
    esac
  else
    warn "No certificate found for $HOST"
    if command -v kubectl >/dev/null 2>&1 && found="$(hm_detect_foreign_secret)" && [ -n "$found" ]; then
      say "  The TLS secret $found covers it, but an ingress only uses secrets of its own namespace:"
      say "  copy it to $NAMESPACE (or issue one there) and use --tls-secret."
    fi
  fi
  if [ "$YES" = 1 ] || ! has_tty; then die "The ingress needs a certificate: use $TLS_FLAGS"; fi
  say "Where does the certificate for $HOST come from?"
  say "  1) Let's Encrypt, with cert-manager (installed in the cluster when missing)"
  say "  2) A cert-manager ClusterIssuer"
  say "  3) A TLS secret in the namespace $NAMESPACE"
  say "  4) A Traefik ACME certificate resolver"
  say "  5) None: TLS is terminated in front of the cluster"
  case "$(ask "Choose [1]:" 1)" in
    1) TLS_MODE=letsencrypt; return 0 ;;
    2) TLS_MODE=issuer; TLS_VALUE="$(ask "ClusterIssuer:" "")" ;;
    3) TLS_MODE=secret; TLS_VALUE="$(ask "TLS secret [templaitor-tls]:" templaitor-tls)" ;;
    4) TLS_MODE=certresolver; TLS_VALUE="$(ask "Certificate resolver:" "")" ;;
    5) TLS_MODE=none; return 0 ;;
    *) die "Invalid choice" ;;
  esac
  hm_check_tls_name
}

# Installs cert-manager (unless it is there) and a Let's Encrypt ClusterIssuer that answers HTTP-01 challenges
# through the ingress class. The domain must reach the cluster on port 80 from the Internet.
hm_letsencrypt() {
  need kubectl "https://kubernetes.io/docs/tasks/tools/"
  [ -n "$INGRESS_CLASS" ] || die "Let's Encrypt needs the ingress class: use --ingress-class"
  if [ -n "$(kc get crd clusterissuers.cert-manager.io -o name)" ]; then
    ok "cert-manager is already installed"
  else
    case "$(ask "Install cert-manager $CERT_MANAGER_VERSION in the cluster (namespace cert-manager)? [Y/n]" y)" in
      n|N|no|NO) die "No certificate: use $TLS_FLAGS" ;;
    esac
    info "Installing cert-manager $CERT_MANAGER_VERSION"
    helm upgrade --install cert-manager "$CERT_MANAGER_CHART" --version "$CERT_MANAGER_VERSION" \
      -n cert-manager --create-namespace --set crds.enabled=true --wait --timeout 5m >/dev/null || die "cert-manager could not be installed"
  fi
  TLS_MODE=issuer
  TLS_VALUE="$LETSENCRYPT_ISSUER"
  if [ -n "$(kc get clusterissuers.cert-manager.io "$LETSENCRYPT_ISSUER" -o name)" ]; then
    ok "Using the existing ClusterIssuer $LETSENCRYPT_ISSUER"; return 0
  fi
  [ -n "$ACME_EMAIL" ] || ACME_EMAIL="$(ask "Email for the Let's Encrypt account (optional) []:" "")"
  hm_check_email
  info "Creating the ClusterIssuer $LETSENCRYPT_ISSUER (HTTP-01 through $INGRESS_CLASS)"
  [ -n "$TMP" ] || TMP="$(mktemp -d)"
  {
    printf 'apiVersion: cert-manager.io/v1\nkind: ClusterIssuer\nmetadata:\n  name: %s\n' "$LETSENCRYPT_ISSUER"
    printf 'spec:\n  acme:\n    server: https://acme-v02.api.letsencrypt.org/directory\n'
    [ -z "$ACME_EMAIL" ] || printf '    email: "%s"\n' "$ACME_EMAIL"
    printf '    privateKeySecretRef:\n      name: %s-account\n' "$LETSENCRYPT_ISSUER"
    printf '    solvers:\n      - http01:\n          ingress:\n            ingressClassName: "%s"\n' "$INGRESS_CLASS"
  } > "$TMP/issuer.yaml"
  # right after its install, the webhook of cert-manager may take a moment to answer
  tries=0
  until kubectl apply -f "$TMP/issuer.yaml" >/dev/null 2>"$TMP/issuer.log"; do
    tries=$((tries + 1))
    if [ "$tries" -ge 12 ]; then cat "$TMP/issuer.log" >&2; die "The ClusterIssuer $LETSENCRYPT_ISSUER could not be created"; fi
    sleep 5
  done
  kubectl wait --for=condition=Ready "clusterissuer/$LETSENCRYPT_ISSUER" --timeout=120s >/dev/null 2>&1 \
    || warn "The ClusterIssuer is not ready yet: kubectl describe clusterissuer $LETSENCRYPT_ISSUER"
}

hm_check_email() {
  [ -z "$ACME_EMAIL" ] || printf '%s' "$ACME_EMAIL" | grep -Eq '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' || die "Invalid email: $ACME_EMAIL"
}

# An annotation of the ingress, when its mode is the chosen one. An upgrade reuses the values of the release:
# the ones another mode left there ($HM_CURRENT) are removed (null).
hm_annotation() { # hm_annotation "<modes>" key value
  case " $1 " in
    *" $TLS_MODE "*) printf '    %s: "%s"\n' "$2" "$3" ;;
    *) if printf '%s\n' "$HM_CURRENT" | grep -Fq " $2:"; then printf '    %s: null\n' "$2"; fi ;;
  esac
}

# Writes the values for $HOST (base URL, ingress, TLS) to $TMP/domain-values.yaml.
hm_domain_values() {
  [ -n "$TMP" ] || TMP="$(mktemp -d)"
  secret=""
  case "$TLS_MODE" in issuer) secret=templaitor-tls ;; secret) secret="$TLS_VALUE" ;; esac
  {
    printf 'config:\n  baseUrl: "https://%s"\n' "$HOST"
    printf 'ingress:\n  enabled: true\n  className: "%s"\n' "$INGRESS_CLASS"
    if [ "$TLS_MODE" != values ]; then
      annotations="$(
        hm_annotation issuer cert-manager.io/cluster-issuer "$TLS_VALUE"
        hm_annotation "certresolver traefikdefault" traefik.ingress.kubernetes.io/router.entrypoints websecure
        hm_annotation "certresolver traefikdefault" traefik.ingress.kubernetes.io/router.tls true
        hm_annotation certresolver traefik.ingress.kubernetes.io/router.tls.certresolver "$TLS_VALUE"
      )"
      if [ -n "$annotations" ]; then printf '  annotations:\n%s\n' "$annotations"; else printf '  annotations: {}\n'; fi
    fi
    printf '  hosts:\n    - host: "%s"\n      paths:\n        - path: /\n          pathType: Prefix\n' "$HOST"
    case "$TLS_MODE" in
      values) ;;
      none) printf '  tls: []\n' ;;
      *)
        printf '  tls:\n    - hosts: ["%s"]\n' "$HOST"
        [ -z "$secret" ] || printf '      secretName: "%s"\n' "$secret" ;;
    esac
  } > "$TMP/domain-values.yaml"
}

# Domain, ingress class and certificate: everything that can be asked or fail, before touching the release.
hm_prepare() { # hm_prepare [values of the release to upgrade]
  HM_CURRENT="${1:-}"
  hm_ask_domain "$(printf '%s\n' "$HM_CURRENT" | sed -n 's/^  baseUrl: *//p' | tr -d '"' | head -n 1)"
  if [ -z "$DOMAIN" ]; then
    [ -z "$TLS_MODE" ] || warn "The certificate options need --domain: ignored"
    return 0
  fi
  hm_check_domain
  [ -n "$INGRESS_CLASS" ] || INGRESS_CLASS="$(hm_detect_class)"
  hm_choose_tls
  [ "$TLS_MODE" != letsencrypt ] || hm_letsencrypt
  hm_domain_values
}

# The newest pod of the release (after an upgrade the previous one may still be stopping)
hm_logs() {
  pod="$(kubectl get pods -n "$NAMESPACE" -l "app.kubernetes.io/instance=$NAME" --sort-by=.metadata.creationTimestamp -o name | tail -n 1)"
  [ -n "$pod" ] && kubectl logs -n "$NAMESPACE" "$pod" "$@"
}
hm_setup_token() {
  # without kubectl, or without access to the logs, the notes of the chart say how to get it
  command -v kubectl >/dev/null 2>&1 && hm_logs --tail=1 >/dev/null 2>&1 || return 0
  show_setup_token hm_logs "$1" "kubectl logs -n $NAMESPACE -l app.kubernetes.io/instance=$NAME --tail=-1" \
    "kubectl rollout restart deployment -n $NAMESPACE -l app.kubernetes.io/instance=$NAME"
}

hm_domain_notes() {
  [ -n "$DOMAIN" ] || return 0
  say "  URL: https://$HOST (point its DNS to the ingress controller)"
  case "$TLS_MODE" in
    issuer) say "  TLS: cert-manager ($TLS_VALUE) issues templaitor-tls, usually within a minute: kubectl get certificate -n $NAMESPACE" ;;
    secret)
      say "  TLS: the secret $TLS_VALUE. If it does not exist yet:"
      say "    kubectl -n $NAMESPACE create secret tls $TLS_VALUE --cert=fullchain.pem --key=privkey.pem" ;;
    certresolver) say "  TLS: Traefik ($TLS_VALUE) requests the certificate when it loads the ingress; until then it serves its own" ;;
    traefikdefault) say "  TLS: the default certificate of Traefik ($TLS_VALUE)" ;;
    none) say "  TLS: none in the ingress; terminate it in front of the cluster" ;;
  esac
}

hm_install() {
  hm_need
  if hm_exists; then ok "Helm release $NAME already exists in namespace $NAMESPACE"; say "  Use ${B}update${X} or ${B}reinstall${X}."; return; fi
  hm_prepare
  hm_do_install
}

hm_do_install() {
  info "Installing $CHART into namespace $NAMESPACE${HOST:+ for https://$HOST}"
  hm_run install --create-namespace
  ok "Installed. Next steps: helm get notes $NAME -n $NAMESPACE"
  hm_domain_notes
  hm_setup_token 5
}

hm_update() {
  hm_need
  hm_exists || { warn "templaitor is not installed: installing"; hm_install; return; }
  hm_prepare "$(helm get values "$NAME" -n "$NAMESPACE" -a 2>/dev/null)"
  info "Upgrading $NAME in namespace $NAMESPACE${HOST:+ for https://$HOST}"
  hm_run upgrade --reuse-values
  ok "Upgraded ($(helm list -n "$NAMESPACE" -f "^$NAME\$" -o json 2>/dev/null | sed -n 's/.*"app_version":"\([^"]*\)".*/\1/p'))"
  hm_domain_notes
  hm_setup_token 5
}

hm_reinstall() {
  hm_need
  hm_prepare
  hm_exists && helm uninstall "$NAME" -n "$NAMESPACE" --wait >/dev/null
  hm_do_install
}

hm_uninstall() {
  hm_need
  hm_exists || { ok "Helm release $NAME is not installed in $NAMESPACE"; [ "$PURGE" = 1 ] || return 0; }
  if [ "$PURGE" = 1 ]; then
    confirm "Uninstall $NAME AND delete its data (PVC and secret) in namespace $NAMESPACE?" || die "Cancelled"
  else
    confirm "Uninstall $NAME from namespace $NAMESPACE (data PVC and secret kept)?" || die "Cancelled"
  fi
  hm_exists && helm uninstall "$NAME" -n "$NAMESPACE" --wait >/dev/null
  if [ "$PURGE" = 1 ]; then
    need kubectl
    kubectl delete pvc,secret -n "$NAMESPACE" -l "app.kubernetes.io/instance=$NAME" --ignore-not-found >/dev/null
    ok "templaitor uninstalled, data deleted"
  else
    ok "templaitor uninstalled (PVC and secret kept; --purge deletes them)"
  fi
}

hm_status() {
  if command -v helm >/dev/null 2>&1 && hm_exists; then
    say "helm: release $NAME in namespace $NAMESPACE ($(helm status "$NAME" -n "$NAMESPACE" 2>/dev/null | sed -n 's/^STATUS: //p'))"
    [ "$ACTION" != status ] || hm_setup_token 0
  else say "helm: not installed"; fi
}

# ── menu ──────────────────────────────────────────────────────────────────────
menu() {
  say ""
  say "${B}templaitor setup${X}"
  bin_status; dk_status; hm_status
  say ""
  if [ -z "$METHOD" ]; then
    say "How do you want to run templaitor?"
    say "  1) binary  — CLI + local editor (self-contained, no Node.js needed)"
    say "  2) docker  — hosted service in a container"
    say "  3) helm    — hosted service on Kubernetes"
    case "$(ask "Choose [1]:" 1)" in
      1|binary) METHOD=binary ;; 2|docker) METHOD=docker ;; 3|helm) METHOD=helm ;;
      *) die "Invalid choice" ;;
    esac
  fi
  say ""
  say "What do you want to do ($METHOD)?"
  say "  1) install"
  say "  2) update"
  say "  3) reinstall"
  say "  4) uninstall"
  case "$(ask "Choose [1]:" 1)" in
    1|install) ACTION=install ;; 2|update) ACTION=update ;; 3|reinstall) ACTION=reinstall ;; 4|uninstall) ACTION=uninstall ;;
    *) die "Invalid choice" ;;
  esac
}

set_tls() { # set_tls mode [name]: one certificate option at most
  [ -z "$TLS_MODE" ] || die "Use only one of $TLS_FLAGS"
  TLS_MODE="$1"
  [ $# -lt 2 ] || { TLS_VALUE="$2"; hm_check_tls_name; }
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      install|update|upgrade|reinstall|uninstall|remove|status) ACTION="$1" ;;
      --method) METHOD="${2:?--method needs a value}"; shift ;;
      --method=*) METHOD="${1#*=}" ;;
      --version) VERSION="${2:?--version needs a value}"; shift ;;
      --version=*) VERSION="${1#*=}" ;;
      --prefix) PREFIX="${2:?--prefix needs a value}"; shift ;;
      --prefix=*) PREFIX="${1#*=}" ;;
      --port) PORT="${2:?--port needs a value}"; shift ;;
      --port=*) PORT="${1#*=}" ;;
      --namespace|-n) NAMESPACE="${2:?--namespace needs a value}"; shift ;;
      --namespace=*) NAMESPACE="${1#*=}" ;;
      --values|-f) VALUES="${2:?--values needs a value}"; shift ;;
      --values=*) VALUES="${1#*=}" ;;
      --domain) DOMAIN="${2:?--domain needs a value}"; shift ;;
      --domain=*) DOMAIN="${1#*=}" ;;
      --ingress-class) INGRESS_CLASS="${2:?--ingress-class needs a value}"; shift ;;
      --ingress-class=*) INGRESS_CLASS="${1#*=}" ;;
      --tls-issuer|--cluster-issuer) set_tls issuer "${2:?$1 needs a value}"; shift ;;
      --tls-issuer=*|--cluster-issuer=*) set_tls issuer "${1#*=}" ;;
      --tls-secret) set_tls secret "${2:?--tls-secret needs a value}"; shift ;;
      --tls-secret=*) set_tls secret "${1#*=}" ;;
      --tls-certresolver) set_tls certresolver "${2:?--tls-certresolver needs a value}"; shift ;;
      --tls-certresolver=*) set_tls certresolver "${1#*=}" ;;
      --letsencrypt) set_tls letsencrypt ;;
      --no-tls) set_tls none ;;
      --acme-email) ACME_EMAIL="${2:?--acme-email needs a value}"; shift ;;
      --acme-email=*) ACME_EMAIL="${1#*=}" ;;
      --purge) PURGE=1 ;;
      -y|--yes) YES=1 ;;
      -h|--help|help) usage; exit 0 ;;
      *) say "Unknown argument: $1"; usage >&2; exit 2 ;;
    esac
    shift
  done
  case "$ACTION" in upgrade) ACTION=update ;; remove) ACTION=uninstall ;; esac
  if [ -z "$TLS_MODE" ] && [ -n "${TEMPLAITOR_CLUSTER_ISSUER:-}" ]; then set_tls issuer "$TEMPLAITOR_CLUSTER_ISSUER"; fi
  hm_check_email

  trap cleanup EXIT
  trap 'exit 130' INT TERM

  if [ "$ACTION" = status ]; then bin_status; dk_status; hm_status; exit 0; fi
  if [ -z "$ACTION" ]; then
    has_tty && [ "$YES" = 0 ] || { usage >&2; exit 2; }
    menu
  fi
  METHOD="${METHOD:-binary}"
  case "$METHOD" in
    binary) pre=bin ;; docker) pre=dk ;; helm|kubernetes|k8s) pre=hm ;;
    *) die "Unknown method: $METHOD (binary · docker · helm)" ;;
  esac
  "${pre}_${ACTION}"
}

main "$@"
