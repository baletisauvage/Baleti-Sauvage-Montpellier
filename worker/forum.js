import { apiError } from "./http.js";
const FORUM_INTERVAL_MS = 60_000;
const FORUM_TTL_MS = 72 * 60 * 60 * 1000;
const FORUM_LIMIT_TTL_MS = 24 * 60 * 60 * 1000;
const FORUM_PURGE_CRON = "47 * * * *";

// Stable over midnight; no raw client IP or authentication password in D1.
// The dedicated 256-bit secret must be configured before accepting posts.
async function forumFingerprint(ip, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" },
    false, ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC", key, encoder.encode("baleti-forum-rate:v1:" + ip),
  );
  return Array.from(new Uint8Array(signature), byte =>
    byte.toString(16).padStart(2, "0")).join("");
}

async function purgeForum(env) {
  const now = Date.now();
  // D1 executes both deletes in a single transaction. No other tables.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM forum_posts WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM forum_limits WHERE last_post_at <= ?")
      .bind(now - FORUM_LIMIT_TTL_MS),
  ]);
}
// Module actif, importé par worker.js.
// DB : liaison D1 env.DB ; isAdmin est le contrôleur de session auth fourni par worker.js.
// Les changements de worker/ sont inclus dans le workflow de déploiement sur main.
async function forumRoute(request, env, isAdmin) {
  const url = new URL(request.url),
    p = url.pathname;
  if (
    p !== "/api/forum" &&
    p !== "/api/forum/admin" &&
    p !== "/api/forum/moderate"
  )
    return null;
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "https://baletisauvage.github.io",
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
  const respond = (obj, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers });
  const now = Date.now();
  const origin = request.headers.get("Origin");
  if (origin && origin !== "https://baletisauvage.github.io")
    return apiError(respond, "Origine non autorisée", 403);
  if (request.method === "OPTIONS")
    return new Response(null, {
      status: 204,
      headers: {
        ...headers,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token",
      },
    });
  if (request.method === "GET" && p === "/api/forum") {
    const rows = await env.DB.prepare(
      "SELECT id,parent_id,nickname,body,created_at,expires_at FROM forum_posts WHERE hidden=0 AND expires_at>? ORDER BY created_at DESC LIMIT 100",
    )
      .bind(now)
      .all();
    return respond({ ok: true, posts: rows.results });
  }
  if (request.method === "POST" && p === "/api/forum") {
    const raw = await request.text();
    if (raw.length > 1600)
      return apiError(respond, "Message trop long", 413);
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return apiError(respond, "JSON invalide", 400);
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      return apiError(respond, "Message invalide", 400);
    const nickname = String(data.nickname || "").trim(),
      body = String(data.body || "").trim(),
      parent = String(data.parent_id || "");
    if (
      nickname.length < 2 ||
      nickname.length > 32 ||
      body.length < 2 ||
      body.length > 800 ||
      /[<>]/.test(nickname) ||
      /[\u0000-\u001f\u007f]/.test(nickname)
    )
      return apiError(respond, "Pseudo ou message invalide", 400);
    const secret = env.FORUM_RATE_SECRET;
    const ip = request.headers.get("CF-Connecting-IP");
    if (typeof secret !== "string" || !/^[0-9a-f]{64}$/i.test(secret) || !ip)
      return apiError(respond, "Publication momentanément indisponible.", 503);

    const fingerprint = await forumFingerprint(ip, secret);
    const id = crypto.randomUUID();
    const cutoff = now - FORUM_INTERVAL_MS;

    // Check eligibility and write the post AND rate stamp within the same
    // D1 transaction. A concurrent batch cannot read a stale rate stamp.
    // If the discussion is invalid or the write fails, no minute is consumed.
    const parentQuery = "SELECT expires_at FROM forum_posts WHERE id=? AND hidden=0 AND expires_at>? AND parent_id IS NULL";
    const rateCondition = "NOT EXISTS (SELECT 1 FROM forum_limits WHERE fingerprint=? AND last_post_at>?)";
    const insert = parent
      ? env.DB.prepare(
          "INSERT INTO forum_posts(id,parent_id,nickname,body,created_at,expires_at) " +
          "SELECT ?,p.id,?,?,?,p.expires_at FROM forum_posts p " +
          "WHERE p.id=? AND p.hidden=0 AND p.expires_at>? AND p.parent_id IS NULL AND " + rateCondition,
        ).bind(id, nickname, body, now, parent, now, fingerprint, cutoff)
      : env.DB.prepare(
          "INSERT INTO forum_posts(id,parent_id,nickname,body,created_at,expires_at) " +
          "SELECT ?,NULL,?,?,?,? WHERE " + rateCondition,
        ).bind(id, nickname, body, now, now + FORUM_TTL_MS, fingerprint, cutoff);
    const recordLimit = env.DB.prepare(
      "INSERT INTO forum_limits(fingerprint,last_post_at) " +
      "SELECT ?,? WHERE EXISTS (SELECT 1 FROM forum_posts WHERE id=?) " +
      "ON CONFLICT(fingerprint) DO UPDATE SET last_post_at=excluded.last_post_at",
    ).bind(fingerprint, now, id);

    const results = await env.DB.batch([
      ...(parent ? [env.DB.prepare(parentQuery).bind(parent, now)] : []),
      insert,
      recordLimit,
    ]);
    const parentRow = parent ? results[0]?.results?.[0] : null;
    if (parent && !parentRow)
      return apiError(respond, "Discussion expirée", 404);
    const created = results[parent ? 1 : 0]?.meta?.changes;
    const recorded = results[parent ? 2 : 1]?.meta?.changes;
    if (created === 0 && recorded === 0)
      return new Response(JSON.stringify({
        ok: false, error: "Attendez une minute entre deux messages",
      }), { status: 429, headers: { ...headers, "Retry-After": "60" } });
    if (created !== 1 || recorded !== 1)
      throw Error("Forum publication transaction unexpected result");
    const expiry = parent ? parentRow.expires_at : now + FORUM_TTL_MS;
    return respond({ ok: true, id, expires_at: expiry }, 201);
  }
  if (request.method === "GET" && p === "/api/forum/admin") {
    if (!(await isAdmin(request, env)))
      return apiError(respond, "Accès refusé", 403);
    const rows = await env.DB.prepare(
      "SELECT id,parent_id,nickname,body,created_at,expires_at,hidden FROM forum_posts ORDER BY created_at DESC LIMIT 200",
    ).all();
    return respond({ ok: true, posts: rows.results });
  }
  if (request.method === "POST" && p === "/api/forum/moderate") {
    if (!(await isAdmin(request, env)))
      return apiError(respond, "Accès refusé", 403);
    const raw = await request.text();
    if (raw.length > 500)
      return apiError(respond, "Requête trop longue", 413);
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return apiError(respond, "JSON invalide", 400);
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      return apiError(respond, "Requête invalide", 400);
    if (!/^[0-9a-f-]{36}$/.test(String(data.id || "")))
      return apiError(respond, "Identifiant invalide", 400);
    await env.DB.prepare(
      "UPDATE forum_posts SET hidden=1 WHERE id=? OR parent_id=?",
    )
      .bind(data.id, data.id)
      .run();
    return respond({ ok: true });
  }
  return apiError(respond, "Méthode inconnue", 405);
}


export { forumRoute, purgeForum, FORUM_PURGE_CRON };
