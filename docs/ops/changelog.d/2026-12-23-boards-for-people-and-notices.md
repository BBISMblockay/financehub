## 2026-12-23 — Boards for named people; notices off the command bar

- `entities.meta.working_boards` may now be a list of profile ids as well as `'on'`, so "Work on it" can
  be on for some people in a company. It decides who is offered the button; row security is unchanged.
- The canvas's notices stand on top of the Ask SILO bar. On a phone they covered it and ran behind the
  tab bar, because the phone rule came before the base rule and lost to it.
- **SILO follows up on POs.** The question asked `po_vendor_emails` for every column; a signed-in person may read only
  some, so it was refused for everyone since `20261223080000` and the board said nothing. It names its columns now
  (`20261223180000`), the test reads as `authenticated` with production's column grants, and a board that could not read
  what it is following up says so. A Gmail address matches with or without its dots.
