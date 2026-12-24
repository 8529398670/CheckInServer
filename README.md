# Check In

A check-in server for a children's nursery, or anything else that checks people
in and prints name tags. One program runs on the check-in computer, keeps its
own records and prints the tags. It needs no internet.

- Scan a family's barcode, or search for any parent's or child's name.
- Each child who is there gets a name tag, and so does the parent.
- Print to any label printer the computer has, on any label size.
- Pickup codes, and checking children out again, can be switched on.
- Family records are encrypted in the browser. The server stores them and
  cannot read them.
- It works without a hosted copy. Once an admin enters the address and access key
  of one, everything saved so far is sent and both stay up to date. Offline mode
  switches that off.
- An optional public website lets families sign up before they come.

[INSTALL.md](INSTALL.md) covers setting it up. [PLAN.md](PLAN.md) covers why it
is built this way. The API is listed in [config/api.md](config/api.md), and its
MCP tools in [config/mcp.md](config/mcp.md).

## Parts

| Folder | What it is |
|---|---|
| `main.go`, `server/` | The app: a Go program with the pages built in |
| `static/` | The pages: plain HTML, CSS and JavaScript, no build step |
| `static/js/checkin/` | Everything about families and check-ins ([README](static/js/checkin/README.md)) |
| `cmd/helper/` | The print helper, for a computer that uses a hosted app ([README](cmd/helper/README.md)) |
| `site/` | The public website |
| `config/` | Defaults, every word on the pages (`language.yaml`), and the API docs |
| `docker/` | Running the hosted app and the website |

## Working on it

```bash
scripts/run.sh
```

builds it and runs it at http://127.0.0.1:28417, with its settings in
`config/config.yaml`. `scripts/login.sh` prints a login link.
`scripts/install.sh` (`scripts\install.bat` on Windows) builds it and installs it
for your account, so that it starts by itself from then on.

| Command | What it checks |
|---|---|
| `go vet ./... && go test ./...` | The Go side |
| `node scripts/check_rules.js` | Days, names, ages, tags, pickup codes, merging |
| `node scripts/check_phone_code.js` | The codes between a family's phone and the desk |
| `node scripts/check_words.js` | That every word the pages ask for is in `language.yaml` |
| `node scripts/check_themes.js` | That every theme can be read |
| `node scripts/check_checkin.js` | The records and syncing, against a running app (its first lines say how) |

After changing a route, run `scripts/api_docs.sh`. After changing
`config/defaults.yaml`, run `go run . config example`.
