#!/bin/sh
# Installs YellowCode: curl -fsSL https://raw.githubusercontent.com/ardasarico/YellowCode/main/install.sh | bash -s [stable|beta|<version>]
set -eu

# Nothing runs until the last line, so a download that was cut off does nothing.

REPO="ardasarico/YellowCode"
CHANNELS_URL="${YELLOWCODE_CHANNELS:-https://raw.githubusercontent.com/$REPO/main/release/channels.json}"
DOWNLOADS_URL="${YELLOWCODE_DOWNLOADS:-https://github.com/$REPO/releases/download}"
# YELLOWCODE_HOME relocates the folder, as it does for the app; a value that is not an absolute path is ignored.
case "${YELLOWCODE_HOME:-}" in
  /*) HOME_DIR="$YELLOWCODE_HOME" ;;
  *) HOME_DIR="$HOME/.yellowcode" ;;
esac
BIN_DIR="$HOME/.local/bin"

# The terminal's own colors, and only when the output is a terminal.
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then
  esc=$(printf '\033')
  bold="${esc}[1m" dim="${esc}[2m" accent="${esc}[33m" good="${esc}[32m" bad="${esc}[31m" plain="${esc}[0m"
else
  esc="" bold="" dim="" accent="" good="" bad="" plain=""
fi

fail() {
  echo "  ${bad}✗${plain} yellowcode install: $1" >&2
  exit 1
}

step() {
  printf '  %s✓%s %-10s  %s%s%s\n' "$good" "$plain" "$1" "$dim" "$2" "$plain"
}

fetch() {
  curl -fsSL --retry 2 "$1" -o "$2" || fail "couldn't download $1"
}

megabytes() {
  awk -v bytes="$1" 'BEGIN { printf "%.1f", bytes / 1048576 }'
}

# Downloads like fetch, under a line that shows how far it is; the line is gone once it ends.
download() {
  if [ -z "$esc" ]; then
    fetch "$1" "$2"
    return
  fi
  total=$(curl -fsSLI "$1" 2>/dev/null | awk 'tolower($1) == "content-length:" { size = $2 } END { print size + 0 }')
  curl -fsSL --retry 2 "$1" -o "$2" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    got=0
    [ -f "$2" ] && got=$(wc -c <"$2")
    awk -v got="$got" -v total="$total" -v on="$accent" -v off="$dim" -v plain="$plain" 'BEGIN {
      if (total <= 0) { printf "\r\033[2K  %s%.1f MB%s", off, got / 1048576, plain; exit }
      filled = int(got * 30 / total)
      for (i = 0; i < 30; i++) bar = bar (i == 0 ? on : "") (i == filled ? plain off : "") "━"
      printf "\r\033[2K  %s%s  %s%.1f / %.1f MB%s", bar, plain, off, got / 1048576, total / 1048576, plain
    }'
    sleep 0.1
  done
  printf '\r\033[2K'
  wait "$pid" || fail "couldn't download $1"
}

sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    sha256sum "$1" | cut -d ' ' -f 1
  fi
}

# 1 when $1 is a newer version than $2, in semver's order: 1.0.0-beta.2, 1.0.0-beta.10, 1.0.0-rc.1, 1.0.0.
newer() {
  LC_ALL=C awk -v a="$1" -v b="$2" '
    function core(v) { sub(/-.*/, "", v); return v }
    function pre(v) { return index(v, "-") ? substr(v, index(v, "-") + 1) : "" }
    BEGIN {
      split(core(a), x, "."); split(core(b), y, ".")
      for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) { print (x[i] + 0 > y[i] + 0); exit }
      p = pre(a); q = pre(b)
      if (p == "" || q == "") { print (p == "" && q != "" ? 1 : 0); exit }
      n = split(p, x, "."); m = split(q, y, ".")
      for (i = 1; i <= n && i <= m; i++) {
        if (x[i] "" == y[i] "") continue
        xn = x[i] ~ /^[0-9]+$/; yn = y[i] ~ /^[0-9]+$/
        if (xn && yn) print (x[i] + 0 > y[i] + 0)
        else if (xn || yn) print (yn ? 1 : 0)
        else print (x[i] "" > y[i] "")
        exit
      }
      print (n > m ? 1 : 0)
    }'
}

# A field of a channel's entry in channels.json, which tools/release.ts writes with two-space indents.
field() {
  awk -v channel="$1" -v key="$2" '
    $0 ~ "^  \"" channel "\": \\{" { inside = 1; next }
    inside && /^  [}]/ { exit }
    inside && $0 ~ "\"" key "\": \"" { sub(".*\"" key "\": \"", ""); sub("\".*", ""); print; exit }
  ' "$3"
}

# The url or sha256 of a platform's file in a channel's entry.
asset() {
  awk -v channel="$1" -v platform="$2" -v key="$3" '
    $0 ~ "^  \"" channel "\": \\{" { inside = 1; next }
    inside && /^  [}]/ { exit }
    inside && $0 ~ "\"" platform "\": \\{" { found = 1; next }
    found && $0 ~ "\"" key "\": \"" { sub(".*\"" key "\": \"", ""); sub("\".*", ""); print; exit }
  ' "$4"
}

# The channel whose release $1 gets: beta also takes stable, so it never trails it.
newest() {
  if [ "$1" = beta ]; then
    stable=$(field stable version "$2")
    beta=$(field beta version "$2")
    if [ -n "$beta" ] && { [ -z "$stable" ] || [ "$(newer "$beta" "$stable")" = 1 ]; }; then
      echo beta
      return
    fi
  fi
  echo stable
}

main() {
  want="${1:-stable}"

  case "$(uname -s)" in
    Darwin) os=darwin system=macOS ;;
    Linux) os=linux system=Linux ;;
    *) fail "YellowCode runs on macOS and Linux; on Windows, install it in WSL" ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) cpu=arm64 ;;
    x86_64 | amd64) cpu=x64 ;;
    *) fail "no build for $(uname -m)" ;;
  esac
  # A shell running under Rosetta reports x86_64 on an Apple silicon Mac.
  if [ "$os" = darwin ] && [ "$cpu" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
    cpu=arm64
  fi
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    fail "musl-based Linux (like Alpine) is not supported yet"
  fi
  platform="$os-$cpu"
  file="yellowcode-$platform.tar.gz"

  command -v curl >/dev/null 2>&1 || fail "needs curl"
  # Only the user's own, when it is made here: settings, memory and sessions go in it.
  [ -d "$HOME_DIR" ] || { mkdir -p "$HOME_DIR" && chmod 700 "$HOME_DIR"; }
  mkdir -p "$HOME_DIR/versions" "$BIN_DIR"
  work=$(mktemp -d "$HOME_DIR/.install-XXXXXX")
  trap 'rm -rf "$work"' EXIT

  hold=""
  case "$want" in
    stable | beta)
      channel="$want"
      fetch "$CHANNELS_URL" "$work/channels.json"
      pick=$(newest "$channel" "$work/channels.json")
      version=$(field "$pick" version "$work/channels.json")
      [ -n "$version" ] || fail "there is no $want release yet"
      url=$(asset "$pick" "$platform" url "$work/channels.json")
      expected=$(asset "$pick" "$platform" sha256 "$work/channels.json")
      ;;
    *)
      version="${want#v}"
      case "$version" in *-*) channel=beta ;; *) channel=stable ;; esac
      url="$DOWNLOADS_URL/v$version/$file"
      printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' ||
        fail "$want is not stable, beta or a version like 1.2.3"
      found=0
      status=$(curl -sSL --retry 2 -w '%{http_code}' "$DOWNLOADS_URL/v$version/SHA256SUMS" -o "$work/SHA256SUMS" 2>/dev/null) || found=$?
      # 37: a local file that is not there.
      if [ "$status" = 404 ] || [ "$found" = 37 ]; then fail "there is no release $version"; fi
      if [ "$found" != 0 ] || [ "$status" -ge 400 ]; then fail "couldn't download $DOWNLOADS_URL/v$version/SHA256SUMS"; fi
      expected=$(awk -v name="$file" '$2 == name { print $1 }' "$work/SHA256SUMS")
      # As after "yellowcode update <version>", the updater must not go straight back: it waits for a release newer than
      # the channel's newest and than the version left behind (holdBelow in src/update/apply.ts).
      fetch "$CHANNELS_URL" "$work/channels.json"
      left=$(readlink "$BIN_DIR/yellowcode" 2>/dev/null | sed -n 's|.*/versions/\([^/]*\)/yellowcode$|\1|p')
      for other in "$(field "$(newest "$channel" "$work/channels.json")" version "$work/channels.json")" "$left"; do
        if [ -n "$other" ] && [ "$(newer "$other" "${hold:-$version}")" = 1 ]; then hold="$other"; fi
      done
      ;;
  esac
  [ -n "$expected" ] || fail "no checksum for $file in $version"

  echo
  echo "  ${accent}●${plain} ${bold}YellowCode $version${plain}  ${dim}$system $cpu · $channel${plain}"
  echo
  download "$url" "$work/$file"
  step Downloaded "$(megabytes "$(wc -c <"$work/$file")") MB"
  [ "$(sha256 "$work/$file")" = "$expected" ] || fail "$file does not match its checksum; nothing was installed"
  mkdir "$work/unpacked"
  tar -xzf "$work/$file" -C "$work/unpacked"
  [ -f "$work/unpacked/yellowcode" ] || fail "$file holds no yellowcode binary"
  chmod +x "$work/unpacked/yellowcode"
  step Verified sha256

  target="$HOME_DIR/versions/$version"
  rm -rf "$target"
  mv "$work/unpacked" "$target"
  ln -s "$target/yellowcode" "$work/link"
  mv -f "$work/link" "$BIN_DIR/yellowcode"
  printf '{ "method": "script", "channel": "%s" }\n' "$channel" >"$HOME_DIR/install.json"
  # What the app saved about an update it had ready no longer holds either.
  rm -f "$HOME_DIR/update-hold.json" "$HOME_DIR/update-state.json"
  if [ -n "$hold" ]; then printf '{"version":"%s"}' "$hold" >"$HOME_DIR/update-hold.json"; fi

  step Installed "~${BIN_DIR#"$HOME"}/yellowcode"
  echo
  case ":$PATH:" in
    *":$BIN_DIR:"*) echo "  Run ${accent}yellowcode${plain} to start." ;;
    *)
      case "$(basename "${SHELL:-sh}")" in
        zsh) hint="echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.zshrc" ;;
        bash) hint="echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc" ;;
        fish) hint="fish_add_path ~/.local/bin" ;;
        *) hint="add $BIN_DIR to PATH in your shell's startup file" ;;
      esac
      echo "  ${accent}⚠${plain} ~${BIN_DIR#"$HOME"} is not on your PATH. To add it:"
      echo "    ${accent}$hint${plain}"
      ;;
  esac
  echo
}

# The braces make a cut line a syntax error instead of a run without its arguments.
{ main "$@"; }
