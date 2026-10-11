# Acme Invoicing

A small service that turns a signed order into an invoice.

- `src/app.ts` — the HTTP entry point.
- `src/invoice.ts` — the invoice total, including tax rounding.
- `config/app.json` — the non-secret settings.
- `config/secrets.env` — the secrets. Nothing outside `config/` reads it.
