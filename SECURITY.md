# Security & Firewall Architecture — GM Gigmails

This document describes the transport, application, and abuse-mitigation controls protecting GM Gigmails on both Cloudflare Workers (`GigmailsDO`) and Node.js (`server.ts`).

## 1. Transport & HTTP Security Headers
All API responses (and HTML responses served in Node) attach hardened response headers (`server/security.ts` and `server/app.ts`):
- **HTTPS Enforcement**: In production behind TLS-terminating proxies (`x-forwarded-proto: http` on non-localhost hosts), requests are redirected to HTTPS (`301`).
- **Strict-Transport-Security**: `max-age=31536000; includeSubDomains` when served over HTTPS.
- **Content-Security-Policy**: Restricts scripts, styles, fonts, images (`self` / `data:` / `blob:`), WebSocket connections (`ws:` / `wss:`), and disallows framing (`frame-ancestors 'none'`).
- **X-Frame-Options**: `DENY`
- **X-Content-Type-Options**: `nosniff`
- **Referrer-Policy**: `strict-origin-when-cross-origin`
- **Permissions-Policy**: Disables unused hardware capabilities (`camera=(), microphone=(), geolocation=()`).

## 2. Basic Firewall, Honeypot Paths & IP Blocking
`server/security.ts` + SQLite table `blocked_ips`:
- **Scanner & Honeypot Detection**: Requests probing common exploit/scanner paths (`.env`, `.git/*`, `wp-login.php`, `wp-admin/*`, `phpmyadmin`, `xmlrpc.php`, `.htaccess`, etc.) or excessive abuse trigger temporary IP blocks with exponential backoff recorded in `blocked_ips`.
- **Fail-Safe Whitelists**: Loopback addresses (`127.0.0.1`, `::1`) and empty/untrusted local preview headers are never permanently locked out by automated scanner rules.
- **Admin Controls**: Admins can inspect active blocks, manually block an IP/subnet with a reason, or immediately unblock an IP via `GET /api/admin/blocked-ips`, `POST /api/admin/blocked-ips/block`, and `POST /api/admin/blocked-ips/unblock` (UI in **Admin → Settings → Firewall & Blocked IPs**).

## 3. Authentication, Rate Limiting & Session Revocation
- **Scoped Rate Limiting**: Independent per-IP sliding/fixed windows limit auth attempts, write mutations, payment submissions, and general API bursts (`rate_limits` table / in-memory cleanup).
- **Per-Account Lockout Without Enumeration**: Repeated failed logins throttle/lock the target account temporarily while returning generic authentication failure responses so attackers cannot enumerate registered emails.
- **Password Change & Account Suspension**:
  - `POST /api/auth/change-password` verifies the current password, validates password strength, updates the scrypt hash, revokes all prior Bearer sessions and active WebSockets for that account, and issues one fresh Bearer token.
  - Admin suspension (`POST /api/admin/users/:email/suspend`) immediately revokes all active sessions and disconnects WebSockets for that user.
- **Single-Use WebSocket Tickets**: WebSockets authenticate via short-lived, single-use `/api/ws-ticket` codes instead of passing Bearer tokens in query strings.

## 4. Input Validation, IDOR & Upfront-Fee Scam Protection
- **Strict JSON Content-Type**: Mutation endpoints require `application/json`, strip unsafe ASCII control characters, and apply Unicode NFC normalization (`server/security.ts`).
- **Strict Category Validation**: `POST /api/gigs` resolves categories exclusively against canonical `CATS` or admin-approved `mod.types` (`resolveExactCategory`), rejecting unknown/empty categories with `400`.
- **Upfront-Fee Scam Screening**: Listings matching upfront registration/visa/processing/interview fee patterns (`hasUpfrontFeeScam`) are blocked (`400`) on submission, and every inbox/compose/detail view displays the non-dismissible `SAFETY_JOB_FEE_NOTICE`.
- **IDOR Checks**: Gig messages (`POST /api/gigs/:id/messages`) verify participant identity (`ownerEmail`, admin, or existing thread applicant/sender) and recipient validity before persisting or broadcasting.

## 5. Bearer Token CSRF Posture
API authentication uses explicit `Authorization: Bearer <token>` headers rather than ambient cookies, preventing cross-site form/cookie CSRF attacks across origins.
