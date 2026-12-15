## 2026-12-15 — Affiliate emails editable (Studio testing page ▸ Settings ▸ Emails)

- New table `affiliate_email_templates` (20261215210000): a company's own subject, heading, body and button
  label for each email SILO sends affiliates, company-wide or per program, with an on/off for the optional ones.
- `affiliate-invite` and `affiliate-portal` read it at send time and fall back to SILO's words; a turned-off
  email is logged as skipped. New actions `copy_defaults` / `copy_preview` (preview, Send me a test to your own login).
- Studio testing page: Settings ▸ Emails lists every email with Edit, preview, Reset and Send me a test.
