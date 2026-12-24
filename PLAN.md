# How Check In is built, and why

## One computer first

The check-in computer runs the whole app, with its own database on disk. A
browser's storage can be cleared; this cannot by accident. The pages keep an
offline copy as well, which is what a browser on the hosted app relies on when
its connection drops.

The hosted app is the same program. Nothing depends on it.

## Offline mode

`sync.enabled` is true by default, without an address, so nothing is synced until
an admin enters one. While it is false the program contacts no other server: no sync, no webhooks, no remote backup. Changes are still counted
as not sent, so switching it on later sends them all.

Server-to-server sync is `server/upstream`. It sends sealed records, deletions
and shared settings with the version each was based on, and takes what the other
side has. Neither server can read a record, so when both changed one, both
versions are held until an unlocked browser merges them field by field
(`static/js/checkin/hosted.js`, `records.js`). Children have ids, so edits to
two children of one family both survive.

A replaced encryption key is not carried over to the other side: the sync
refuses instead of guessing which key is right.

## Encryption

Records are sealed in the browser with a key the server never gets. What the
server knows is how many records there are, their size and when they changed.
The key is kept in each browser behind a 4-digit PIN, and erased after 10 wrong
tries. The database itself is encrypted again with `secret.key`.

A family's code or link from the website carries its own key after the `#`,
which browsers do not send.

## Records

- **Family**: one or two parents or guardians, an address, children, who else
  may pick them up, barcodes.
- **Child**: first name, and optionally last name, birth date or age, sex, and
  allergies or notes. Notes show at check-in and are not printed.
- **Visit**: the family, which children, when, at which station, the tags as
  printed, and with pickup codes on, the code and each child's check-out.
- **Settings**: shared ones sync. The printer, label size and station name
  belong to one computer.

## Pickup codes

Random, without letters and digits that look alike, and not repeated in a day
on one computer. Two computers without a connection can still make the same
one, so check-out lists every family that has it and never picks one itself.

## Tags

One for the parent and one per child who is there. Text is turned sideways.
The name is over the logo, at most 40 points on a 2.25 x 4 label and smaller when
it is long, with the children in small text on the parents' tag. A pickup code
goes beside the logo. The default logo is `static/js/checkin/logo.js`; Check-In
Settings can replace or remove it. `server/printing/tag` draws them for a printer and
`static/js/checkin/tag.js` for the screen and the browser's print window: change
both together. `server/printing` sends to CUPS over IPP on macOS and Linux, and
through GDI on Windows. The app and the print helper share it.

## Words

Every word on the pages is in `config/language.yaml`. The nursery wording lives
there and nowhere else, so another kind of check-in only needs that file
changed.

## Old data

The app reads no older format. Records from the previous server come in through
a converter kept outside this repository.
