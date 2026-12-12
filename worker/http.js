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


export { SITE, headers, json, apiError };
