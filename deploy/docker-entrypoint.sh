#!/bin/sh
# Prepares the data folder and gives up the rights of root before anything else runs.
set -eu

fail() {
  echo "$1" >&2
  exit 1
}

if [ "$(id -u)" = 0 ]; then
  for id in "$PUID" "$PGID"; do
    case "$id" in
      '' | *[!0-9]* | 0*) fail "PUID and PGID have to be numbers above 0, for example 568." ;;
    esac
  done
  # Only Stackr's own data. The folders with films and series keep their owner.
  chown -R "$PUID:$PGID" "$DATA_DIR" || true
  exec setpriv --reuid "$PUID" --regid "$PGID" --clear-groups --no-new-privs "$0" "$@"
fi

[ -w "$DATA_DIR" ] || fail "The folder mounted at $DATA_DIR cannot be written to by user $(id -u). Give it to that user, or set PUID and PGID to its owner."
# The group can change files in the library too, for example Jellyfin or Sonarr.
umask 002
exec "$@"
