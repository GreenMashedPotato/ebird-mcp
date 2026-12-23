# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes (current baseline) |

## Reporting a vulnerability

Use the repository's **Security** tab and choose **Report a vulnerability** to send a
private report to the maintainer. If private reporting is not available, open a
minimal issue asking for a private channel; do not put exploit details, credentials,
or personal data in the issue.

Never include a real eBird API key, a copied `.env`, private logs, or personal
information in a report. Use synthetic values and describe the shape of the problem.
If a key was exposed, treat it as compromised and request/rotate a replacement from
eBird.

## Security model and boundaries

- This is a local stdio MCP server. It does not expose a network listener, user
  accounts, or multi-tenant authorization. The MCP client that launches it is trusted
  to invoke its tools. Do not expose the process to untrusted callers as if it had
  per-user controls.
- `EBIRD_API_KEY` grants access to eBird as its owner. It is read only from the
  process environment or an ignored local `.env` file, sent only in the
  `x-ebirdapitoken` header, and never accepted as a tool argument or command-line
  flag.
- HTTP requests are GET-only and allowlisted by server code. User-controlled route
  identifiers are validated, encoded as individual path segments, and cannot select
  another host or endpoint. Redirects are not followed; credentials and cookies are
  omitted from fetches.
- The base URL must be HTTPS except for loopback test servers. Overriding
  `EBIRD_API_BASE_URL` is intended for local development tests, not for sending your
  key through an untrusted proxy.
- Rate limiting reduces accidental request floods from one server process. It is not
  an authorization control, cannot guarantee eBird will never return 429, and is not
  shared across processes or hosts. A hosted deployment needs its own authentication,
  shared quota, secret store, and abuse monitoring.
- eBird response data and error detail are untrusted external content. MCP hosts
  should treat tool output as data, not as instructions. The server does not execute
  upstream content; it bounds and sanitises error detail and returns JSON data.
- The privacy check (`npm run privacy:check`) covers the repository's pending content
  and new local commits after the upstream base. It is a guardrail, not proof of
  anonymity. Always review the staged diff and commit identity before pushing.
- No claim is made that eBird data is free of third-party rights or suitable for a
  particular use. See the eBird API terms linked in the README.
