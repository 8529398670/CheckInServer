# The print helper

A small program for a computer that uses a hosted Check In. The pages come from
the hosted app and send name tags to this program at `http://127.0.0.1:28419`,
which prints them on the label printer. A computer that runs the app itself
does not need it: the app prints.

It answers only the app's own origin. It holds no sign-in, no encryption key
and no records. It holds one token, which the app believes only for
`/api/helper/version` and `/api/helper/binary`: a copy of it fetches the program
and nothing more.

It checks hourly for the build the app lists, downloads it, checks its SHA-512
and restarts. Once an admin revokes its token it stops updating.

Without it, tags open in the browser's print window.

## Installing

**Account**, **Print helper** shows an admin the steps and makes a one-line
command to paste into PowerShell or Terminal. The command carries an install
token that works once, for 15 minutes, so treat it as a secret until then. It
fetches the program, checks it against the SHA-512 the page got, and runs
`install`. The hash and the program come from the same server, so this does not
protect against that server being taken over.

`install` trades that token for a helper token of its own, copies the program
into the account's folder, has the system keep it running, adds a Check In icon
and opens the app. No administrator is needed. Each account on a computer
installs it once, since printers belong to the account.

`docker/Dockerfile` builds it for every system into the app's image.
`scripts/build_helper.sh` does the same into `.run/helpers/`.

## Always running

`server/service` does this for the helper and for the installed app.

| System | Kept running by | Starts | Back after a crash |
|---|---|---|---|
| Windows | The Run key and a scheduled task | At sign-in | Within a minute |
| macOS | A launchd agent | At sign-in | Within seconds |
| Linux | A systemd service of the account | With the computer | Within seconds |

A Linux without systemd starts it at sign-in only.

## Printing

The printer is picked in the app, under **Check-In Settings**. It is remembered
by what lasts about it (its uuid or serial number), so it is still found after
being renamed or plugged into another port.

On macOS and Linux a network printer is asked what paper is in it. A tag goes
on its own size when that is loaded, and otherwise in the middle of the
smallest loaded paper it fits on. On Windows, set the paper in the printer's
preferences to the size of the label.

## Commands

| Command | What it does |
|---|---|
| `install <address> <token>` | Installs it for the app at that address, replacing an older copy |
| `open` | Opens the app in the browser, as the icon does |
| `uninstall` | Removes it and its settings |
| `serve` | Runs it here |
| `keep` | Runs it here unless it already runs |
| `version` | Says which build it is |
| `-folder <path> <command>` | Keeps everything in `<path>`, for trying it out |

Its folder is `%LOCALAPPDATA%\CheckInServer`, `~/Library/Application
Support/CheckInServer` or `~/.config/CheckInServer`. Its log, `helper.log`,
never holds a name or a barcode.
