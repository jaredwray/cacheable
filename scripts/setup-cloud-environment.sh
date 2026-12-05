#!/usr/bin/env bash
# setup-cloud-environment.sh — Aikido Safe Chain bootstrap for Codespaces, Cursor Cloud Agents,
# Claude Code on the web, and Codex cloud.
#
# Fail closed: never install dependencies unless Safe Chain shims are on PATH.
# Copied into the target repo as scripts/setup-cloud-environment.sh.

set -euo pipefail

export SAFE_CHAIN_VERSION="1.5.26"
SAFE_CHAIN_INSTALLER_SHA256="9e4af7107f06d9c0d758cb08fb36804c2af88e24972f3a9d3f8c2bd0ca002adf"
SAFE_CHAIN_INSTALLER_URL="https://github.com/AikidoSec/safe-chain/releases/download/${SAFE_CHAIN_VERSION}/install-safe-chain.sh"
SAFE_CHAIN_SHIMS="${HOME}/.safe-chain/shims"
SAFE_CHAIN_BIN="${HOME}/.safe-chain/bin"

persist_shim_path() {
  local rc="$1"
  local line="export PATH=\"${SAFE_CHAIN_SHIMS}:${SAFE_CHAIN_BIN}:\$PATH\""
  if [[ -f "$rc" ]] && grep -Fqx -- "$line" "$rc"; then
    return 0
  fi
  mkdir -p "$(dirname "$rc")"
  printf '\n# Aikido Safe Chain shims\n%s\n' "$line" >> "$rc"
}

# Claude Code starts each Bash command from a shell snapshot taken at launch, not the rc files,
# and runs CLAUDE_ENV_FILE before every command instead. A failed SessionStart hook does not stop
# the session, so the shims go on its PATH before anything here can fail, holding stubs that
# refuse to run until Safe Chain's setup-ci replaces them.
if [[ -n "${CLAUDE_ENV_FILE:-}" ]]; then
  mkdir -p "$SAFE_CHAIN_SHIMS"
  for cmd in npm npx pnpm pnpx pip pip3 pipx uv uvx poetry pdm; do
    if [[ ! -e "${SAFE_CHAIN_SHIMS}/${cmd}" ]]; then
      printf '#!/bin/sh\necho "error: Safe Chain is not set up, so %s is blocked; run bash ./scripts/setup-cloud-environment.sh" >&2\nexit 1\n' \
        "$cmd" > "${SAFE_CHAIN_SHIMS}/${cmd}"
      chmod +x "${SAFE_CHAIN_SHIMS}/${cmd}"
    fi
  done
  # `python -m pip` never reaches the pip stub, so python and python3 get one that runs Python
  # but refuses a package manager run as a module.
  python_stub=$(cat <<'STUB'
#!/usr/bin/env bash
shims="__SHIMS__"
blocked() {
  echo "error: Safe Chain is not set up, so __CMD__ -m $1 is blocked; run bash ./scripts/setup-cloud-environment.sh" >&2
  exit 1
}
block_module() {
  case "${1%%.*}" in pip | pipx | uv | poetry | pdm) blocked "$1" ;; esac
}
# Read a combined short option from left to right.
# -W and -X consume the rest of that token.
prev=""
for arg in "$@"; do
  case "$prev" in
    -m)
      block_module "$arg"
      break
      ;;
    -W | -X)
      prev=""
      continue
      ;;
  esac
  case "$arg" in
    -c | --)
      break
      ;;
    -W | -X)
      prev="$arg"
      ;;
    -[!-]*)
      rest="${arg#-}"
      prev=""
      while [[ -n "$rest" ]]; do
        ch="${rest:0:1}"
        rest="${rest:1}"
        case "$ch" in
          m)
            if [[ -n "$rest" ]]; then
              block_module "$rest"
              break 2
            fi
            prev="-m"
            break
            ;;
          c)
            break 2
            ;;
          W | X)
            if [[ -z "$rest" ]]; then
              prev="-$ch"
            fi
            break
            ;;
        esac
      done
      ;;
    # This long option takes the next token. The scan then continues.
    --check-hash-based-pycs)
      prev="-X"
      ;;
    -*)
      prev=""
      ;;
    *)
      break
      ;;
  esac
done
real=$(PATH="${PATH//"$shims":/}"; command -v __CMD__)
if [[ -z "$real" || "$real" == "$shims/__CMD__" ]]; then
  echo "error: could not find __CMD__ outside the Safe Chain shims" >&2
  exit 1
fi
exec "$real" "$@"
STUB
  )
  python_stub=${python_stub//__SHIMS__/$SAFE_CHAIN_SHIMS}
  for cmd in python python3; do
    if [[ ! -e "${SAFE_CHAIN_SHIMS}/${cmd}" ]]; then
      printf '%s\n' "${python_stub//__CMD__/$cmd}" > "${SAFE_CHAIN_SHIMS}/${cmd}"
      chmod +x "${SAFE_CHAIN_SHIMS}/${cmd}"
    fi
  done
  persist_shim_path "$CLAUDE_ENV_FILE"
fi

if git_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  cd "$git_root"
fi

if [[ ! -f pnpm-lock.yaml ]]; then
  echo "error: pnpm-lock.yaml is required; refusing to install without a frozen lockfile" >&2
  exit 1
fi

if ! command -v pnpm >/dev/null \
  && [[ -f package.json ]] \
  && grep -q '"packageManager"' package.json \
  && command -v corepack >/dev/null; then
  mkdir -p "$SAFE_CHAIN_BIN"
  corepack enable --install-directory "$SAFE_CHAIN_BIN" pnpm
  export PATH="${SAFE_CHAIN_BIN}:${PATH}"
fi

if ! command -v pnpm >/dev/null; then
  echo "error: pnpm is required on PATH before Safe Chain can wrap it" >&2
  exit 1
fi

installer=$(mktemp)
trap 'rm -f "$installer"' EXIT

curl -fsSL "$SAFE_CHAIN_INSTALLER_URL" -o "$installer"
echo "${SAFE_CHAIN_INSTALLER_SHA256}  ${installer}" | sha256sum -c -

# NVM auto-selects from the current directory when sourced. Run outside the
# repository so .nvmrc cannot break the installer's optional legacy scan.
(
  cd /
  sh "$installer" --ci
)

export PATH="${SAFE_CHAIN_SHIMS}:${SAFE_CHAIN_BIN}:${PATH}"

persist_shim_path "${HOME}/.profile"
persist_shim_path "${HOME}/.bashrc"
persist_shim_path "${HOME}/.zshrc"

if [[ -n "${GITHUB_PATH:-}" ]]; then
  printf '%s\n' "$SAFE_CHAIN_SHIMS" >> "$GITHUB_PATH"
  printf '%s\n' "$SAFE_CHAIN_BIN" >> "$GITHUB_PATH"
fi

pnpm safe-chain-verify
pnpm install --frozen-lockfile
