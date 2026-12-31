import { GH_OWNER, GH_REPO, GH_BRANCH } from "./config.js";
async function v71B2Auth(env) {
  const a = await fetch(
    "https://api.backblazeb2.com/b2api/v3/b2_authorize_account",
    {
      headers: {
        Authorization:
          "Basic " + btoa(env.B2_KEY_ID + ":" + env.B2_APPLICATION_KEY),
      },
    },
  );
  if (!a.ok) throw Error("B2 authorization failed");
  const d = await a.json();
  const st = d.apiInfo?.storageApi;
  const api = st?.apiUrl || d.apiUrl;
  const allowed = st?.allowed?.bucketId || d.allowed?.bucketId;
  if (
    !api ||
    !d.authorizationToken ||
    (allowed && allowed !== env.B2_BUCKET_ID)
  )
    throw Error("B2 bucket mismatch");
  return { api, token: d.authorizationToken };
}
async function v71GalleryPut(env, kind, file, bytes, mime) {
  if (
    !["photos", "videos", "papiers"].includes(kind) ||
    !/^[A-Za-z0-9_.-]{1,180}$/.test(file)
  )
    throw Error("Nom de fichier invalide");
  const key = "media:" + kind + ":" + file;
  const exists = await env.DB.prepare(
    "SELECT logical_key FROM b2_file_index WHERE logical_key=?",
  )
    .bind(key)
    .first();
  if (exists) throw Error("Fichier déjà présent");
  const data = new Uint8Array(bytes);
  if (!data.length || data.length > (kind === "videos" ? 50 : 8) * 1024 * 1024)
    throw Error("Taille invalide");
  const a = await v71B2Auth(env);
  const r = await fetch(a.api + "/b2api/v3/b2_get_upload_url", {
    method: "POST",
    headers: { Authorization: a.token, "Content-Type": "application/json" },
    body: JSON.stringify({ bucketId: env.B2_BUCKET_ID }),
  });
  if (!r.ok) throw Error("URL B2 indisponible");
  const u = await r.json();
  const hash = await crypto.subtle.digest("SHA-1", data);
  const sha = [...new Uint8Array(hash)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  const name = "media/" + kind + "/" + file;
  const put = await fetch(u.uploadUrl, {
    method: "POST",
    headers: {
      Authorization: u.authorizationToken,
      "X-Bz-File-Name": encodeURIComponent(name),
      "Content-Type": mime,
      "X-Bz-Content-Sha1": sha,
    },
    body: data,
  });
  if (!put.ok) throw Error("Échec envoi B2");
  const f = await put.json();
  if (!f.fileId || f.fileName !== name) throw Error("Réponse B2 invalide");
  await env.DB.prepare(
    "INSERT INTO b2_file_index(logical_key,b2_file_id,b2_file_name,mime_type) VALUES(?,?,?,?)",
  )
    .bind(key, f.fileId, name, mime)
    .run();
  return key;
}
async function v71GalleryDelete(env, kind, file) {
  const key = "media:" + kind + ":" + file;
  const row = await env.DB.prepare(
    "SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?",
  )
    .bind(key)
    .first();
  if (!row) return;
  if (row.b2_file_name !== "media/" + kind + "/" + file)
    throw Error("Chemin B2 invalide");
  const a = await v71B2Auth(env);
  const d = await fetch(a.api + "/b2api/v3/b2_delete_file_version", {
    method: "POST",
    headers: { Authorization: a.token, "Content-Type": "application/json" },
    body: JSON.stringify({
      fileName: row.b2_file_name,
      fileId: row.b2_file_id,
    }),
  });
  if (!d.ok) throw Error("Suppression B2 échouée");
  await env.DB.prepare("DELETE FROM b2_file_index WHERE logical_key=?")
    .bind(key)
    .run();
}
async function v71MediaCopy(env, kind, file) {
  if (
    !["photos", "videos", "papiers"].includes(kind) ||
    !/^[a-zA-Z0-9_.-]{1,180}$/.test(file)
  )
    throw Error("Invalid gallery file");
  const logical = "media:" + kind + ":" + file;
  const existing = await env.DB.prepare(
    "SELECT b2_file_id FROM b2_file_index WHERE logical_key=?",
  )
    .bind(logical)
    .first();
  if (existing) return { status: "déjà sur B2" };
  const source =
    "https://raw.githubusercontent.com/" +
    GH_OWNER +
    "/" +
    GH_REPO +
    "/" +
    GH_BRANCH +
    "/" +
    kind +
    "/" +
    encodeURIComponent(file);
  const response = await fetch(source);
  if (!response.ok) throw Error("GitHub source HTTP " + response.status);
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > 30 * 1024 * 1024) throw Error("Fichier trop volumineux");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 30 * 1024 * 1024)
    throw Error("Taille de fichier invalide");
  const auth = await v71B2Auth(env);
  const upload = await fetch(auth.api + "/b2api/v3/b2_get_upload_url", {
    method: "POST",
    headers: { Authorization: auth.token, "Content-Type": "application/json" },
    body: JSON.stringify({ bucketId: env.B2_BUCKET_ID }),
  });
  if (!upload.ok) throw Error("B2 upload URL HTTP " + upload.status);
  const u = await upload.json();
  const hash = await crypto.subtle.digest("SHA-1", bytes);
  const sha = [...new Uint8Array(hash)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  const name = "media/" + kind + "/" + file;
  const mime =
    kind === "photos"
      ? "image/jpeg"
      : kind === "videos"
        ? "video/mp4"
        : "application/pdf";
  const uploaded = await fetch(u.uploadUrl, {
    method: "POST",
    headers: {
      Authorization: u.authorizationToken,
      "X-Bz-File-Name": encodeURIComponent(name),
      "Content-Type": mime,
      "X-Bz-Content-Sha1": sha,
    },
    body: bytes,
  });
  if (!uploaded.ok) throw Error("B2 upload HTTP " + uploaded.status);
  const f = await uploaded.json();
  if (!f.fileId || f.fileName !== name)
    throw Error("B2 upload response invalid");
  const downloaded = await fetch(
    auth.api +
      "/b2api/v2/b2_download_file_by_id?fileId=" +
      encodeURIComponent(f.fileId),
    { headers: { Authorization: auth.token } },
  );
  if (!downloaded.ok) throw Error("B2 readback HTTP " + downloaded.status);
  const copy = new Uint8Array(await downloaded.arrayBuffer());
  if (copy.length !== bytes.length) throw Error("B2 readback size mismatch");
  const h = await crypto.subtle.digest("SHA-1", copy);
  const verify = [...new Uint8Array(h)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  if (verify !== sha) throw Error("B2 readback checksum mismatch");
  await env.DB.prepare(
    "INSERT INTO b2_file_index(logical_key,b2_file_id,b2_file_name,mime_type) VALUES(?,?,?,?)",
  )
    .bind(logical, f.fileId, name, mime)
    .run();
  return { status: "copié et vérifié sur B2", bytes: bytes.length };
}
async function v71B2Put(env, key, bytes) {
  if (!/^(published\/)?[a-f0-9-]{36}$/.test(key))
    throw Error("Invalid attachment key");
  const a = await v71B2Auth(env);
  const u = await fetch(a.api + "/b2api/v3/b2_get_upload_url", {
    method: "POST",
    headers: { Authorization: a.token, "Content-Type": "application/json" },
    body: JSON.stringify({ bucketId: env.B2_BUCKET_ID }),
  });
  if (!u.ok) throw Error("B2 upload URL refused");
  const v = await u.json();
  const data = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-1", data);
  const sha = [...new Uint8Array(digest)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  const name = key.startsWith("published/") ? key : "messages/" + key;
  const put = await fetch(v.uploadUrl, {
    method: "POST",
    headers: {
      Authorization: v.authorizationToken,
      "X-Bz-File-Name": encodeURIComponent(name),
      "Content-Type": "application/octet-stream",
      "X-Bz-Content-Sha1": sha,
    },
    body: data,
  });
  if (!put.ok) throw Error("B2 upload failed");
  const f = await put.json();
  if (!f.fileId || f.fileName !== name)
    throw Error("B2 upload response invalid");
  try {
    await env.DB.prepare(
      "INSERT INTO b2_file_index(logical_key,b2_file_id,b2_file_name,mime_type) VALUES(?,?,?,?)",
    )
      .bind(key, f.fileId, name, "application/octet-stream")
      .run();
  } catch (e) {
    throw Error("B2 index failed; file retained for safe recovery");
  }
  return true;
}
async function v71B2Get(env, key) {
  const row = await env.DB.prepare(
    "SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?",
  )
    .bind(key)
    .first();
  if (!row) return null;
  if (
    !String(row.b2_file_name).startsWith(
      key.startsWith("published/") ? "published/" : "messages/",
    )
  )
    throw Error("B2 prefix mismatch");
  const a = await v71B2Auth(env);
  const d = await fetch(
    a.api +
      "/b2api/v2/b2_download_file_by_id?fileId=" +
      encodeURIComponent(row.b2_file_id),
    { headers: { Authorization: a.token } },
  );
  if (!d.ok) throw Error("B2 download failed");
  return new Uint8Array(await d.arrayBuffer());
}
async function v71B2Delete(env, key) {
  const row = await env.DB.prepare(
    "SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?",
  )
    .bind(key)
    .first();
  if (!row) return false;
  if (
    !String(row.b2_file_name).startsWith(
      key.startsWith("published/") ? "published/" : "messages/",
    )
  )
    throw Error("B2 prefix mismatch");
  const a = await v71B2Auth(env);
  const d = await fetch(a.api + "/b2api/v3/b2_delete_file_version", {
    method: "POST",
    headers: { Authorization: a.token, "Content-Type": "application/json" },
    body: JSON.stringify({
      fileId: row.b2_file_id,
      fileName: row.b2_file_name,
    }),
  });
  if (!d.ok) {
    const error = await d.json().catch(() => null);
    if (!([400,404].includes(d.status) && error?.code === "file_not_present"))
      throw Error("B2 delete failed");
  }
  await env.DB.prepare("DELETE FROM b2_file_index WHERE logical_key=?")
    .bind(key)
    .run();
  return true;
}
async function attachmentPut(env, key, bytes) {
  return v71B2Put(env, key, bytes);
}
async function attachmentGet(env, key) {
  return v71B2Get(env, key);
}
async function attachmentDelete(env, key) {
  return v71B2Delete(env, key);
}

// Storage monitoring: aggregate sizes only, never return credentials or filenames.
const STORAGE_QUOTAS = {
  b2: 10_000_000_000,
  d1Account: 5_000_000_000,
  d1Database: 500_000_000,
  pages: 1_000_000_000,
  githubRecommended: 1_000_000_000,
};
function storageBudget(usedBytes, limitBytes) {
  if (!Number.isSafeInteger(usedBytes) || usedBytes < 0)
    throw Error("Invalid storage size");
  const ratio = usedBytes / limitBytes;
  return {
    usedBytes,
    limitBytes,
    remainingBytes: Math.max(0, limitBytes - usedBytes),
    overBytes: Math.max(0, usedBytes - limitBytes),
    percent: ratio * 100,
    level:
      ratio >= 1
        ? "exceeded"
        : ratio >= 0.95
          ? "critical"
          : ratio >= 0.8
            ? "warning"
            : "ok",
  };
}
async function storageB2(env) {
  const response = await fetch(
    "https://api.backblazeb2.com/b2api/v3/b2_authorize_account",
    {
      headers: {
        Authorization:
          "Basic " + btoa(env.B2_KEY_ID + ":" + env.B2_APPLICATION_KEY),
      },
    },
  );
  if (!response.ok) throw Error("B2 authorization unavailable");
  const auth = await response.json(),
    storage = auth.apiInfo?.storageApi || {},
    allowed = storage.allowed || auth.allowed || {};
  const api = storage.apiUrl || auth.apiUrl,
    token = auth.authorizationToken;
  if (!api || !token) throw Error("B2 authorization invalid");
  let calls = 0;
  const request = async (method, body) => {
    if (++calls > 35) throw Error("B2 inventory too large for one request");
    const r = await fetch(api + "/b2api/v3/" + method, {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw Error("B2 inventory unavailable");
    return r.json();
  };
  let buckets = [{ bucketId: env.B2_BUCKET_ID }],
    accountComplete = false;
  if (!allowed.bucketId && !allowed.namePrefix) {
    try {
      const all = await request("b2_list_buckets", {
        accountId: auth.accountId,
        bucketTypes: ["all"],
      });
      if (!Array.isArray(all.buckets)) throw Error();
      buckets = all.buckets;
      accountComplete = true;
    } catch (_) {
      /* Restricted key: measure the project bucket, never claim account-wide coverage. */
    }
  }
  if (allowed.bucketId && allowed.bucketId !== env.B2_BUCKET_ID)
    throw Error("B2 bucket mismatch");
  const groups = { gallery: 0, messages: 0, published: 0, test: 0, other: 0 };
  let usedBytes = 0,
    versions = 0,
    oldVersionBytes = 0,
    unfinishedBytes = 0,
    unfinishedFiles = 0;
  const category = (name) =>
    name.startsWith("test-v71/")
      ? "test"
      : name.startsWith("media/")
        ? "gallery"
        : name.startsWith("messages/")
          ? "messages"
          : name.startsWith("published/")
            ? "published"
            : "other";
  for (const bucket of buckets) {
    const seen = new Set();
    let startFileName, startFileId;
    do {
      const page = await request("b2_list_file_versions", {
        bucketId: bucket.bucketId,
        maxFileCount: 1000,
        ...(allowed.namePrefix ? { prefix: allowed.namePrefix } : {}),
        ...(startFileName ? { startFileName, startFileId } : {}),
      });
      if (!Array.isArray(page.files)) throw Error("Invalid B2 inventory");
      for (const file of page.files) {
        const name = String(file.fileName || ""),
          old = seen.has(name);
        seen.add(name);
        if (file.action !== "upload") continue;
        const size = Number(file.contentLength);
        if (!Number.isSafeInteger(size) || size < 0)
          throw Error("Invalid B2 size");
        usedBytes += size;
        groups[category(name)] += size;
        versions++;
        if (old) oldVersionBytes += size;
      }
      if (
        page.nextFileName === startFileName &&
        page.nextFileId === startFileId &&
        page.nextFileName
      )
        throw Error("B2 cursor stalled");
      startFileName = page.nextFileName;
      startFileId = page.nextFileId;
    } while (startFileName);
    let nextFileId;
    do {
      const page = await request("b2_list_unfinished_large_files", {
        bucketId: bucket.bucketId,
        maxFileCount: 100,
        ...(allowed.namePrefix ? { namePrefix: allowed.namePrefix } : {}),
        ...(nextFileId ? { startFileId: nextFileId } : {}),
      });
      if (!Array.isArray(page.files))
        throw Error("Invalid B2 unfinished inventory");
      for (const file of page.files) {
        unfinishedFiles++;
        let nextPartNumber;
        do {
          const parts = await request("b2_list_parts", {
            fileId: file.fileId,
            maxPartCount: 1000,
            ...(nextPartNumber ? { startPartNumber: nextPartNumber } : {}),
          });
          if (!Array.isArray(parts.parts)) throw Error("Invalid B2 parts");
          for (const part of parts.parts) {
            const size = Number(part.contentLength);
            if (!Number.isSafeInteger(size) || size < 0)
              throw Error("Invalid B2 part size");
            usedBytes += size;
            unfinishedBytes += size;
            groups[category(String(file.fileName || ""))] += size;
          }
          if (parts.nextPartNumber === nextPartNumber && parts.nextPartNumber)
            throw Error("B2 parts cursor stalled");
          nextPartNumber = parts.nextPartNumber;
        } while (nextPartNumber);
      }
      if (page.nextFileId === nextFileId && page.nextFileId)
        throw Error("B2 unfinished cursor stalled");
      nextFileId = page.nextFileId;
    } while (nextFileId);
  }
  return {
    ...storageBudget(usedBytes, STORAGE_QUOTAS.b2),
    checkedAt: new Date().toISOString(),
    scope: accountComplete
      ? "account"
      : allowed.namePrefix
        ? "prefix"
        : "bucket",
    accountComplete,
    bucketCount: buckets.length,
    versions,
    oldVersionBytes,
    unfinishedBytes,
    unfinishedFiles,
    groups,
  };
}
async function storageGithub(env) {
  const headers = {
    Authorization: "Bearer " + env.GITHUB_TOKEN,
    Accept: "application/vnd.github+json",
    "User-Agent": "Baleti-Sauvage-Storage",
  };
  const root = "https://api.github.com/repos/" + GH_OWNER + "/" + GH_REPO;
  const [repoResponse, treeResponse] = await Promise.all([
    fetch(root, { headers }),
    fetch(root + "/git/trees/" + GH_BRANCH + "?recursive=1", { headers }),
  ]);
  if (!repoResponse.ok || !treeResponse.ok)
    throw Error("GitHub inventory unavailable");
  const repo = await repoResponse.json(),
    tree = await treeResponse.json();
  if (tree.truncated || !Array.isArray(tree.tree))
    throw Error("GitHub inventory incomplete");
  const sourceBytes = tree.tree
    .filter((x) => x.type === "blob")
    .reduce((n, x) => n + Number(x.size || 0), 0);
  return {
    checkedAt: new Date().toISOString(),
    repository: storageBudget(
      Math.ceil(Number(repo.size) * 1024),
      STORAGE_QUOTAS.githubRecommended,
    ),
    siteEstimate: storageBudget(sourceBytes, STORAGE_QUOTAS.pages),
    estimated: true,
  };
}
async function storageCached(env, resource, refresh, measure) {
  const row = await env.DB.prepare(
    "SELECT payload FROM storage_usage_cache WHERE resource=?",
  )
    .bind(resource)
    .first();
  let cached;
  try {
    cached = row ? JSON.parse(row.payload) : null;
  } catch (_) {}
  const age = cached ? Date.now() - Date.parse(cached.checkedAt) : Infinity;
  if (age < (refresh ? 60_000 : 900_000)) return { ...cached, cached: true };
  try {
    const result = await measure();
    await env.DB.prepare(
      "INSERT INTO storage_usage_cache(resource,payload) VALUES(?,?) ON CONFLICT(resource) DO UPDATE SET payload=excluded.payload",
    )
      .bind(resource, JSON.stringify(result))
      .run();
    return result;
  } catch (_) {
    return cached
      ? {
          ...cached,
          stale: true,
          error: "Actualisation indisponible ; dernier relevé affiché.",
        }
      : {
          available: false,
          error: "Mesure indisponible avec les accès actuels.",
        };
  }
}
async function storageReport(env, refresh) {
  const [b2, github, probe, baseline] = await Promise.all([
    storageCached(env, "b2", refresh, () => storageB2(env)),
    storageCached(env, "github", refresh, () => storageGithub(env)),
    env.DB.prepare("SELECT 1 AS storage_probe").run(),
    env.DB.prepare(
      "SELECT payload FROM storage_usage_cache WHERE resource='d1-account'",
    ).first(),
  ]);
  const used = Number(probe.meta?.size_after);
  let accountBaseline;
  try {
    accountBaseline = baseline ? JSON.parse(baseline.payload) : null;
  } catch (_) {}
  const d1 = Number.isSafeInteger(used)
    ? {
        ...storageBudget(used, STORAGE_QUOTAS.d1Database),
        checkedAt: new Date().toISOString(),
        account: accountBaseline
          ? {
              ...storageBudget(
                used + accountBaseline.otherBytes,
                STORAGE_QUOTAS.d1Account,
              ),
              otherDatabasesCheckedAt: accountBaseline.checkedAt,
              knownDatabaseCount: accountBaseline.databaseCount,
              estimated: true,
            }
          : null,
      }
    : { available: false, error: "Taille D1 indisponible." };
  return {
    ok: true,
    b2,
    d1,
    github,
    quotaCheckedAt: "2026-10-15",
    thresholds: { warning: 80, critical: 95 },
    storageOnly: true,
  };
}


export { v71B2Auth, v71GalleryPut, v71GalleryDelete, v71MediaCopy, v71B2Put, v71B2Get, v71B2Delete, attachmentPut, attachmentGet, attachmentDelete, storageBudget, storageB2, storageGithub, storageCached, storageReport, STORAGE_QUOTAS };
