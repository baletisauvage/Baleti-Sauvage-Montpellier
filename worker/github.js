import { GH_OWNER, GH_REPO, GH_BRANCH, PHOTO_MANIFEST, VIDEO_MANIFEST, PAPER_MANIFEST } from "./config.js";
function b64(a) {
  let s = "";

  for (let i = 0; i < a.length; i += 32768)
    s += String.fromCharCode(...a.subarray(i, i + 32768));

  return btoa(s);
}


function from64(s) {
  const b = atob(String(s || "").replace(/\n/g, "")),
    a = new Uint8Array(b.length);

  for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);

  return new TextDecoder().decode(a);
}


async function gh(env, path, method = "GET", body = null, allow404 = false) {
  if (!env.GITHUB_TOKEN) throw Error("Le secret GITHUB_TOKEN est absent.");

  const sp = String(path).split("/").map(encodeURIComponent).join("/"),
    u = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${sp}`,
    o = {
      method,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Baleti-Sauvage-Worker",
      },
    };

  if (body) {
    o.headers["Content-Type"] = "application/json";

    o.body = JSON.stringify(body);
  }

  const r = await fetch(u, o);

  if (allow404 && r.status === 404) return null;

  if (!r.ok) {
    const err = Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 250)}`);
    if (r.status === 409 || r.status === 412) err.status = 409;
    throw err;
  }

  return r.json();
}


async function arrayData(env, path) {
  const local = await env.DB.prepare(
    "SELECT content,revision FROM staging_gallery_manifests WHERE path=?",
  )
    .bind(path)
    .first();
  if (local) {
    const items = JSON.parse(local.content);
    if (!Array.isArray(items)) throw Error("Manifeste V7.1 invalide");
    return { file: { sha: String(local.revision) }, items };
  }
  const f = await gh(env, path, "GET", null, true);

  if (!f) return { file: null, items: [] };

  // Fail closed: a corrupt manifest must never be overwritten as an empty gallery.
  let items;
  try {
    items = JSON.parse(from64(f.content));
  } catch {
    throw Error(`Manifeste GitHub illisible : ${path}`);
  }
  if (!Array.isArray(items)) throw Error(`Manifeste GitHub invalide : ${path}`);
  return { file: f, items };
}


async function saveArray(env, path, items, sha, message) {
  if (![PHOTO_MANIFEST, VIDEO_MANIFEST, PAPER_MANIFEST].includes(path))
    throw Error("Manifeste V7.1 non autorisé");
  if (!Array.isArray(items)) throw Error("Liste de galerie invalide");
  const content = JSON.stringify(items);
  const local = await env.DB.prepare(
    "SELECT revision FROM staging_gallery_manifests WHERE path=?",
  )
    .bind(path)
    .first();
  if (!local) {
    const initial = await gh(env, path, "GET", null, true);
    if (initial && !Array.isArray(JSON.parse(from64(initial.content))))
      throw Error("Manifeste GitHub invalide");
    if (String(initial?.sha || "") !== String(sha || "")) {
      const e = Error("Conflit de galerie");
      e.status = 409;
      throw e;
    }
    const result = await env.DB.prepare(
      "INSERT OR IGNORE INTO staging_gallery_manifests(path,content,revision) VALUES(?,?,1)",
    )
      .bind(path, content)
      .run();
    if (result.meta?.changes !== 1) {
      const e = Error("Conflit V7.1, recharge la galerie");
      e.status = 409;
      throw e;
    }
    return { ok: true };
  }
  if (String(local.revision) !== String(sha)) {
    const e = Error("Conflit V7.1, recharge la galerie");
    e.status = 409;
    throw e;
  }
  const result = await env.DB.prepare(
    "UPDATE staging_gallery_manifests SET content=?,revision=revision+1 WHERE path=? AND revision=?",
  )
    .bind(content, path, local.revision)
    .run();
  if (result.meta?.changes !== 1) {
    const e = Error("Conflit V7.1, recharge la galerie");
    e.status = 409;
    throw e;
  }
  return { ok: true };
}


export { b64, from64, gh, arrayData, saveArray };
