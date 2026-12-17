const HONEYPOT_PATTERNS = [
  /^\/\.env(?:$|\/|\.)/i,
  /^\/\.git(?:$|\/)/i,
  /^\/\.aws(?:$|\/)/i,
  /^\/\.htaccess$/i,
  /^\/\.htpasswd$/i,
  /^\/wp-admin(?:$|\/)/i,
  /^\/wp-login\.php$/i,
  /^\/wp-content(?:$|\/)/i,
  /^\/xmlrpc\.php$/i,
  /^\/phpmyadmin(?:$|\/)/i,
  /^\/pma(?:$|\/)/i,
  /^\/adminer(?:\.php)?$/i,
  /^\/cgi-bin(?:$|\/)/i,
  /^\/config\.php$/i,
  /^\/backup\.sql$/i,
  /^\/\.well-known\/(?:terraform|secrets)/i,
];

export function isScannerPath(pathname: string): boolean {
  const clean = (pathname || "/").split("?")[0];
  return HONEYPOT_PATTERNS.some((re) => re.test(clean));
}

export interface SecurityHeaderOptions {
  isDev?: boolean;
  isApi?: boolean;
  isHttps?: boolean;
}

export function applySecurityHeaders(
  headers: Headers | { set(name: string, value: string): void; has?(name: string): boolean },
  opts: SecurityHeaderOptions = {}
): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  );
  if (opts.isHttps) {
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  if (opts.isApi) {
    headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    if (!headers.has || !headers.has("Cache-Control")) {
      headers.set("Cache-Control", "no-store");
    }
    return;
  }

  if (!opts.isDev) {
    headers.set(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob:",
        "connect-src 'self' ws: wss:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; ")
    );
  }
}

export function shouldRedirectToHttps(url: URL, protoHeader?: string | null): boolean {
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local")
  ) {
    return false;
  }
  const proto = (protoHeader || url.protocol.replace(":", "")).toLowerCase();
  return proto === "http";
}
