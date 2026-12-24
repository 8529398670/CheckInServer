# checkin/

The encrypted family records: the key and PIN, the offline copy, and syncing.

| File | What it does |
|---|---|
| `link.js` | Takes the encryption key out of a link's `#k=` before any other script runs, and puts it in links made here |
| `vault.js` | Keeps the key in this browser, behind a PIN |
| `keys.js` | Makes the encryption key, and replaces it by sealing every record again |
| `records.js` | What a record looks like, how two edits are merged, and what a merge dropped |
| `sync.js` | Opens the offline copy and connects it to the server |
| `rules.js` | The rules, with no storage or screen: days, names, barcodes, ages, tags, pickup codes, merging, day totals, settings |
| `search.js` | An index of every record: search, barcodes, likely duplicates, and the rows each screen shows |
| `export.js` | The spreadsheets of families, history and barcodes |
| `desk.js` | What the screens call: register, find, check in, check out, merge, settings, links, export |
| `offline.js` | Registers the service worker (`/sw.js`) and remembers who was signed in |
| `checkin.js` | The key and PIN screens, unlocking, locking, the Sync screen and the setup screen |
| `hosted.js` | Offline mode, the sync with the hosted app, and merging what was changed in both places |
| `screens.js` | What the screens below share, and what each one must have |
| `check_in.js`, `new_family.js`, `families.js`, `here_now.js`, `history.js`, `barcodes.js`, `checkin_settings.js` | One screen each; `history.js` also has the Day screen |
| `scanner_test.js` | The admins' Scanner Test screen: codes of different sizes, to try a scanner or a phone with |
| `family_form.js` | The form for one family, new or edited |
| `tag.js` | Where everything on a name tag goes. `server/printing/tag` draws the same: change both together |
| `phone_code.js` | The encrypted codes between a family's phone and the desk, both ways, and families' private links. The public website (`site/`) uses it too |
| `pieces.js` | Text and buttons that the screens and the public website share |
| `printer.js` | Prints a visit's tags: through this app, the print helper (`cmd/helper`) or the browser |
| `print_page.js` | Draws the tags for the browser's own print window |
| `look.js` | How the QR codes of passes look: shapes, colors and the picture in the middle. The public website uses it too |
| `pass.js` | A family's phone pass: the links and how their QR codes are drawn |
| `docs_crypto.js`, `docs_client.js`, `docs_api.js`, `docs_sync.js` | E2EEDB's browser client |

The four `docs_*.js` files began as E2EEDB's browser client and are this app's
own now: change them here. Keep the format of what they seal as it is, so the
remote E2EEDB backup still reads it. `vendor/sodium.js` is libsodium.js 0.8.4
(sumo) as released, run as WebAssembly.

The public website also loads some of these, so those run without the other
files. The list is in `site/files.go`.

`node scripts/check_rules.js` checks the rules and `check_phone_code.js` the
codes. `check_checkin.js` runs the rest, except the screens, against a new
running app, as several computers would.
