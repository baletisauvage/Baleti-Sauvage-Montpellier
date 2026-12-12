import { normalizePhone, validEmail } from "./validation.js";
import { hash } from "./auth.js";
async function contacts(DB) {
  return (
    (
      await DB.prepare(
        "SELECT id,prenom,email,telephone,active,approval_status,created_at,updated_at FROM contacts ORDER BY id DESC LIMIT 2000",
      ).all()
    ).results || []
  );
}
function contactPayload(b) {
  const prenom = String(b.prenom || "")
    .trim()
    .slice(0, 60);
  const email = String(b.email || "")
    .trim()
    .toLowerCase();
  const telephone = normalizePhone(b.telephone);
  if (
    !prenom ||
    (!email && !telephone) ||
    (email && !validEmail(email)) ||
    (b.telephone && !telephone)
  )
    return null;
  return { prenom, email, telephone };
}
function attachmentAllowed(file) {
  const ext = String(file.name || "")
    .split(".")
    .pop()
    .toLowerCase();
  const types = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    pdf: "application/pdf",
    txt: "text/plain",
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    odt: "application/vnd.oasis.opendocument.text",
    rtf: "application/rtf",
  };
  return (
    !!types[ext] &&
    (!file.type ||
      file.type === types[ext] ||
      file.type === "application/octet-stream")
  );
}
// Phase 5: public submission throttling and binary signature checks.
async function publicRateLimited(request, env, category, max = 6) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = await hash("public:" + category + ":" + ip);
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - 3600;
  // Atomic UPSERT: concurrent requests cannot all pass based on a stale SELECT.
  await env.DB.prepare(
    `INSERT INTO public_request_limits(key,count,window_start) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET
      count=CASE WHEN window_start < ? THEN 1 ELSE count+1 END,
      window_start=CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END`,
  )
    .bind(key, now, cutoff, cutoff)
    .run();
  const row = await env.DB.prepare(
    "SELECT count FROM public_request_limits WHERE key=?",
  )
    .bind(key)
    .first();
  return Number(row?.count || 0) > max;
}
function validFileSignature(file, bytes) {
  const ext = String(file.name || "")
    .split(".")
    .pop()
    .toLowerCase();
  const b = new Uint8Array(bytes);
  const begins = (...v) => v.every((x, i) => b[i] === x);
  if (ext === "jpg" || ext === "jpeg") return begins(0xff, 0xd8, 0xff);
  if (ext === "png")
    return begins(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (ext === "pdf") return begins(0x25, 0x50, 0x44, 0x46, 0x2d);
  if (ext === "doc")
    return begins(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
  if (ext === "docx" || ext === "odt") return begins(0x50, 0x4b, 0x03, 0x04);
  if (ext === "rtf")
    return new TextDecoder().decode(b.slice(0, 5)) === "{\\rtf";
  if (ext === "txt") return !b.includes(0);
  if (ext === "webm") return begins(0x1a, 0x45, 0xdf, 0xa3);
  if (ext === "mov")
    return (
      b.length >= 12 &&
      String.fromCharCode(...b.slice(4, 8)) === "ftyp" &&
      /qt  /.test(new TextDecoder().decode(b.slice(8, 32)))
    );
  if (ext === "mp4")
    return (
      b.length >= 12 &&
      begins(0x00, 0x00, 0x00) &&
      String.fromCharCode(...b.slice(4, 8)) === "ftyp"
    );
  // Other document types require more complete container validation; do not
  // claim that checking the extension/MIME alone verifies their contents.
  return true;
}

export { contacts, contactPayload, attachmentAllowed, publicRateLimited, validFileSignature };
