var SITE = "https://baletisauvage.github.io";
var headers =   (x = {}) => ({
    "Access-Control-Allow-Origin": SITE,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token",
    "Access-Control-Allow-Credentials": "true",
    ...x,
  });

var json =   (d, s = 200, x = {}) =>
    new Response(JSON.stringify(d), {
      status: s,
      headers: headers({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...x,
      }),
    });

function apiError(respond, error, status) {
  return respond({ ok: false, error }, status);
}


// Centralize browser protections without reading or buffering response bodies.
// Keep route-specific policies, cache controls, CORS and range headers intact.
function secureResponse(response) {
  const defaults = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000",
  };
  const mime = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  // Only actual HTML documents need anti-framing here; PDF/image/video
  // previews must remain embeddable by the existing public/admin interfaces.
  if (mime === "text/html" || mime === "application/xhtml+xml")
    defaults["X-Frame-Options"] = "DENY";
  function apply(target) {
    for (const [name, value] of Object.entries(defaults))
      if (!target.has(name)) target.set(name, value);
  }
  try {
    apply(response.headers);
    return response;
  } catch {
    // Redirects and upstream Responses may have immutable headers.
    // Forward the same stream rather than copying the body.
    const copy = new Headers(response.headers);
    apply(copy);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: copy,
    });
  }
}

export { SITE, headers, json, apiError, secureResponse };
