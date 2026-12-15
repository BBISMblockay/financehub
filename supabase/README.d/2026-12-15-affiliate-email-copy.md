## Affiliate emails in the company's own words (20261215210000)

- `affiliate_email_templates` -- one row per email kind for the whole company (`program_id` null) or
  one program. A program's row wins field by field; an empty field keeps SILO's words. Only words:
  the link, code card, numbers and footer stay in `affiliate-mail.mjs` (`COPY_DEFAULTS`,
  `applyMailCopy`), read by `affiliate-invite` and `affiliate-portal` at send time.
- `enabled = false` is refused for the emails an affiliate needs (invite, finish signing up,
  application approved, welcome, portal link, payout paid). A turned-off email is logged
  `skipped` with reason "turned off in Settings".
- Writes: the company-wide row only by a manager not limited to one program; a program's row by
  that program's manager. Reads: managers, their company's rows and the programs they see.
- `affiliate-invite` actions `copy_defaults` and `copy_preview` (`send: true` mails the caller's own
  login address, unlogged) back the editor.
