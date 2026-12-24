#!/usr/bin/env bash
# Build the app from this checkout and install it for this account, so that it
# starts by itself from then on.
#
#   scripts/install.sh      install it, or put a newer build in place of the
#                           installed one (its data stays)
#
# The installing itself is the program's own `install` command
# (server/local/local.go). It starts at boot on Linux with systemd, and at
# sign-in on macOS and on Linux without it. To remove it:
#
#   ~/.config/check-in-server/program/check-in-server uninstall
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

source scripts/lib.sh

if [ "$( id -u )" = "0" ]; then
  echo "ERROR: run this as the account that will use the app, without sudo." >&2
  echo "       It installs for one account and needs no administrator." >&2
  exit 1
fi

# This happens before anything is stopped, so a build error leaves an
# installed copy running untouched.
build_binary

# Read from / so that these are the installed copy's settings, not those in
# this checkout's config/.
if ! INSTALLED="$( cd / && "$BINARY" config shell server )"; then
  echo "" >&2
  echo "ERROR: the installed copy's config above does not validate. Fix it and re-run." >&2
  exit 1
fi
eval "$INSTALLED"

# scripts/run.sh keeps its key in this checkout's config/, but by default its
# database is in the same folder as the installed copy's.
if [ "$database_exists" = "true" ] && [ "$secret_exists" != "true" ]; then
  echo "ERROR: ${database} exists, but its key ${secret_file} does not." >&2
  echo "       A new key cannot read that database, so nothing was installed." >&2
  echo "" >&2
  echo "       If scripts/run.sh made the database, its key is in $( pwd )/config/secret.key:" >&2
  echo "       copy it to ${secret_file} to keep the data. Otherwise restore the key" >&2
  echo "       from your backup, or move the database away to start empty." >&2
  exit 1
fi

# A copy scripts/run.sh started would hold the port and the database.
stop_our_server

exec "$BINARY" install
