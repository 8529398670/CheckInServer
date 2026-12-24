# Installing Check In

## The check-in computer

Windows, macOS or Linux. `scripts/build.sh` makes one program for each, in
`dist/`. Copy the right one to the computer. Connect the label printer first,
and check that the computer can print to it.

1. Install it. On Windows, open the file. On macOS and Linux, run it in a
   terminal with `install` after its name, for example:

   ```bash
   ./check-in-server_<version>_darwin_arm64 install
   ```

   It copies itself into your account, starts by itself at sign-in from then
   on, and adds a Check In icon. It asks for no administrator password. The
   programs are not signed, so Windows or macOS may ask whether to run one that
   was downloaded.

   From a checkout of this repository, on a computer with
   [Go](https://go.dev/dl/), one command builds it and installs it:
   `scripts/install.sh`, or `scripts\install.bat` on Windows. Run it again to
   update.
2. The browser opens, signed in as the owner. Under **Encryption Key**, make
   the key and save a copy of it somewhere safe, away from this computer.
   Nobody can read the families without it.
3. Choose a PIN. It unlocks the records in this browser.
4. Under **Check-In Settings**, pick the printer and the label size, and press
   **Print a Test Tag**. The defaults fit a DYMO 2.25 x 4 inch name tag.

It is then at http://127.0.0.1:28417, and only this computer can open it.

After a restart it starts by itself: at sign-in on Windows and macOS, and before
that on Linux with systemd. For a Windows or macOS computer that must come back
with nobody there, switch on the system's automatic sign-in.

| Command | What it does |
|---|---|
| `install` | Installs it, or puts a newer build in place of the old one. The data stays. |
| `open` | Opens it in the browser, as the icon does |
| `sign-in` | Opens it signed in as the owner, when the sign-in was lost |
| `uninstall` | Removes the program and leaves the data |

Everything is in `~/.config/check-in-server/` (on Windows, in your user
folder): the database, `secret.key`, `config.yaml`, daily backups in
`backups/`, and `service.log`. Copy `backups/` and `secret.key` to another
disk now and then. A backup cannot be opened without `secret.key`, nor the
families in it without the encryption key from step 2.

To put a backup back, end the program and run it with
`manage restore -from <file> -yes`.

## Pickup codes

Under **Check-In Settings**, **Pickup Codes**, an admin chooses:

- **No codes**: plain name tags. The default.
- **Code on the tags**: the same short code on the parent's tag and each child's.
- **Codes and check-out**: the same, and the **Here Now** screen, which finds the
  children by code and saves when they left and with whom.

## The hosted app

Only needed to see the records from elsewhere, to check in on more than one
computer, or for families' own links on the website. It is the same app in
Docker, on a computer that is always on, behind HTTPS.

1. Run `docker/run.sh`. The first time, it writes `config/config.yaml` and
   `config/secret.key` and stops.
2. In `config/config.yaml`, under `server:`, set:

   ```yaml
   public_url: https://app.example.org
   secure_cookies: true
   trust_proxy: true
   ```

   `trusted_proxies` fits Cloudflare Tunnel running on the same host.
3. Point the proxy or tunnel at `http://127.0.0.1:28417`. Use an address that
   is hard to guess, and keep it private.
4. Run `docker/run.sh` again. `docker/login.sh` prints a login link.
5. Do not make an encryption key there. Syncing brings the one from the
   check-in computer.

`docker/update.sh` fetches and starts a newer version.

## Connecting it to the hosted app

1. In the hosted app, make an access key: **Account**, **API Keys**, admin role.
2. On the check-in computer, open **Sync** as an admin, enter the hosted app's
   address and that key, and save. Syncing itself is on already.

If the hosted app already has an encryption key, do this before making one on
the check-in computer. It takes the hosted app's.

Everything saved so far is sent, and changes go both ways from then on. An
interrupted sync carries on where it stopped. If the same record was changed in
both places, it is merged the next time a browser on the check-in computer is
unlocked.

Switching it off stops all contact at once. What changes meanwhile is sent when
it is switched on again.

A hosted app that already has a different encryption key is refused, and
nothing is sent. The same happens after the key is replaced on one side only.

## Other check-in computers

They open the hosted app in their browser. To print straight to a label
printer they need the print helper: **Account**, **Print helper** shows the
steps. Without it, tags open in the browser's print window.

## The public website

It runs beside the hosted app, as a container that has none of its data.

1. Run `docker/website-key.sh`. It puts the public half of a key in
   `config.yaml` and prints the private half once.
2. In `config.yaml`, set `website.enabled: true`. A logo can go in
   `config/logo.png`.
3. Run `docker/run.sh`, then `docker/run_site.sh`.
4. Point the public address at `http://127.0.0.1:28418`.
5. In the app, unlocked and signed in as the owner, under **Settings**, enter the private half under
   **Website Key**, and the website's address as **Public Site Address**.

Families sign up on their phone and show the code at the desk. That works in
offline mode too. Their own links, for changing their details at home, need
syncing.
