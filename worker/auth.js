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


// Reserve a login attempt atomically. The database, not a read followed
// by an update, decides if the window still has capacity.
async function reserveLoginAttempt(env, key) {
  const now = Math.floor(Date.now() / 1000);
  const old = now - WINDOW;
  const result = await env.DB.prepare(
    `INSERT INTO admin_login_rate(key,failures,first_failure,last_failure)
     VALUES(?,1,?,?)
     ON CONFLICT(key) DO UPDATE SET
       failures=CASE WHEN first_failure<=? THEN 1 ELSE failures+1 END,
       first_failure=CASE WHEN first_failure<=? THEN excluded.first_failure ELSE first_failure END,
       last_failure=excluded.last_failure
     WHERE first_failure<=? OR failures<?`
  ).bind(key, now, now, old, old, old, MAX_FAIL).run();
  return result.meta?.changes === 1;
}

export { safe, hash, auth, rateKey, reserveLoginAttempt, WINDOW, MAX_FAIL };
