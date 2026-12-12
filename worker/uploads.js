import { validFileSignature } from "./contacts.js";
import { photoData, paperData, uploadAndIndex, savePhotos, savePapers, photoPublic, paperPublic } from "./media.js";
// Phase 34: bound authenticated multipart uploads before formData() allocates memory.
async function boundedGalleryVideo(req) {
  const max = 50 * 1024 * 1024;
  const length = Number(req.headers.get("Content-Length"));
  const fail = (message, status) => Object.assign(Error(message), { status });
  if (!Number.isSafeInteger(length) || length <= 0)
    throw fail("Taille vidéo manquante ou invalide", 400);
  if (length > max) throw fail("Vidéo limitée à 50 Mo", 413);
  const reader = req.body?.getReader();
  if (!reader) throw fail("Vidéo manquante", 400);
  const bytes = new Uint8Array(length);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > length) {
        await reader.cancel();
        throw fail("Taille vidéo invalide", 413);
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== length) throw fail("Transfert vidéo incomplet", 400);
  return bytes.buffer;
}
async function boundedAdminForm(req) {
  const max = 10 * 1024 * 1024; // 8 MiB file + multipart envelope
  const declared = Number(req.headers.get("Content-Length") || 0);
  if (declared > max) {
    const e = Error("Upload trop volumineux");
    e.status = 413;
    throw e;
  }
  const ct = req.headers.get("Content-Type") || "";
  if (!ct.toLowerCase().startsWith("multipart/form-data")) {
    const e = Error("Formulaire multipart requis");
    e.status = 415;
    throw e;
  }
  const reader = req.body?.getReader();
  if (!reader) {
    const e = Error("Corps manquant");
    e.status = 400;
    throw e;
  }
  let total = 0,
    overflow = false;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        overflow = true;
        break;
      }
      chunks.push(value);
    }
  } finally {
    if (overflow) {
      try {
        await reader.cancel();
      } catch (_) {}
    }
    reader.releaseLock();
  }
  if (overflow) {
    const e = Error("Upload trop volumineux");
    e.status = 413;
    throw e;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(bytes, { headers: { "Content-Type": ct } }).formData();
}

async function uploadPhoto(req, env) {
  const f = await boundedAdminForm(req),
    file = f.get("photo");

  if (!file?.size) throw Error("Choisis une photo.");

  if (file.type !== "image/jpeg")
    throw Error("Format accepté : JPG uniquement.");

  if (file.size > 8 * 1024 * 1024) throw Error("Maximum : 8 Mo.");

  const photoBytes = await file.arrayBuffer();
  if (
    !validFileSignature(file, photoBytes) ||
    new Uint8Array(photoBytes).at(-2) !== 0xff ||
    new Uint8Array(photoBytes).at(-1) !== 0xd9
  )
    throw Error("Photo JPEG invalide.");
  const d = await photoData(env); // refuse a corrupt manifest before any public upload
  const datePhoto = String(f.get("datePhoto") || "").slice(0, 10),
    name = `baleti-${/* @__PURE__ */ new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${crypto.randomUUID().slice(0, 8)}.jpg`;

  let ps = d.photos,
    main = String(f.get("principale") || "") === "1";

  if (main) ps = ps.map((p) => ({ ...p, principale: false }));

  ps.unshift({
    fichier: name,
    titre: String(f.get("titre") || "").trim(),
    datePhoto,
    credit: String(f.get("credit") || "").trim(),
    lien: String(f.get("lien") || "").trim(),
    texteLien: String(f.get("texteLien") || "").trim(),
    visible: String(f.get("visible") || "") === "1" || main,
    principale: main,
    ajouteLe: /* @__PURE__ */ new Date().toISOString(),
  });

  await uploadAndIndex(
    env,
    `photos/${name}`,
    photoBytes,
    () =>
      savePhotos(
        env,
        ps,
        d.file?.sha,
        "Mise \xE0 jour galerie Bal\xE8ti Sauvage",
      ),
    `Ajout photo Bal\xE8ti Sauvage : ${name}`,
  );

  return ps.map(photoPublic);
}


async function uploadPaper(req, env) {
  const f = await boundedAdminForm(req),
    file = f.get("paper");

  if (!file?.size) throw Error("Choisis un document.");

  if (file.size > 8 * 1024 * 1024) throw Error("Maximum : 8 Mo.");

  const original = String(file.name || "document").slice(0, 180),
    ext =
      (original.match(/\.([A-Za-z0-9]{1,8})$/) || [])[1]?.toLowerCase() || "";

  // Documents retain the existing formats; office files are served as downloads with nosniff.
  if (!["pdf", "doc", "docx", "odt", "rtf", "txt"].includes(ext))
    throw Error("Format de document non autorisé.");
  const paperBytes = await file.arrayBuffer();
  if (!validFileSignature(file, paperBytes))
    throw Error("Signature PDF invalide.");
  const d = await paperData(env); // refuse a corrupt manifest before any public upload

  const name = `papier-${/* @__PURE__ */ new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;

  const ps = d.papers;

  ps.unshift({
    fichier: name,
    nomOriginal: original,
    titre: String(f.get("titre") || original).trim(),
    visible: String(f.get("visible") || "") === "1",
    taille: file.size,
    ajouteLe: /* @__PURE__ */ new Date().toISOString(),
  });

  await uploadAndIndex(
    env,
    `papiers/${name}`,
    paperBytes,
    () =>
      savePapers(
        env,
        ps,
        d.file?.sha,
        "Mise \xE0 jour papiers Bal\xE8ti Sauvage",
      ),
    `Ajout papier Bal\xE8ti Sauvage : ${name}`,
  );

  return ps.map(paperPublic);
}



export { boundedGalleryVideo, boundedAdminForm, uploadPhoto, uploadPaper };
