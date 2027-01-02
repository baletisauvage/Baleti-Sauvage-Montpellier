import { json, apiError } from "./http.js";
import { claimHistory, finishHistory } from "./gmail-history.js";
import { MAX_BACKGROUND, SITE_URL, resolveAppearance, htmlMessage } from "./gmail-theme.js";
import { DEFAULT_BACKGROUND, FAVICON } from "./gmail-theme-assets.js";
import { DIRECT_MAX, TOTAL_MAX, FILE_MAX, prepareLinkedFiles, activateLinkedFiles,
  revokeLinkedFiles, fileError } from "./gmail-files.js";

const SENDER = "baletisauvage@gmail.com";
const SENDER_NAME = "Balèti Sauvage Montpellier";
const SUBJECT = "Balèti Sauvage Montpellier";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const IDENTITY_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const SEND_URL = "https://gmail.googleapis.com/upload/gmail/v1/users/" +
  encodeURIComponent(SENDER) + "/messages/send?uploadType=media";
const MAX_FORM = DIRECT_MAX + 512 * 1024;
const MAX_TEXT = 30000;

const failure = (status, message, uncertain = false) =>
  Object.assign(new Error(message), { status, uncertain });

function configured(env) {
  return ["GMAIL_PERSONAL_CLIENT_ID", "GMAIL_PERSONAL_CLIENT_SECRET", "GMAIL_PERSONAL_REFRESH_TOKEN", "GMAIL_PERSONAL_ACCOUNT_SUB"]
    .every(key => typeof env[key] === "string" && env[key].trim().length > 0);
}

async function googleFetch(url, options = {}, timeout = 25000) {
  // Do not follow redirects with credentials; bound the duration of remote calls.
  return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(timeout) });
}

async function verifiedToken(env) {
  if (!configured(env))
    throw failure(503, "Gmail Balèti non configuré. Aucun mail ne sera envoyé.");
  let token, identity;
  try {
    const response = await googleFetch(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        client_id: env.GMAIL_PERSONAL_CLIENT_ID,
        client_secret: env.GMAIL_PERSONAL_CLIENT_SECRET,
        refresh_token: env.GMAIL_PERSONAL_REFRESH_TOKEN,
        grant_type: "refresh_token",
      }),
    });
    if (!response.ok) throw Error("OAuth rejected");
    token = await response.json();
    if (typeof token.access_token !== "string" || !token.access_token ||
        String(token.token_type).toLowerCase() !== "bearer") throw Error("OAuth invalid");
    const user = await googleFetch(IDENTITY_URL, {
      headers: { Authorization: "Bearer " + token.access_token },
    });
    if (!user.ok) throw Error("Identity unavailable");
    identity = await user.json();
  } catch {
    throw failure(503, "Impossible de vérifier l’autorisation Google. Aucun mail ne sera envoyé.");
  }
  if (identity?.email !== SENDER || identity.email_verified !== true ||
      typeof identity.sub !== "string" || identity.sub !== env.GMAIL_PERSONAL_ACCOUNT_SUB)
    throw failure(403, "Le compte Google autorisé n’est pas le compte Balèti vérifié. Envoi bloqué.");
  return token.access_token;
}

// Only one ASCII mailbox, no addresses list, display name, whitespace or header delimiters.
function validRecipient(value) {
  if (typeof value !== "string" || value.length > 254 || /[\r\n]/.test(value)) return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  return local.length <= 64 &&
    /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/.test(local) &&
    /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(domain);
}

async function boundedForm(request) {
  const ct = request.headers.get("Content-Type") || "";
  if (!ct.toLowerCase().startsWith("multipart/form-data;"))
    throw failure(415, "Formulaire d’envoi invalide.");
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_FORM))
    throw failure(413, "Envoi trop volumineux.");
  const reader = request.body?.getReader();
  if (!reader) throw failure(400, "Formulaire d’envoi manquant.");
  let total = 0, overflow = false;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { reader.releaseLock(); controller.close(); return; }
        total += value.byteLength;
        if (total > MAX_FORM) {
          overflow = true;
          try { await reader.cancel(); } catch {}
          reader.releaseLock();
          controller.error(Error("Form too large")); return;
        }
        controller.enqueue(value);
      } catch (error) {
        try { reader.releaseLock(); } catch {}
        controller.error(error);
      }
    },
    cancel(reason) { return reader.cancel(reason).finally(()=>reader.releaseLock()); }
  });
  try { return await new Response(stream, { headers:{ "Content-Type":ct } }).formData(); }
  catch { throw failure(overflow ? 413 : 400, overflow ? "Envoi trop volumineux." : "Formulaire d’envoi invalide."); }
}

function b64(bytes) {
  const pieces = [];
  for (let i = 0; i < bytes.length; i += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return btoa(pieces.join(""));
}
const utf8 = value => new TextEncoder().encode(value);
const fold = encoded => (encoded.match(/.{1,76}/g) || [""]).join("\r\n");

function safeFilename(name) {
  // Strip paths, controls and header delimiters; preserve extension and non-ASCII via RFC 2231.
  return String(name || "piece-jointe").replace(/[\x00-\x1f\x7f/\\]/g, "_")
    .slice(0, 100) || "piece-jointe";
}
function filenameParameter(name) {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, "_");
  // Well-formed strings prevent URIError on a truncated surrogate pair.
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g,
    char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  // Fold a UTF-8 name into short RFC 2231 continuation parameters; preserve escape triplets.
  const tokens = encoded.match(/%[0-9A-F]{2}|./g) || [];
  const chunks = [];
  let chunk = "";
  for (const token of tokens) {
    if (chunk.length + token.length > 48) { chunks.push(chunk); chunk = ""; }
    chunk += token;
  }
  if (chunk) chunks.push(chunk);
  const extended = chunks.length <= 1
    ? "filename*=UTF-8''" + (chunks[0] || "")
    : chunks.map((part, i) => "filename*" + i + "*=" + (i === 0 ? "UTF-8''" : "") + part).join(";\r\n ");
  return 'filename="' + ascii + '";\r\n ' + extended;
}

async function readMessage(request) {
  const data = await boundedForm(request);
  if ([...data.keys()].some(key => !["to", "body", "attachments", "batch", "theme", "background", "subject", "attempt"].includes(key)) ||
      data.getAll("to").length !== 1 || data.getAll("body").length !== 1 || data.getAll("batch").length > 1 ||
      data.getAll("theme").length > 1 || data.getAll("background").length > 1 || data.getAll("subject").length > 1 || data.getAll("attempt").length > 1)
    throw failure(400, "Champs d’envoi invalides.");
  const rawRecipient = data.get("to");
  const body = data.get("body");
  if (!validRecipient(rawRecipient) || typeof body !== "string" ||
      !body.trim() || body.length > MAX_TEXT)
    throw failure(400, "Destinataire ou message invalide (30 000 caractères maximum).");
  const files = data.getAll("attachments");
  const batch = data.get("batch");
  if (batch !== null && (typeof batch !== "string" || !batch || files.length))
    throw failure(400, "Préparation de pièces jointes invalide.");
  if (files.length > FILE_MAX || files.some(f =>
    typeof f !== "object" || typeof f.arrayBuffer !== "function" || !f.size) ||
    files.reduce((total, f) => total + f.size, 0) > DIRECT_MAX)
    throw failure(413, "Maximum 5 pièces jointes non vides et 20 Mio en envoi direct.");
  const theme=data.get("theme"), background=data.get("background");
  if (theme !== null && !["plain","light","default","site","banner","custom","none"].includes(theme) ||
      theme==="custom" && (!background || typeof background.arrayBuffer!=="function" || background.type!=="image/jpeg" || !background.size || background.size>MAX_BACKGROUND) ||
      theme!=="custom" && background!==null)
    throw failure(400,"Apparence du mail invalide.");
  const subject=data.get("subject")??SUBJECT, attempt=data.get("attempt");
  if(typeof subject!=="string"||!subject.trim()||subject.length>150||/[\x00-\x1f\x7f]/.test(subject)||
    attempt!==null&&(typeof attempt!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(attempt)))
    throw failure(400,"Objet ou référence d’envoi invalide.");
  return { to: rawRecipient, body, files, batch, theme, background,subject:subject.trim(),attempt };
}

// Stream the RFC 822 message to Gmail's media-upload endpoint. Individual
// file slices are small and encoded to MIME base64 just once (not JSON/base64url).
function textPart(type, body) {
  return ["Content-Type: " + type + "; charset=UTF-8", "Content-Transfer-Encoding: base64", "", fold(b64(utf8(body.replace(/\r\n|\r|\n/g,"\r\n"))))];
}
const randomId=()=>crypto.randomUUID().replace(/-/g,"");
// Keep each image in multipart/related with the HTML that references it.
function inlineImage(type, id, data) {
  return ["Content-Type: "+type, "Content-Disposition: inline",
    "Content-ID: <"+id+">", "Content-Transfer-Encoding: base64", "", fold(data)];
}
function messageParts(message) {
  const plain=textPart("text/plain",message.body+(message.appearance&&!message.appearance.light?"\n\n"+SITE_URL:""));
  if(!message.appearance)return plain;
  const alt="baleti_alt_"+randomId();
  const rel="baleti_rel_"+randomId();
  const cid=()=>randomId()+"@baletisauvage.github.io";
  const ids={html:cid(),logo:cid(),background:cid(),banner:cid()};
  const [htmlType,...htmlBody]=textPart("text/html",htmlMessage(message,ids));
  const parts=['Content-Type: multipart/alternative; boundary="'+alt+'"',"","--"+alt,...plain,"--"+alt,
    'Content-Type: multipart/related; boundary="'+rel+'"; type="text/html";',
    ' start="<'+ids.html+'>"',"","--"+rel,htmlType,"Content-ID: <"+ids.html+">",...htmlBody,
    "--"+rel,...inlineImage("image/png",ids.logo,FAVICON)];
  if(message.appearance.background)parts.push("--"+rel,...inlineImage("image/jpeg",ids.background,message.appearance.background));
  if(message.appearance.banner)parts.push("--"+rel,...inlineImage("image/jpeg",ids.banner,DEFAULT_BACKGROUND));
  return [...parts,"--"+rel+"--","--"+alt+"--"];
}
// RFC 2047: fold encoded UTF-8 words at character boundaries.
function subjectHeader(subject) {
  const words=[];let chunk="";
  for(const char of subject){if(utf8(chunk+char).length>42){words.push(chunk);chunk="";}chunk+=char;}
  if(chunk)words.push(chunk);
  return words.map(word=>"=?UTF-8?B?"+b64(utf8(word))+"?=").join("\r\n ");
}
async function* mimeChunks(message) {
  const {to,files}=message;
  const lines = ["From: " + subjectHeader(SENDER_NAME) + " <" + SENDER + ">", "To: " + to,
    "Date: " + new Date().toUTCString().replace(/GMT$/, "+0000"),
    "Subject: " + subjectHeader(message.subject), "MIME-Version: 1.0"];
  const text=messageParts(message);
  if (!files.length) {yield utf8([...lines,...text,""].join("\r\n"));return;}
  const boundary="baleti_"+randomId();
  yield utf8([...lines,'Content-Type: multipart/mixed; boundary="'+boundary+'"',"","--"+boundary,...text,""].join("\r\n"));
  for (const file of files) {
    yield utf8(["--"+boundary,"Content-Type: application/octet-stream",
      "Content-Disposition: attachment; "+filenameParameter(safeFilename(file.name)),
      "Content-Transfer-Encoding: base64","",""].join("\r\n"));
    const chunkSize=57*1024;
    for(let i=0;i<file.size;i+=chunkSize) {
      const bytes=new Uint8Array(await file.slice(i,i+chunkSize).arrayBuffer());
      yield utf8(fold(b64(bytes))+"\r\n");
    }
  }
  yield utf8("--"+boundary+"--\r\n");
}
function mimeStream(message) {
  const iterator=mimeChunks(message);
  return new ReadableStream({
    async pull(controller) {
      try {
        const {value,done}=await iterator.next();
        if(done)controller.close(); else controller.enqueue(value);
      } catch(error){controller.error(error);}
    },
    cancel(){return iterator.return();}
  });
}

async function gmailPrepare(request,env) {
  try {
    await verifiedToken(env);
    return json({ok:true,...await prepareLinkedFiles(request,env)});
  } catch(error){return fileError(error);}
}

// Both operations are reached only after the Worker's existing administrator
// session check and, for writes, the allowed-Origin check.
async function gmailStatus(env) {
  try {
    await verifiedToken(env);
    return json({ ok: true, sender: SENDER, verified: true, maxAttachments: FILE_MAX, maxDirectBytes: DIRECT_MAX, maxBytes: TOTAL_MAX });
  } catch (error) {
    return apiError(json, error.status ? error.message : "Vérification Gmail impossible.", error.status || 503);
  }
}

async function gmailSend(request, env) {
  let attempt=null, attempted=false;
  try {
    if (!configured(env)) throw failure(503, "Gmail Balèti non configuré. Aucun mail ne sera envoyé.");
    const message = await readMessage(request);
    if(env.DB){
      try{attempt=await claimHistory(env.DB,message);}catch{throw failure(503,"Historique indisponible. Aucun mail ne sera envoyé.");}
      if(!attempt)throw failure(409,"Cet envoi est déjà enregistré. Vérifie l’historique avant de réessayer.",true);
    }
    message.appearance=await resolveAppearance(message,env);
    const token = await verifiedToken(env);
    if(message.batch) {
      const linked=await activateLinkedFiles(request,env,message.batch);
      message.links=linked.links;
      message.body += "\n\nPièces jointes à télécharger (liens valables 7 jours ; ne les partage pas) :\n" +
        linked.links.map(link=>link.name+" : "+link.url).join("\n");
    }
    // Client input cannot set From, Reply-To, Cc, Bcc, userId or OAuth credentials.
    // Always use the exact verified account and never retry or open another mail app.
    let result;
    try {
      attempted=true;
      const response = await googleFetch(SEND_URL, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "message/rfc822" },
        body: mimeStream(message),
      }, 240000);
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          if(message.batch) await revokeLinkedFiles(env,message.batch).catch(()=>{});
          throw failure(503, "Google a refusé l’autorisation d’envoi. Aucun autre compte ne sera utilisé.");
        }
        throw failure(502, "Gmail n’a pas confirmé l’envoi. Vérifie les messages envoyés avant de réessayer.", true);
      }
      result = await response.json();
      if (typeof result?.id !== "string" || !result.id) throw Error("Missing message ID");
    } catch (error) {
      if (error.status) throw error;
      throw failure(502, "État de l’envoi inconnu. Vérifie les messages envoyés avant de réessayer.", true);
    }
    let historyRecorded=true;
    if(attempt)try{await finishHistory(env.DB,attempt,"sent",result.id);}catch{historyRecorded=false;}
    return json({ ok: true, sender: SENDER, messageId: result.id,...(historyRecorded?{}:{historyRecorded:false}) });
  } catch (error) {
    if(attempt)try{await finishHistory(env.DB,attempt,error.uncertain||attempted&&!error.status?"uncertain":"failed");}catch{}
    return json({ ok: false, error: error.status ? error.message : "Préparation Gmail impossible. Aucun mail envoyé.",
      ...(error.uncertain ? { uncertain: true } : {}) }, error.status || 500);
  }
}

export { gmailStatus, gmailSend, gmailPrepare, validRecipient };
