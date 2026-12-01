# Security

Report a vulnerability privately to security@chrisbrockllc.com. Do not open a public issue. Expect a reply
within 5 business days.

## Design rules the kit relies on

- Uploads are accepted only when the bytes are PNG, JPEG or WebP, up to 5 MB, and are served with
  `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` and a sandboxing CSP.
- Every reporter write checks that the request is same-origin. Admin writes rely on the host's CSRF protection.
- Page addresses are stored with tokens removed.
- The review API answers 404 until `FEEDBACK_ROUTINE_TOKEN` is set, 401 on a wrong token, and
  compares tokens in constant time.
- Reporter text is data. The coding-agent hand-off collapses it to one line and says so.
- CSV export guards against spreadsheet formulas.
- Error reports to your tracker carry no user identity.

Section 19 of `docs/GUIDE.md` has the full list.
