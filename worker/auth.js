var WINDOW = 900;
var MAX_FAIL = 5;
function safe(a, b) {
  a = String(a || "");

  b = String(b || "");

  if (a.length !== b.length) return false;

  let r = 0;

  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);

  return r === 0;
}


async function hash(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));

  return [...new Uint8Array(h)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}


async function signature(p) {
  return hash("Baleti Sauvage administration|" + p);
}


async function auth(req, env) {
  const m = (req.headers.get("Cookie") || "").match(
    /(?:^|;\s*)baleti_admin=([^;]+)/,
  );
  if (!m || !env.DB) return false;
  const token = m[1];
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const tokenHash = await hash(token);
  const row = await env.DB.prepare(
    "SELECT expires_at FROM admin_sessions WHERE token_hash=?",
  )
    .bind(tokenHash)
    .first();
  return !!row && Number(row.expires_at) > Math.floor(Date.now() / 1000);
}


async function rateKey(req, env) {
  return hash(
    `baleti-login|${req.headers.get("CF-Connecting-IP") || "unknown"}|${env.ADMIN_PASSWORD || ""}`,
  );
}


async function blocked(env, k) {
  const n = Math.floor(Date.now() / 1e3),
    r = await env.DB.prepare(
      "SELECT failures,first_failure FROM admin_login_rate WHERE key=?",
    )
      .bind(k)
      .first();

  if (!r) return false;

  if (n - Number(r.first_failure) >= WINDOW) {
    await env.DB.prepare("DELETE FROM admin_login_rate WHERE key=?")
      .bind(k)
      .run();

    return false;
  }

  return Number(r.failures) >= MAX_FAIL;
}


async function fail(env, k) {
  const n = Math.floor(Date.now() / 1e3),
    r = await env.DB.prepare(
      "SELECT failures,first_failure FROM admin_login_rate WHERE key=?",
    )
      .bind(k)
      .first();

  if (!r || n - Number(r.first_failure) >= WINDOW)
    await env.DB.prepare(
      "INSERT OR REPLACE INTO admin_login_rate(key,failures,first_failure,last_failure) VALUES(?,1,?,?)",
    )
      .bind(k, n, n)
      .run();
  else
    await env.DB.prepare(
      "UPDATE admin_login_rate SET failures=failures+1,last_failure=? WHERE key=?",
    )
      .bind(n, k)
      .run();
}



export { safe, hash, signature, auth, rateKey, blocked, fail, WINDOW, MAX_FAIL };
