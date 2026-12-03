// The dev server answers on several hosts (localhost, 127.0.0.1, [::1] and the
// LAN address); browsers send whichever host they were opened with as Origin.
// All of them mean "this development server's own browser", so proxied writes
// must translate any of them to the API origin instead of dropping the header
// and letting the backend reject the request with 403.
function trustedDevOrigins(urls, protocol) {
  const origins = new Set();
  for (const key of ["localUrlForBrowser", "lanUrlForBrowser"]) {
    const value = urls && urls[key];
    if (!value) continue;
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      continue;
    }
    const hosts = [parsed.hostname];
    if (parsed.hostname === "localhost") hosts.push("127.0.0.1", "[::1]");
    if (parsed.hostname === "127.0.0.1") hosts.push("localhost", "[::1]");
    for (const host of hosts) {
      origins.add(`${protocol}://${host}${parsed.port ? `:${parsed.port}` : ""}`);
    }
  }
  return origins;
}

function createOriginTranslator(trustedOrigins, apiOrigin) {
  return (origin) => (origin && trustedOrigins.has(origin) ? apiOrigin : null);
}

module.exports = { trustedDevOrigins, createOriginTranslator };