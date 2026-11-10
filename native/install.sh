#!/bin/sh
# Register the ICPC coach's helper with Chrome (native messaging), so the
# extension can run your `claude` CLI. No API key: it uses your Claude Code login.
#
#   sh native/install.sh [extension-id]
#
# The extension id defaults to the one Chrome gives an unpacked extension
# loaded from this repo's extension/ folder; Options → ICPC coach shows the
# real one if yours differs. Run it again after moving the repo or after
# reinstalling node or claude. To undo: sh native/install.sh --uninstall
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
NAME="com.leetcode_anki.coach"
DIRS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts
$HOME/Library/Application Support/Google/Chrome Beta/NativeMessagingHosts
$HOME/Library/Application Support/Chromium/NativeMessagingHosts
$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts
$HOME/.config/google-chrome/NativeMessagingHosts
$HOME/.config/chromium/NativeMessagingHosts"

if [ "$1" = "--uninstall" ]; then
  echo "$DIRS" | while IFS= read -r d; do rm -f "$d/$NAME.json"; done
  rm -f "$DIR/coach-host.sh"
  echo "Removed the coach helper."
  exit 0
fi

NODE="$(command -v node || true)"
CLAUDE="$(command -v claude || true)"
[ -n "$NODE" ] || { echo "node isn't on your PATH: install Node 18+ first." >&2; exit 1; }
[ -n "$CLAUDE" ] || { echo "claude isn't on your PATH: install Claude Code and log in first." >&2; exit 1; }
EXT_ID="${1:-$("$NODE" "$DIR/extension-id.mjs" "$DIR/../extension")}"

# Chrome starts helpers with a bare PATH, so the wrapper carries yours.
# (It holds paths on this machine, so it's git-ignored.)
cat > "$DIR/coach-host.sh" <<EOF
#!/bin/sh
export PATH="$(dirname "$CLAUDE"):$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
exec "$NODE" "$DIR/coach-host.mjs" "\$@"
EOF
chmod +x "$DIR/coach-host.sh"

MANIFEST="{
  \"name\": \"$NAME\",
  \"description\": \"LeetCode Anki ICPC coach: runs your claude CLI\",
  \"path\": \"$DIR/coach-host.sh\",
  \"type\": \"stdio\",
  \"allowed_origins\": [\"chrome-extension://$EXT_ID/\"]
}"
n=0
echo "$DIRS" | while IFS= read -r d; do
  parent="$(dirname "$d")"
  [ -d "$parent" ] || continue
  mkdir -p "$d"
  printf '%s\n' "$MANIFEST" > "$d/$NAME.json"
  echo "Registered for $(basename "$parent")"
done
echo "Extension id: $EXT_ID"
echo "Done. Reload the extension in chrome://extensions, then Options → ICPC coach → Ask now."
