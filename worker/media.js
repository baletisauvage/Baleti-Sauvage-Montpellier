import { API_ORIGIN, GH_BRANCH, PHOTO_MANIFEST, VIDEO_MANIFEST, PAPER_MANIFEST } from "./config.js";
import { arrayData, saveArray, gh } from "./github.js";
import { v71GalleryPut, v71GalleryDelete } from "./storage.js";
function cleanPhoto(x) {
  return {
    fichier: String(x?.fichier || ""),
    titre: String(x?.titre || "").slice(0, 100),
    datePhoto: String(x?.datePhoto || "").slice(0, 10),
    credit: String(x?.credit || "").slice(0, 120),
    lien: /^https?:\/\//i.test(String(x?.lien || ""))
      ? String(x.lien).slice(0, 500)
      : "",
    texteLien: String(x?.texteLien || "").slice(0, 80),
    visible: x?.visible !== false,
    principale: !!x?.principale,
    ajouteLe: String(x?.ajouteLe || ""),
  };
}


function photoPublic(p) {
  return {
    ...cleanPhoto(p),
    url: `${API_ORIGIN}/api/media/file?kind=photos&file=${encodeURIComponent(p.fichier)}`,
  };
}


async function photoData(env) {
  const d = await arrayData(env, PHOTO_MANIFEST);

  return { file: d.file, photos: d.items.map(cleanPhoto) };
}


async function savePhotos(env, p, sha, m) {
  return saveArray(env, PHOTO_MANIFEST, p.map(cleanPhoto), sha, m);
}


function youtubeId(url) {
  const s = String(url || "").trim();

  try {
    const u = new URL(s);

    if (u.hostname === "youtu.be") return u.pathname.slice(1).split("/")[0];

    if (/(^|\.)youtube\.com$/i.test(u.hostname)) {
      if (u.pathname === "/watch") return u.searchParams.get("v") || "";

      const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/?]+)/);

      if (m) return m[1];
    }
  } catch {}

  return /^[A-Za-z0-9_-]{11}$/.test(s) ? s : "";
}


function cleanVideo(v) {
  const id = String(v?.youtubeId || "");

  return {
    youtubeId: /^[A-Za-z0-9_-]{11}$/.test(id) ? id : "",
    titre: String(v?.titre || "")
      .trim()
      .slice(0, 120),
    url: `https://www.youtube.com/watch?v=${id}`,
    dateVideo: String(v?.dateVideo || "").slice(0, 10),
    evenement: String(v?.evenement || "")
      .trim()
      .slice(0, 120),
    visible: v?.visible !== false,
    principale: !!v?.principale,
    ajouteLe: String(v?.ajouteLe || ""),
  };
}


async function videoData(env) {
  const d = await arrayData(env, VIDEO_MANIFEST);

  return {
    file: d.file,
    videos: d.items
      .map((v) =>
        v?.direct && v?.fichier
          ? { ...v, visible: v.visible !== false }
          : cleanVideo(v),
      )
      .filter((v) => v.youtubeId || (v.direct && v.fichier)),
  };
}


async function saveVideos(env, v, sha, m) {
  return saveArray(
    env,
    VIDEO_MANIFEST,
    v.map((x) =>
      x?.direct && x?.fichier
        ? { ...x, visible: x.visible !== false }
        : cleanVideo(x),
    ),
    sha,
    m,
  );
}


function chronologicalMedia(items, key) {
  return items.sort((a, b) => {
    const when = (o) =>
      String(
        o[key] || o.date_media || o.ajouteLe || o.published_at || "",
      ).trim();
    const norm = (o) => {
      const raw = when(o).replace(" ", "T");
      return /^\\d{4}-\\d{2}-\\d{2}$/.test(raw) ? raw + "T00:00:00" : raw;
    };
    return norm(b).localeCompare(norm(a));
  });
}
function cleanPaper(x) {
  return {
    fichier: String(x?.fichier || ""),
    nomOriginal: String(x?.nomOriginal || ""),
    titre: String(x?.titre || "")
      .trim()
      .slice(0, 120),
    visible: x?.visible !== false,
    datePapier: String(x?.datePapier || x?.date || "").slice(0, 10),
    taille: Number(x?.taille || 0),
    ajouteLe: String(x?.ajouteLe || ""),
  };
}


function paperPublic(p) {
  return {
    ...cleanPaper(p),
    url: `${API_ORIGIN}/api/media/file?kind=papiers&file=${encodeURIComponent(p.fichier)}`,
  };
}


async function paperData(env) {
  const d = await arrayData(env, PAPER_MANIFEST);

  return { file: d.file, papers: d.items.map(cleanPaper) };
}


async function savePapers(env, p, sha, m) {
  return saveArray(env, PAPER_MANIFEST, p.map(cleanPaper), sha, m);
}


// Compensating action: GitHub Contents API cannot atomically commit media and manifest.
// If the manifest write fails, remove only the newly uploaded file (using its exact SHA).
// Failure of the compensation is reported, never silently treated as success.
async function uploadAndIndex(env, path, bytes, manifestWrite, message) {
  const [kind, file] = path.split("/");
  const ext = file.split(".").pop().toLowerCase();
  const mime =
    kind === "photos"
      ? "image/jpeg"
      : {
          pdf: "application/pdf",
          doc: "application/msword",
          docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          odt: "application/vnd.oasis.opendocument.text",
          rtf: "application/rtf",
          txt: "text/plain",
        }[ext] || "application/octet-stream";
  await v71GalleryPut(env, kind, file, bytes, mime);
  try {
    await manifestWrite();
  } catch (e) {
    try {
      await v71GalleryDelete(env, kind, file);
    } catch (_) {}
    throw e;
  }
}

// Durable cleanup queue: never delete a file that is still referenced by a manifest.
async function cleanupGithubQueue(env, max = 20) {
  const rows =
    (
      await env.DB.prepare(
        "SELECT path,sha,kind FROM github_cleanup_queue ORDER BY created_at LIMIT ?",
      )
        .bind(max)
        .all()
    ).results || [];
  const results = [];
  for (const row of rows) {
    try {
      const manifest =
        row.kind === "photo" ? await photoData(env) : await paperData(env);
      const filename = row.path.split("/").pop();
      if(row.kind==="photo"&&await env.DB.prepare("SELECT photo_key FROM photo_trash WHERE source='gallery' AND photo_key=?").bind(filename).first()){
        results.push({path:row.path,status:"referenced"});
        continue;
      }
      if(row.kind!=="photo"&&await env.DB.prepare("SELECT media_key FROM media_trash WHERE kind='document' AND source='gallery' AND media_key=?").bind(filename).first()){
        results.push({path:row.path,status:"referenced"});
        continue;
      }
      const entries = row.kind === "photo" ? manifest.photos : manifest.papers;
      if (entries.some((x) => x.fichier === filename)) {
        results.push({ path: row.path, status: "referenced" });
        continue;
      }
      const current = await gh(env, row.path, "GET", null, true);
      if (!current || current.sha !== row.sha) {
        // A different version must never be removed using a stale queue entry.
        await env.DB.prepare(
          "DELETE FROM github_cleanup_queue WHERE path=? AND sha=?",
        )
          .bind(row.path, row.sha)
          .run();
        results.push({
          path: row.path,
          status: current ? "changed" : "already_deleted",
        });
        continue;
      }
      await gh(env, row.path, "DELETE", {
        message: `Nettoyage fichier non référencé : ${row.path}`,
        sha: row.sha,
        branch: GH_BRANCH,
      });
      await env.DB.prepare(
        "DELETE FROM github_cleanup_queue WHERE path=? AND sha=?",
      )
        .bind(row.path, row.sha)
        .run();
      results.push({ path: row.path, status: "deleted" });
    } catch (e) {
      await env.DB.prepare(
        "UPDATE github_cleanup_queue SET attempts=attempts+1,last_error=? WHERE path=? AND sha=?",
      )
        .bind(String(e.message || e).slice(0, 250), row.path, row.sha)
        .run();
      results.push({ path: row.path, status: "failed" });
    }
  }
  return results;
}


export { cleanPhoto, photoPublic, photoData, savePhotos, youtubeId, cleanVideo, videoData, saveVideos, chronologicalMedia, cleanPaper, paperPublic, paperData, savePapers, uploadAndIndex, cleanupGithubQueue };
