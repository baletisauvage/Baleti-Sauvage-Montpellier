import { privateGmailB2 } from "./gmail-b2.js";
import { hash } from "./auth.js";
import { json } from "./http.js";

const DIRECT_MAX = 20 * 1024 * 1024;
const TOTAL_MAX = 50 * 1024 * 1024;
const FILE_MAX = 5;
const STAGING_MS = 60 * 60 * 1000;
const LINK_MS = 7 * 24 * 60 * 60 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });
const hex = values => [...values].map(x => x.toString(16).padStart(2, "0")).join("");
const keyName = (batch, id) => "gmail-outbox/" + batch + "/" + id;
const same = (value, matcher) => typeof value === "string" && matcher.test(value);

async function owner(request) {
  const match = (request.headers.get("Cookie") || "").match(/(?:^|;\s*)baleti_admin=([a-f0-9]{64})(?:;|$)/);
  if (!match) throw fail(401, "Session administrateur nécessaire.");
  return hash("gmail-outbox:" + match[1]);
}
const safeName = name => String(name || "fichier").replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 100).toWellFormed() || "fichier";

async function b2fetch(url, options = {}, timeout = 25000) {
  return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(timeout) });
}

async function privateB2(env) {
  try { return await privateGmailB2(env); }
  catch(err) { throw fail(503, "Stockage privé Gmail non confirmé : "+(err.diagnostic||"B2_CHECK")); }
}

async function boundedJSON(request) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json"))
    throw fail(415, "Formulaire d’envoi invalide.");
  const reader = request.body?.getReader();
  if (!reader) throw fail(400, "Formulaire d’envoi vide.");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 16384) {
        try { await reader.cancel(); } catch {}
        throw fail(413, "Métadonnées trop volumineuses.");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw fail(400, "Métadonnées invalides."); }
  } finally { reader.releaseLock(); }
}

// Called behind the admin authorization guard and a successful Google account check.
async function prepareLinkedFiles(request, env) {
  const who = await owner(request), now = Date.now();
  const data = await boundedJSON(request);
  if (!data || !Array.isArray(data.files) || !data.files.length || data.files.length > FILE_MAX)
    throw fail(400, "Sélection de fichiers invalide.");
  const files = data.files.map(f => {
    if (!f || typeof f.name !== "string" || !f.name ||
        !Number.isSafeInteger(f.size) || f.size < 1 || f.size > TOTAL_MAX ||
        !same(f.sha1, /^[a-f0-9]{40}$/))
      throw fail(400, "Fichier ou empreinte invalide.");
    return { id: crypto.randomUUID(), name: safeName(f.name), size: f.size, sha1: f.sha1 };
  });
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= DIRECT_MAX || total > TOTAL_MAX)
    throw fail(413, "Les liens B2 sont réservés aux envois de plus de 20 à 50 Mio au total.");
  await privateB2(env);
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM gmail_batches WHERE owner_hash=? AND state='staging' AND expires_at>?")
    .bind(who, now).first();
  if (Number(recent?.n || 0) >= 5)
    throw fail(429, "Trop de préparations en cours. Attends leur expiration avant de réessayer.");
  const batch = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO gmail_batches(id,owner_hash,state,created_at,expires_at) VALUES(?,?,'staging',?,?)")
      .bind(batch, who, now, now + STAGING_MS),
    ...files.map(f => env.DB.prepare("INSERT INTO gmail_files(id,batch_id,original_name,size,sha1,state) VALUES(?,?,?,?,?,'pending')")
      .bind(f.id, batch, f.name, f.size, f.sha1)),
  ]);
  return { batch, files: files.map(f => ({id:f.id})) };
}

async function deleteObject(a, row) {
  if (!row.b2_id) return;
  const response = await b2fetch(a.api + "/b2api/v3/b2_delete_file_version", {
    method: "POST",
    headers: { Authorization: a.token, "Content-Type": "application/json" },
    body: JSON.stringify({ fileName: keyName(row.batch_id, row.id), fileId: row.b2_id }),
  });
  if (!response.ok) {
    // A previous deletion could have succeeded before its response was lost.
    const result = await response.json().catch(() => ({}));
    if (result.code !== "file_not_present" && result.code !== "file_not_found")
      throw Error("Deletion rejected");
  }
}

async function uploadLinkedFile(request, env) {
  const who = await owner(request), url = new URL(request.url);
  const batch = url.searchParams.get("batch"), file = url.searchParams.get("file");
  if (!same(batch, ID) || !same(file, ID)) throw fail(400, "Référence de fichier invalide.");
  if ((request.headers.get("Content-Type") || "").split(";")[0].toLowerCase() !== "application/octet-stream")
    throw fail(415, "Transfert de fichier invalide.");
  const row = await env.DB.prepare(
    "SELECT f.*,b.owner_hash,b.state AS batch_state,b.expires_at FROM gmail_files f JOIN gmail_batches b ON b.id=f.batch_id WHERE f.id=? AND f.batch_id=?"
  ).bind(file, batch).first();
  if (!row || row.owner_hash !== who || row.batch_state !== "staging" || row.expires_at <= Date.now() ||
      row.state !== "pending" || !Number.isSafeInteger(row.size) || row.size < 1 || row.size > TOTAL_MAX)
    throw fail(409, "Préparation indisponible ou expirée.");
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) !== row.size))
    throw fail(400, "Taille du fichier différente de la préparation.");
  if (!request.body) throw fail(400, "Fichier manquant.");
  const a = await privateB2(env);
  const uploadResponse = await b2fetch(a.api + "/b2api/v3/b2_get_upload_url", {
    method: "POST", headers: { Authorization: a.token, "Content-Type": "application/json" },
    body: JSON.stringify({ bucketId: a.bucketId }),
  });
  if (!uploadResponse.ok) throw fail(503, "URL de transfert B2 indisponible.");
  const upload = await uploadResponse.json();
  // B2 returns upload pods under backblaze.com, while API/download hosts
  // use backblazeb2.com. Accept the actual provider-owned pod and API path.
  let uploadURL;
  try { uploadURL = new URL(upload?.uploadUrl); }
  catch { throw fail(503, "URL de transfert B2 invalide."); }
  if (typeof upload.authorizationToken!=="string" || !upload.authorizationToken ||
      upload.bucketId!==a.bucketId || uploadURL.protocol!=="https:" ||
      !/^pod-[a-z0-9-]+\.backblaze(?:b2)?\.com$/i.test(uploadURL.hostname) ||
      !/^\/b2api\/v[34]\/b2_upload_file(?:\/|$)/.test(uploadURL.pathname) ||
      uploadURL.username || uploadURL.password || uploadURL.port || uploadURL.hash)
    throw fail(503, "URL de transfert B2 invalide.");
  const claim = await env.DB.prepare(
    "UPDATE gmail_files SET state='uploading' WHERE id=? AND batch_id=? AND state='pending' AND EXISTS (SELECT 1 FROM gmail_batches WHERE id=? AND owner_hash=? AND state='staging' AND expires_at>?)"
  ).bind(file, batch, batch, who, Date.now()).run();
  if (claim.meta?.changes !== 1) throw fail(409, "Fichier déjà en cours de transfert.");
  const name = keyName(batch,file);
  let uploadedId;
  // FixedLengthStream provides the Content-Length required by B2, without
  // buffering up to 50 MiB in the Worker. B2 verifies the client's SHA-1.
  try {
    const fixed = new FixedLengthStream(row.size);
    const abort = new AbortController();
    const timeout = setTimeout(()=>abort.abort(), 240000);
    let response;
    const pipe = request.body.pipeTo(fixed.writable, { signal: abort.signal });
    // Attach a rejection handler before awaiting the remote response.
    pipe.catch(()=>{});
    try {
      response = await fetch(upload.uploadUrl, {
        method:"POST", redirect:"error", signal:abort.signal,
        headers: {
          Authorization: upload.authorizationToken,
          "X-Bz-File-Name": encodeURIComponent(name),
          "Content-Type": "application/octet-stream",
          "X-Bz-Content-Sha1": row.sha1,
        },
        body:fixed.readable,
      });
      if (!response.ok) throw Error("Upload rejected");
      const got = await response.json();
      uploadedId = got?.fileName === name && typeof got.fileId === "string" ? got.fileId : null;
      await pipe;
      if (!uploadedId || Number(got.contentLength) !== row.size || got.contentSha1 !== row.sha1)
        throw Error("Upload integrity rejected");
    } finally { clearTimeout(timeout); abort.abort(); await pipe.catch(()=>{}); }
    const update = await env.DB.prepare(
      "UPDATE gmail_files SET b2_id=?,state='uploaded' WHERE id=? AND state='uploading' AND EXISTS (SELECT 1 FROM gmail_batches WHERE id=? AND owner_hash=? AND state='staging' AND expires_at>?)"
    ).bind(uploadedId, file, batch, who, Date.now()).run();
    if (update.meta?.changes !== 1) throw Error("Preparation expired");
  } catch {
    // If B2 confirmed an object, remove it; otherwise expiry / lifecycle cleans it.
    if (uploadedId) {
      try { await deleteObject(a, {batch_id:batch,id:file,b2_id:uploadedId}); }
      catch { try { await env.DB.prepare("UPDATE gmail_files SET b2_id=? WHERE id=?").bind(uploadedId,file).run(); } catch {} }
    }
    try { await env.DB.prepare("UPDATE gmail_files SET state='failed' WHERE id=? AND state='uploading'").bind(file).run(); } catch {}
    throw fail(502, "Transfert B2 non confirmé. Aucun e-mail n’a été envoyé.");
  }
  return { ok:true };
}

// Creates random bearer links only after Google identity was checked; the
// transaction claims the batch so the same batch cannot be emailed twice.
async function activateLinkedFiles(request, env, batch) {
  if (!same(batch, ID)) throw fail(400, "Référence de préparation invalide.");
  const who = await owner(request), now = Date.now();
  const b = await env.DB.prepare("SELECT * FROM gmail_batches WHERE id=? AND owner_hash=?").bind(batch,who).first();
  const {results:files} = await env.DB.prepare("SELECT * FROM gmail_files WHERE batch_id=? ORDER BY id").bind(batch).all();
  if (!b || b.state !== "staging" || b.expires_at <= now ||
      !files?.length || files.length > FILE_MAX || files.some(f=>f.state!=="uploaded"||!f.b2_id))
    throw fail(409, "Préparation incomplète, déjà utilisée ou expirée.");
  const total = files.reduce((sum,f)=>sum+Number(f.size),0);
  if (total <= DIRECT_MAX || total > TOTAL_MAX) throw fail(413, "Taille de préparation invalide.");
  await privateB2(env);
  const claim = crypto.randomUUID(), expiry = now + LINK_MS;
  const tokens = await Promise.all(files.map(async f=>{
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    return {id:f.id, name:f.original_name, token, digest:await hash(token)};
  }));
  const outcome = await env.DB.batch([
    env.DB.prepare("UPDATE gmail_batches SET state='active',activation_id=?,expires_at=? WHERE id=? AND owner_hash=? AND state='staging' AND expires_at>? AND NOT EXISTS(SELECT 1 FROM gmail_files WHERE batch_id=? AND state!='uploaded')")
      .bind(claim,expiry,batch,who,now,batch),
    ...tokens.map(t=>env.DB.prepare("UPDATE gmail_files SET token_hash=? WHERE id=? AND batch_id=? AND EXISTS (SELECT 1 FROM gmail_batches WHERE id=? AND activation_id=? AND state='active')")
      .bind(t.digest,t.id,batch,batch,claim))
  ]);
  if (outcome[0]?.meta?.changes !== 1 || outcome.slice(1).some(x=>x.meta?.changes!==1))
    throw fail(409, "Préparation déjà utilisée.");
  const origin = new URL(request.url).origin;
  return { expiry, links:tokens.map(t=>({
    name:t.name, url:origin+"/api/gmail/download?token="+t.token
  })) };
}

async function revokeLinkedFiles(env, batch) {
  if (same(batch,ID))
    await env.DB.prepare("UPDATE gmail_batches SET state='failed',expires_at=? WHERE id=? AND state='active'")
      .bind(Date.now(),batch).run();
}

const downloadHeaders = {
  "Cache-Control":"no-store", "Referrer-Policy":"no-referrer",
  "X-Content-Type-Options":"nosniff", "X-Robots-Tag":"noindex, nofollow, noarchive",
  "Content-Security-Policy":"default-src 'none'; sandbox", "X-Frame-Options":"DENY"
};
function noDownload(status=404) {
  return new Response("Lien indisponible ou expiré.",{status,headers:{...downloadHeaders,"Content-Type":"text/plain; charset=utf-8"}});
}
async function downloadLinkedFile(request, env) {
  try {
    const token = new URL(request.url).searchParams.get("token");
    if (!same(token,HEX64) || !env.DB) return noDownload();
    const row = await env.DB.prepare(
      "SELECT f.* FROM gmail_files f JOIN gmail_batches b ON b.id=f.batch_id WHERE f.token_hash=? AND f.state='uploaded' AND b.state='active' AND b.expires_at>?"
    ).bind(await hash(token),Date.now()).first();
    if (!row?.b2_id || !same(row.batch_id,ID) || !same(row.id,ID)) return noDownload();
    const a = await privateB2(env);
    const upstream = await b2fetch(a.download + "/b2api/v4/b2_download_file_by_id?fileId="+encodeURIComponent(row.b2_id),{
      headers:{Authorization:a.token}
    },240000);
    if (!upstream.ok || !upstream.body) return noDownload(503);
    if (Number(upstream.headers.get("Content-Length")) !== row.size ||
        upstream.headers.get("X-Bz-Content-Sha1") !== row.sha1 ||
        upstream.headers.get("X-Bz-File-Id") !== row.b2_id) {
      await upstream.body.cancel(); return noDownload(503);
    }
    // The indexed B2 object must be the exact private outgoing file.
    if (upstream.headers.get("X-Bz-File-Name") !== encodeURIComponent(keyName(row.batch_id,row.id)) &&
        upstream.headers.get("X-Bz-File-Name") !== keyName(row.batch_id,row.id)) {
      try { await upstream.body.cancel(); } catch {}
      return noDownload(503);
    }
    const filename=safeName(row.original_name);
    const headers={...downloadHeaders,
      "Content-Type":"application/octet-stream",
      "Content-Disposition":'attachment; filename="'+filename.replace(/[^A-Za-z0-9._ -]/g,"_")+'"; filename*=UTF-8\'\''+encodeURIComponent(filename).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase())
    };
    return new Response(upstream.body,{headers});
  } catch { return noDownload(503); }
}

async function cleanupLinkedFiles(env) {
  const now=Date.now();
  const {results:rows}=await env.DB.prepare(
    "SELECT f.* FROM gmail_files f JOIN gmail_batches b ON b.id=f.batch_id WHERE b.expires_at<=? ORDER BY b.expires_at LIMIT 20"
  ).bind(now).all();
  const a=rows.some(r=>r.b2_id)?await privateB2(env):null;
  for (const row of rows) {
    try {
      if (row.b2_id) await deleteObject(a,row);
      await env.DB.prepare("DELETE FROM gmail_files WHERE id=?").bind(row.id).run();
    } catch { console.warn("Gmail outbox: nettoyage à réessayer."); }
  }
  await env.DB.prepare("DELETE FROM gmail_batches WHERE expires_at<=? AND NOT EXISTS (SELECT 1 FROM gmail_files WHERE batch_id=gmail_batches.id)").bind(now).run();
}

function fileError(error) {
  return json({ok:false,error:error.status?error.message:"Stockage des pièces jointes indisponible."},error.status||503);
}
export { DIRECT_MAX,TOTAL_MAX,FILE_MAX,prepareLinkedFiles,uploadLinkedFile,activateLinkedFiles,revokeLinkedFiles,downloadLinkedFile,cleanupLinkedFiles,fileError };
