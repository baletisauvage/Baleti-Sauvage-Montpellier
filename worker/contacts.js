import { normalizePhone, validEmail } from "./validation.js";
import { hash } from "./auth.js";
async function contacts(DB) {
  return (
    (
      await DB.prepare(
        "SELECT id,prenom,nom,email,telephone,active,approval_status,created_at,updated_at FROM contacts WHERE trashed_at IS NULL ORDER BY id DESC LIMIT 2000",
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
// Compare normalized French telephone numbers, including earlier formats.
function phoneSQL(column) {
  const clean = "replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(trim("+column+"),' ',''),'.',''),'-',''),'(',''),')',''),char(9),''),char(10),''),char(13),''),char(160),''),char(8239),'')";
  return "(CASE WHEN substr("+clean+",1,3)='+33' THEN '0'||substr("+clean+",4) WHEN substr("+clean+",1,4)='0033' THEN '0'||substr("+clean+",5) ELSE "+clean+" END)";
}
function matchCoordinates(emailColumn,phoneColumn){
  return "((?<>'' AND lower(trim("+emailColumn+"))=?) OR (?<>'' AND "+phoneSQL(phoneColumn)+"=?))";
}
function coordinateArgs(email,phone){return [email,email,phone,phone];}
const CONTACT_TRASH_FLAG = "EXISTS(SELECT 1 FROM contacts ct WHERE ct.trashed_at IS NOT NULL AND (ct.id=m.contact_id OR (trim(ct.email)<>'' AND lower(trim(ct.email))=lower(trim(m.contact))) OR (trim(ct.telephone)<>'' AND "+phoneSQL("ct.telephone")+"="+phoneSQL("m.contact")+"))) AS contact_trashed";
// Express identification must match exactly one non-empty, valid coordinate.
async function findActiveExpressContact(DB,raw){
  if(typeof raw!=="string"||raw.length>254||/[\x00-\x1f\x7f]/.test(raw))return null;
  const value=raw.trim();
  if(!value)return null;
  let email="",phone="";
  if(value.includes("@")){
    if(!validEmail(value))return null;
    email=value.toLowerCase();
  }else{
    const compact=value.replace(/[\s.()-]/g,"").replace(/^0033/,"+33").replace(/^33(?=[1-9]\d{8}$)/,"+33");
    phone=normalizePhone(compact);
    if(!phone)return null;
  }
  const {results}=await DB.prepare("SELECT prenom FROM contacts WHERE active=1 AND trashed_at IS NULL AND "+matchCoordinates("email","telephone")+" LIMIT 2").bind(...coordinateArgs(email,phone)).all();
  return results?.length===1?results[0]:null;
}
async function saveAdminContact(DB,b,validRecipient){
  const fail=(status,error)=>({status,error});
  if(!b||typeof b!=="object"||Array.isArray(b))return fail(400,"Contact invalide.");
  for(const [field,max] of [["prenom",60],["nom",80],["email",254],["telephone",40]]){
    if(typeof b[field]!=="string"||b[field].length>max||/[\r\n\x00-\x1f\x7f]/.test(b[field]))return fail(400,"Champ invalide : "+field+".");
  }
  const prenom=b.prenom.trim(),nom=b.nom.trim(),email=b.email.trim().toLowerCase(),telephone=normalizePhone(b.telephone.trim().replace(/^0033/,"+33"));
  if((email&&!validRecipient(email))||(b.telephone.trim()&&!telephone)||(!email&&!telephone))return fail(400,"Indique une adresse e-mail ou un téléphone français valide.");
  const match=matchCoordinates("email","telephone"),args=coordinateArgs(email,telephone);
  if(b.id===undefined){
    const r=await DB.prepare("INSERT INTO contacts(prenom,nom,email,telephone,consent,active,approval_status) SELECT ?,?,?,?,0,0,'approved' WHERE NOT EXISTS(SELECT 1 FROM contacts WHERE "+match+")").bind(prenom,nom,email,telephone,...args).run();
    return r.meta.changes?{status:200}:{status:409,error:"Cette adresse ou ce téléphone appartient déjà à une fiche (vérifie aussi la corbeille)."};
  }
  const id=b.id;
  if(!Number.isSafeInteger(id)||id<1||!b.expected||typeof b.expected!=="object")return fail(400,"Identifiant ou version invalide.");
  const old=await DB.prepare("SELECT id,prenom,nom,email,telephone,active,consent,approval_status,updated_at FROM contacts WHERE id=? AND trashed_at IS NULL").bind(id).first();
  if(!old)return fail(404,"Contact introuvable.");
  for(const k of ["prenom","nom","email","telephone","updated_at"])if(String(old[k]??"")!==b.expected[k])return fail(409,"La fiche a changé. Recharge les contacts.");
  const oldEmail=String(old.email||"").trim().toLowerCase(),oldPhone=normalizePhone(String(old.telephone||"").replace(/^0033/,"+33"));
  const changed=oldEmail!==email||oldPhone!==telephone;
  // A name correction preserves the existing subscription. Changed coordinates
  // are not proof that the new address/number has consented.
  const active=changed?0:old.active,consent=changed?0:old.consent,approval=changed?(old.approval_status==="rejected"?"rejected":"approved"):old.approval_status;
  const guard="id=? AND trashed_at IS NULL AND prenom IS ? AND nom IS ? AND email IS ? AND telephone IS ? AND updated_at IS ? AND active IS ? AND consent IS ? AND approval_status IS ? AND NOT EXISTS(SELECT 1 FROM contacts AS other WHERE other.id<>? AND "+matchCoordinates("other.email","other.telephone")+")";
  const guardArgs=[id,old.prenom,old.nom,old.email,old.telephone,old.updated_at,old.active,old.consent,old.approval_status,id,...args];
  const qs=[];
  if(changed&&(oldEmail||oldPhone)){
    // Attach original messages only when the old coordinate identifies this
    // contact unambiguously. Never alter the original sender or message text.
    const original=matchCoordinates("contact","contact");
    qs.push(DB.prepare("UPDATE messages SET contact_id=? WHERE contact_id IS NULL AND "+original+" AND EXISTS(SELECT 1 FROM contacts WHERE "+guard+") AND NOT EXISTS(SELECT 1 FROM contacts WHERE id<>? AND "+match+")")
      .bind(id,...coordinateArgs(oldEmail,oldPhone),...guardArgs,id,...coordinateArgs(oldEmail,oldPhone)));
  }
  qs.push(DB.prepare("UPDATE contacts SET prenom=?,nom=?,email=?,telephone=?,active=?,consent=?,approval_status=?,updated_at=CURRENT_TIMESTAMP WHERE "+guard)
    .bind(prenom,nom,email,telephone,active,consent,approval,...guardArgs));
  const results=await DB.batch(qs);
  if(!results.at(-1)?.meta?.changes)return fail(409,"Coordonnée déjà utilisée ou fiche modifiée depuis son ouverture.");
  return {status:200,coordinatesChanged:changed};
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

export { contacts, contactPayload, phoneSQL, matchCoordinates, coordinateArgs, CONTACT_TRASH_FLAG, findActiveExpressContact, saveAdminContact, attachmentAllowed, publicRateLimited, validFileSignature };
