import { apiError } from "./http.js";
// Module de routes à intégrer au Worker principal, après vérification de session admin.
// DB : liaison D1 env.DB. Authentification admin : fournir isAdmin(request,env).
// Déploiement NON automatique : le Worker en production reste inchangé.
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
  const now = Date.now(),
    ttl = 72 * 60 * 60 * 1000;
  const origin = request.headers.get("Origin");
  if ((origin || request.method !== "GET") && origin !== "https://baletisauvage.github.io")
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
    if (parent) {
      const row = await env.DB.prepare(
        "SELECT id FROM forum_posts WHERE id=? AND hidden=0 AND expires_at>? AND parent_id IS NULL",
      )
        .bind(parent, now)
        .first();
      if (!row) return apiError(respond, "Discussion expirée", 404);
    }
    const expiry = parent
      ? (
          await env.DB.prepare("SELECT expires_at FROM forum_posts WHERE id=?")
            .bind(parent)
            .first()
        ).expires_at
      : now + ttl;
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO forum_posts(id,parent_id,nickname,body,created_at,expires_at) VALUES(?,?,?,?,?,?)",
    )
      .bind(id, parent || null, nickname, body, now, expiry)
      .run();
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


export { forumRoute };
