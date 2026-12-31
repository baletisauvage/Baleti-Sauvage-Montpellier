import { gmailStatus, gmailSend, gmailPrepare, validRecipient } from "./worker/gmail.js";
import { gmailTheme } from "./worker/gmail-theme.js";
import { gmailHistory } from "./worker/gmail-history.js";
import { uploadLinkedFile, downloadLinkedFile, cleanupLinkedFiles, fileError } from "./worker/gmail-files.js";
import { forumRoute, purgeForum, FORUM_PURGE_CRON } from "./worker/forum.js";
import { contacts, contactPayload, matchCoordinates, coordinateArgs, CONTACT_TRASH_FLAG, findActiveExpressContact, saveAdminContact, attachmentAllowed, publicRateLimited, validFileSignature } from "./worker/contacts.js";
import { boundedGalleryVideo, boundedAdminForm, uploadPhoto, uploadPaper } from "./worker/uploads.js";
import { cleanPhoto, photoPublic, photoData, savePhotos, youtubeId, cleanVideo, videoData, saveVideos, chronologicalMedia, cleanPaper, paperPublic, paperData, savePapers, cleanupGithubQueue } from "./worker/media.js";
import { arrayData, saveArray } from "./worker/github.js";
import { API_ORIGIN, PHOTO_MANIFEST, VIDEO_MANIFEST, PAPER_MANIFEST } from "./worker/config.js";
import { v71B2Auth, v71GalleryPut, v71GalleryDelete, v71MediaCopy, attachmentPut, attachmentGet, attachmentDelete, storageReport } from "./worker/storage.js";
import { ensureInitialized, settings, save, overrides, locations, messages } from "./worker/database.js";
import { listTrash, moveToTrash, restoreMessage, permanentlyDeleteMessage, purgeExpiredMessages } from "./worker/message-trash.js";
import { listContactTrash, moveContactsToTrash, restoreContact, purgeContact, purgeExpiredContacts } from "./worker/contact-trash.js";
import { archivePhoto,listPhotoTrash,restorePhoto,purgePhoto,purgeExpiredPhotos,previewPhoto } from "./worker/photo-trash.js";
import { validKind,archiveMedia,listMediaTrash,restoreMedia,purgeMedia,purgeExpiredMedia } from "./worker/media-trash.js";
import { safe, hash, auth, rateKey, reserveLoginAttempt } from "./worker/auth.js";
import { SITE, headers, json, apiError, secureResponse } from "./worker/http.js";
import { validHttpUrl, cleanLinks, validEmail, normalizePhone, coordsOK } from "./worker/validation.js";


var COOKIE = "baleti_admin";

var SESSION = 43200;

// Dates de tournage facultatives : conserver les vidéos sans date, refuser les dates invalides.
function validVideoDate(value) {
  return value === undefined || value === "" ||
    (typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number(value.slice(0, 4)) >= 1000 &&
      !Number.isNaN(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value);
}

// Les publications peuvent être masquées à tout moment : aucune copie HTTP
// ne doit être conservée. L'accès administratif utilise la session existante.
const PUBLISHED_ADMIN_ORIGIN = "https://baleti-admin-secure.baletisauvage.workers.dev";
function publishedHeaders(request, admin = false) {
  const origin = request.headers.get("Origin");
  return {
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    ...(admin ? {
      "Access-Control-Allow-Origin": origin === PUBLISHED_ADMIN_ORIGIN ? origin : SITE,
      "Vary": "Origin, Cookie",
    } : {}),
  };
}

// API : contacts, messages multipart et pièces jointes privées dans B2.
var worker_default = {
  async scheduled(event, env) {
    if (event.cron === "17 * * * *") {
      try {
        await cleanupLinkedFiles(env);
      } finally {
        try {
          await purgeExpiredContacts(env.DB);
        } finally {
          try {
            await purgeExpiredMessages(env);
          } finally {
            try { await purgeExpiredPhotos(env); }
            finally { await purgeExpiredMedia(env); }
          }
        }
      }
      return;
    }
    if (event.cron === FORUM_PURGE_CRON)
      await purgeForum(env);
  },
  async fetch(request, env) {
    return secureResponse(await handleRequest(request, env));
  },
};

async function handleRequest(request, env) {
    if (new URL(request.url).pathname === "/api/gmail/download" && request.method === "GET")
      return downloadLinkedFile(request, env);
    if (new URL(request.url).pathname.startsWith("/api/forum")) {
      try {
        const result = await forumRoute(request, env, auth);
        if (result) return result;
      } catch (error) {
        console.error("Forum API error", error);
        return apiError(json, "Forum temporairement indisponible", 500);
      }
    }

    if (request.method === "OPTIONS") {
      const origin = request.headers.get("Origin");
      const path = new URL(request.url).pathname;
      if (
        (path === "/api/published/admin/file" || path === "/api/published/admin" || path === "/api/photos/trash/file") &&
        (origin === SITE || origin === PUBLISHED_ADMIN_ORIGIN)
      )
        return new Response(null, {
          status: 204,
          headers: headers({
            ...publishedHeaders(request, true),
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Range",
          }),
        });
      if (origin !== SITE)
        return new Response(null, { status: 403 });
      return new Response(null, { headers: headers() });
    }
    // Public/admin API writes originate on GitHub Pages. The unsubscribe
    // confirmation form is hosted by this Worker and submits to its own origin.
    // Do not extend this exception to any other POST endpoint.
    if (request.method === "POST") {
      const origin = request.headers.get("Origin");
      const url = new URL(request.url);
      const isConfirmation =
        url.pathname === "/api/contacts/unsubscribe/confirm" ||
        url.pathname === "/api/contacts/confirm";
      if (
        origin !== SITE &&
        !(isConfirmation && origin === url.origin) &&
        !(
          (url.pathname === "/api/login" ||
            url.pathname === "/api/messages" ||
            url.pathname === "/api/admin/migrate-gallery-v71" ||
            url.pathname === "/api/admin/gallery-v71/upload" ||
            url.pathname === "/api/admin/gallery-v71/delete") &&
          url.hostname === "baleti-sauvage.baletisauvage.workers.dev" &&
          origin === url.origin
        )
      )
        return apiError(json, "Origine non autorisée", 403);
    }

    try {
      if (!env.DB)
        return apiError(json, "Base D1 non connect\xE9e", 500);

      const url = new URL(request.url);
      const p = url.pathname;

      if (p === "/admin-galerie" && request.method === "GET")
        return Response.redirect(
          new URL("/admin-galerie-b2-v71", request.url).toString(),
          302,
        );
      if (p === "/admin-v71" && request.method === "GET")
        return new Response(
          "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Balèti V7.1 - Connexion</title><style>body{font:16px system-ui;max-width:480px;margin:8vh auto;padding:20px}input,button{display:block;box-sizing:border-box;width:100%;padding:12px;margin:12px 0;font:inherit}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eee;padding:12px}</style><h1>Administration V7.1</h1><p>Connexion à l’administration Balèti Sauvage.</p><form id=\"f\"><label>Mot de passe administrateur<input id=\"pw\" type=\"password\" autocomplete=\"current-password\" required></label><button>Se connecter</button></form><button id=\"b\" type=\"button\">Vérifier Backblaze B2</button><p><a href=\"/admin-galerie-b2-v71\">Gérer les photos, vidéos et PDF sur B2 (V7.1)</a></p><pre id=\"out\" aria-live=\"polite\">Prêt.</pre><script>const out=document.getElementById('out');document.getElementById('f').onsubmit=async e=>{e.preventDefault();const pw=document.getElementById('pw');try{const r=await fetch('/api/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw.value})});pw.value='';out.textContent=JSON.stringify(await r.json(),null,2)}catch(e){out.textContent='Connexion impossible'}};document.getElementById('b').onclick=async()=>{try{const r=await fetch('/api/admin/b2-check',{credentials:'same-origin'});out.textContent=JSON.stringify(await r.json(),null,2)}catch(e){out.textContent='Diagnostic inaccessible'}};</script></html>",
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy":
                "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
            },
          },
        );
      if (p === "/admin-galerie-b2-v71" && request.method === "GET")
        return new Response(
          "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Galerie B2 V7.1</title><style>body{font:16px system-ui;max-width:800px;margin:auto;padding:24px;line-height:1.5}button,input,select{font:inherit;padding:9px;margin:5px}li{margin:10px 0}</style><h1>Administration de la galerie V7.1</h1><p><button id=\"health\" type=\"button\">Vérifier les fichiers B2</button> <button id=\"deephealth\" type=\"button\">Tester la lecture réelle B2</button></p><p>Connecte-toi d'abord à <a href=\"/admin-v71\">l'administration V7.1</a>. Les fichiers du site officiel sont conservés.</p><form id=\"f\"><select name=\"kind\"><option value=\"photos\">Photo JPG</option><option value=\"videos\">Vidéo MP4</option><option value=\"papiers\">PDF</option></select><input name=\"title\" placeholder=\"Titre\"><input type=\"file\" name=\"file\" accept=\"image/jpeg,video/mp4,application/pdf\" required><small>8 Mo maximum par fichier.</small><button>Ajouter sur B2</button></form><p id=\"state\">Prêt</p><ul id=\"list\"></ul><script>var state=document.getElementById('state'),list=document.getElementById('list');document.getElementById('deephealth').onclick=async()=>{state.textContent='Lecture B2 en cours…';try{var r=await fetch('/api/admin/gallery-v71/health/deep'),d=await r.json();state.textContent=JSON.stringify(d,null,2)}catch(e){state.textContent=String(e)}};document.getElementById('health').onclick=async()=>{try{var r=await fetch('/api/admin/gallery-v71/health'),d=await r.json();state.textContent=JSON.stringify(d,null,2)}catch(e){state.textContent=String(e)}};async function load(){try{var r=await fetch('/api/media'),d=await r.json();list.replaceChildren();for(var x of d.files){var li=document.createElement('li'),a=document.createElement('a');a.textContent=x.kind+' / '+x.file;a.href='/api/media/file?kind='+encodeURIComponent(x.kind)+'&file='+encodeURIComponent(x.file);a.target='_blank';li.appendChild(a);if(x.file.startsWith('v71-')){var b=document.createElement('button');b.textContent='Mettre à la corbeille';b.onclick=async function(k,f){if(!confirm('Mettre ce fichier à la corbeille pour 30 jours ?'))return;var res=await fetch('/api/admin/gallery-v71/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:k,file:f})});state.textContent=JSON.stringify(await res.json());load()}.bind(null,x.kind,x.file);li.appendChild(b)}list.appendChild(li)}}catch(e){state.textContent=String(e)}}document.getElementById('f').onsubmit=async function(e){e.preventDefault();state.textContent='Envoi en cours…';try{var r=await fetch('/api/admin/gallery-v71/upload',{method:'POST',body:new FormData(e.target)}),d=await r.json();state.textContent=JSON.stringify(d);if(d.ok){e.target.reset();load()}}catch(e){state.textContent=String(e)}};load();</script></html>",
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Content-Security-Policy":
                "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            },
          },
        );
      if (p === "/galerie-b2" && request.method === "GET")
        return new Response(
          "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Galerie B2 V7.1</title><style>body{font:16px system-ui;max-width:1000px;margin:auto;padding:22px;line-height:1.5}img{width:100%;height:180px;object-fit:cover;border-radius:8px}#photos{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:16px}figure{margin:0}video{max-width:100%;width:580px}a{overflow-wrap:anywhere}</style><h1>Galerie — Backblaze B2</h1><p>Photos, vidéos et documents de Balèti Sauvage.</p><p id=\"state\">Chargement…</p><h2>Photos</h2><div id=\"photos\"></div><h2>Vidéo</h2><div id=\"video\"></div><h2>PDF</h2><div id=\"pdf\"></div><script>(async function(){var state=document.getElementById('state');try{var r=await fetch('/api/media');var d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Erreur de chargement');var ps=document.getElementById('photos'),vs=document.getElementById('video'),pdf=document.getElementById('pdf');for(var x of d.files){var url='/api/media/file?kind='+encodeURIComponent(x.kind)+'&file='+encodeURIComponent(x.file);if(x.kind==='photos'){var f=document.createElement('figure'),a=document.createElement('a'),im=document.createElement('img');a.href=url;a.target='_blank';im.src=url;im.alt=x.file;im.loading='lazy';a.appendChild(im);f.appendChild(a);ps.appendChild(f)}else if(x.kind==='videos'){var v=document.createElement('video');v.controls=true;v.preload='metadata';v.src=url;vs.appendChild(v)}else{var a=document.createElement('a');a.href=url;a.target='_blank';a.textContent='Ouvrir le PDF : '+x.file;pdf.appendChild(a)}}state.textContent=d.files.length+' fichiers disponibles sur B2.'}catch(e){state.textContent='Erreur : '+e.message}})();</script></html>",
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy":
                "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            },
          },
        );
      if (p === "/api/media" && request.method === "GET") {
        const files = [];
        for (const [kind, path] of [
          ["photos", PHOTO_MANIFEST],
          ["videos", VIDEO_MANIFEST],
          ["papiers", PAPER_MANIFEST],
        ]) {
          const d = await arrayData(env, path);
          for (const item of d.items) {
            if (
              !item ||
              item.visible === false ||
              typeof item.fichier !== "string"
            )
              continue;
            const indexed = await env.DB.prepare(
              "SELECT b2_file_id FROM b2_file_index WHERE logical_key=?",
            )
              .bind("media:" + kind + ":" + item.fichier)
              .first();
            if (indexed) files.push({ kind, file: item.fichier });
          }
        }
        return json({ ok: true, files });
      }
      if (p === "/api/media/file" && request.method === "GET") {
        const q = new URL(request.url).searchParams;
        const kind = q.get("kind"),
          file = q.get("file");
        if (
          !["photos", "videos", "papiers"].includes(kind) ||
          !/^[a-zA-Z0-9_.-]{1,180}$/.test(file || "")
        )
          return apiError(json, "Fichier invalide", 400);
        const indexed = await env.DB.prepare(
          "SELECT b2_file_id,b2_file_name,mime_type FROM b2_file_index WHERE logical_key=?",
        )
          .bind("media:" + kind + ":" + file)
          .first();
        if (!indexed || indexed.b2_file_name !== "media/" + kind + "/" + file)
          return apiError(json, "Fichier absent de B2", 404);
        const manifestPath =
          kind === "photos"
            ? PHOTO_MANIFEST
            : kind === "videos"
              ? VIDEO_MANIFEST
              : PAPER_MANIFEST;
        const manifest = await arrayData(env, manifestPath);
        if (
          !manifest.items.some(
            (x) => x && x.fichier === file && x.visible !== false,
          )
        )
          return apiError(json, "Fichier non publié dans la galerie V7.1", 404);
        const auth = await v71B2Auth(env);
        const h = { Authorization: auth.token };
        const range = request.headers.get("Range");
        if (range && /^bytes=\d+-\d*$/.test(range)) h.Range = range;
        const upstream = await fetch(
          auth.api +
            "/b2api/v2/b2_download_file_by_id?fileId=" +
            encodeURIComponent(indexed.b2_file_id),
          { headers: h },
        );
        if (!upstream.ok)
          return json(
            { ok: false, error: "Lecture B2 HTTP " + upstream.status },
            502,
          );
        const headers = new Headers({
          "Access-Control-Allow-Origin": [
            "https://baletisauvage.github.io",
            "https://baleti-admin-secure.baletisauvage.workers.dev",
          ].includes(request.headers.get("Origin"))
            ? request.headers.get("Origin")
            : SITE,
          Vary: "Origin",
          "Content-Type": indexed.mime_type || "application/octet-stream",
          "Cache-Control": "private, max-age=60",
          "X-Content-Type-Options": "nosniff",
          "Accept-Ranges": "bytes",
          "Content-Disposition":
            (q.get("download") === "1" ||
            (kind === "papiers" && indexed.mime_type !== "application/pdf")
              ? "attachment"
              : "inline") +
            '; filename="' +
            file +
            '"',
        });
        for (const k of ["Content-Length", "Content-Range"]) {
          const v = upstream.headers.get(k);
          if (v) headers.set(k, v);
        }
        return new Response(upstream.body, {
          status: upstream.status === 206 ? 206 : 200,
          headers,
        });
      }
      if (p === "/galerie-b2-v71" && request.method === "GET")
        return new Response(
          "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Migration galerie V7.1</title><style>body{font:16px system-ui;max-width:650px;margin:5vh auto;padding:20px;line-height:1.5}button{padding:15px;font:inherit;cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eee;padding:12px}</style><h1>Galerie vers Backblaze B2</h1><p>Connecte-toi d'abord à <a href=\"/admin-v71\">l'administration V7.1</a>. Les originaux restent intacts.</p><button id=\"go\" type=\"button\">Copier et vérifier la galerie</button><p id=\"status\" aria-live=\"polite\">Page prête. Clique sur le bouton.</p><pre id=\"out\"></pre><script>var b=document.getElementById('go');b.addEventListener('click',async function(){var o=document.getElementById('out'),s=document.getElementById('status');b.disabled=true;var start=0,logs=[];s.textContent='Traitement en cours';try{for(var n=0;n<100;n++){var r=await fetch('/api/admin/migrate-gallery-v71',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({start:start}),credentials:'same-origin'});var d=await r.json();if(!r.ok||!Array.isArray(d.results)){s.textContent='Erreur : '+r.status;o.textContent=JSON.stringify(d,null,2);break}logs=logs.concat(d.results);o.textContent=JSON.stringify({total:d.total,traites:logs.length,results:logs},null,2);s.textContent=logs.length+' sur '+d.total+' traités';if(!d.ok){s.textContent='Un fichier a échoué. Tu peux relancer après correction.';break}if(d.done){s.textContent='Terminé : '+logs.length+' fichiers traités.';break}start=d.next}}catch(e){s.textContent='Erreur de connexion';o.textContent=String(e)}finally{b.disabled=false}});</script></html>",
          {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy":
                "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            },
          },
        );
      if (p === "/")
        return json({
          ok: true,
          site: "Bal\xE8ti Sauvage Montpellier",
          worker: "connect\xE9",
          database: true,
          adminConfigured: !!env.ADMIN_PASSWORD,
          githubConfigured: !!env.GITHUB_TOKEN,
        });

      await ensureInitialized(env.DB);

      if (p === "/api/express/identify" && request.method === "POST") {
        if (await publicRateLimited(request, env, "express-identify", 30))
          return apiError(json, "Trop de tentatives.", 429);
        const b = await request.json().catch(() => null);
        const found = await findActiveExpressContact(env.DB, b?.contact);
        if (!found)
          return apiError(json, "Contact actif introuvable.", 404);
        return json({ ok: true, prenom: found.prenom });
      }
      if (p === "/api/messages" && request.method === "POST") {
        if (await publicRateLimited(request, env, "messages", 100))
          return apiError(json, "Trop d’envois. Réessaie dans une heure.", 429);
        const ct = request.headers.get("Content-Type") || "";
        if (
          Number(request.headers.get("Content-Length") || 0) >
          51 * 1024 * 1024
        )
          return apiError(json, "Envoi trop volumineux", 413);
        // Parse multipart directly instead of buffering and copying the entire video twice.
        // Cloudflare's request size cap and the per-file check below remain in force.
        const b = ct.includes("multipart/form-data")
          ? await request.formData()
          : await request.json();
        const get = (k) => (b instanceof FormData ? b.get(k) : b[k]);
        let prenom = String(get("prenom") || "")
          .trim()
          .slice(0, 60);
        const contact = String(get("contact") || "").trim();
        const message = String(get("message") || "")
          .trim()
          .slice(0, 1200);
        if (String(get("website") || "").trim()) return json({ ok: true });
        const express = String(get("express") || "") === "1";
        function validMessageContact(value) {
          const s = String(value ?? "").trim();
          if (!s) return true;
          if (s.length > 254) return false;
          if (s.includes("@"))
            return (
              /^[^\s@]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,63}$/i.test(
                s,
              ) &&
              !s.split("@")[0].startsWith(".") &&
              !s.split("@")[0].endsWith(".") &&
              !s.split("@")[0].includes("..")
            );
          if (!/^[+\d\s().-]+$/.test(s)) return false;
          const p = s.replace(/[\s().-]/g, "").replace(/^00/, "+");
          return /^(?:0[1-9]\d{8}|\+33[1-9]\d{8}|\+(?!33)[1-9]\d{7,14})$/.test(
            p,
          );
        }
        if (!express && !validMessageContact(contact))
          return apiError(json, "Veuillez saisir une adresse e-mail ou un numéro de téléphone valide.", 400);
        if (express) {
          const found = await findActiveExpressContact(env.DB, get("contact"));
          if (!found)
            return apiError(json, "Contact non actif.", 403);
          prenom = String(found.prenom || "Contact").slice(0, 60);
          if (
            !get("attachment") ||
            typeof get("attachment") !== "object" ||
            !get("attachment").size
          )
            return apiError(json, "Ajoute un fichier.", 400);
        } else if (!prenom || !message)
          return apiError(json, "Prénom et message obligatoires.", 400);
        const file = get("attachment");
        let fileId = null,
          fileName = null,
          fileType = null,
          fileSize = null;
        if (file && typeof file === "object" && file.size > 0) {
          const isVideo = /\.(mp4|mov|webm)$/i.test(String(file.name || ""));
          if (
            file.size > (isVideo ? 50 : 8) * 1024 * 1024 ||
            !attachmentAllowed(file)
          )
            return json(
              {
                ok: false,
                error: isVideo
                  ? "Vidéo refusée : format non autorisé ou taille supérieure à 50 Mo."
                  : "Pièce jointe refusée : format non autorisé ou taille supérieure à 8 Mo.",
              },
              400,
            );
          if (!env.B2_KEY_ID || !env.B2_APPLICATION_KEY || !env.B2_BUCKET_ID)
            return apiError(json, "Stockage B2 non configuré.", 503);
          fileId = crypto.randomUUID();
          fileName = String(file.name || "fichier")
            .replace(/[\/\\\x00-\x1f]/g, "_")
            .slice(0, 180);
          fileType = file.type || "application/octet-stream";
          fileSize = file.size;
          const fileBytes = await file.arrayBuffer();
          if (!validFileSignature(file, fileBytes))
            return apiError(json, "Le contenu du fichier ne correspond pas à son format.", 400);
          await attachmentPut(env, fileId, fileBytes);
        }
        try {
          await env.DB.prepare(
            "INSERT INTO messages(prenom,contact,message,lu,date_creation,attachment_file_id,attachment_name,attachment_type,attachment_size) VALUES(?,?,?,0,CURRENT_TIMESTAMP,?,?,?,?)",
          )
            .bind(
              prenom,
              contact,
              message,
              fileId,
              fileName,
              fileType,
              fileSize,
            )
            .run();
        } catch (e) {
          if (fileId) {
            try {
              await attachmentDelete(env, fileId);
            } catch (cleanupError) {
              console.error("B2 cleanup after D1 failure failed", cleanupError);
            }
          }
          throw e;
        }
        return json({ ok: true });
      }
      // Explicit direct-consent mode; email confirmation remains the default.
      if (p === "/api/contacts" && request.method === "POST") {
        if (await publicRateLimited(request, env, "contacts"))
          return apiError(json, "Trop de demandes. Réessaie dans une heure.", 429);
        const b = await request.json(),
          c = contactPayload(b);
        if (!c || b.consent !== true)
          return apiError(json, "Prénom et au moins un e-mail ou téléphone valide obligatoires.", 400);
        const match = matchCoordinates("email","telephone"), args=coordinateArgs(c.email,c.telephone);
        const exists = await env.DB.prepare(
          "SELECT id,approval_status FROM contacts WHERE "+match+" ORDER BY id DESC LIMIT 1",
        ).bind(...args).first();
        if (!exists)
          await env.DB.prepare(
            "INSERT INTO contacts(prenom,email,telephone,consent,active,approval_status) SELECT ?,?,?,1,0,'pending' WHERE NOT EXISTS(SELECT 1 FROM contacts WHERE "+match+")",
          ).bind(c.prenom,c.email,c.telephone,...args).run();
        else
          // An inactive address-book entry may ask to subscribe explicitly.
          // Never reactivate, override a refusal, or transfer consent to
          // another coordinate: require the exact matching pair and review.
          await env.DB.prepare("UPDATE contacts SET consent=1,approval_status='pending',updated_at=CURRENT_TIMESTAMP WHERE id=? AND trashed_at IS NULL AND active=0 AND consent=0 AND approval_status='approved' AND lower(trim(email))=? AND telephone=?")
            .bind(exists.id,c.email,c.telephone).run();
        return json({
          ok: true,
          message:
            "Demande enregistrée. Elle sera examinée par l’administration.",
        });
      }
      if (
        p === "/api/contacts/confirm" &&
        (request.method === "GET" || request.method === "POST")
      ) {
        const secureHeaders = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, max-age=0",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        };
        const page = (title, body, status = 200) =>
          new Response(
            `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Balèti Sauvage</title><style>body{font-family:Arial,sans-serif;background:#f4f0e7;color:#17130d;margin:0}main{max-width:560px;margin:12vh auto;padding:24px;border-top:1px solid #17130d}h1{font-family:Georgia,serif;font-weight:500}button{padding:12px 18px;background:#17130d;color:#f4f0e7;border:0;cursor:pointer}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
            { status, headers: secureHeaders },
          );
        let token = "";
        if (request.method === "GET")
          token = new URL(request.url).searchParams.get("token") || "";
        else {
          if (
            !(request.headers.get("content-type") || "")
              .toLowerCase()
              .startsWith("application/x-www-form-urlencoded")
          )
            return page("Requête refusée", "<p>Formulaire invalide.</p>", 415);
          const raw = await request.text();
          if (raw.length > 512)
            return page("Requête refusée", "<p>Formulaire invalide.</p>", 400);
          token = new URLSearchParams(raw).get("token") || "";
        }
        if (!/^[a-f0-9]{64}$/.test(token))
          return page("Lien invalide", "<p>Ce lien est invalide.</p>", 400);
        const tokenHash = await hash(token),
          now = Math.floor(Date.now() / 1000);
        const row = await env.DB.prepare(
          "SELECT t.email,t.prenom,t.telephone,t.expires_at FROM contact_optin_tokens t WHERE t.token_hash=? AND NOT EXISTS(SELECT 1 FROM contacts c WHERE c.trashed_at IS NOT NULL AND lower(trim(c.email))=lower(trim(t.email)))",
        )
          .bind(tokenHash)
          .first();
        if (!row || Number(row.expires_at) <= now)
          return page(
            "Lien expiré",
            "<p>Ce lien a expiré ou a déjà été utilisé.</p>",
            410,
          );
        if (request.method === "GET")
          return page(
            "Confirmer l'inscription",
            `<p>Souhaites-tu recevoir les informations de Balèti Sauvage ?</p><form method="post" action="/api/contacts/confirm"><input type="hidden" name="token" value="${token}"><button type="submit">Confirmer mon inscription</button></form>`,
          );
        // D1 batch is transactional. Do not overwrite existing subscriber data on a public request.
        const result = await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO contacts(prenom,email,telephone,active) SELECT prenom,email,telephone,1 FROM contact_optin_tokens WHERE token_hash=? AND expires_at>? AND NOT EXISTS(SELECT 1 FROM contacts WHERE email=(SELECT email FROM contact_optin_tokens WHERE token_hash=?))",
          ).bind(tokenHash, now, tokenHash),
          env.DB.prepare(
            "UPDATE contacts SET active=1,updated_at=CURRENT_TIMESTAMP WHERE email=(SELECT email FROM contact_optin_tokens WHERE token_hash=? AND expires_at>?) AND active=0 AND trashed_at IS NULL",
          ).bind(tokenHash, now),
          // A confirmed subscription supersedes any earlier unsubscribe request.
          env.DB.prepare(
            "DELETE FROM unsubscribe_tokens WHERE email=(SELECT email FROM contact_optin_tokens WHERE token_hash=? AND expires_at>?)",
          ).bind(tokenHash, now),
          env.DB.prepare(
            "DELETE FROM contact_optin_tokens WHERE email=(SELECT email FROM contact_optin_tokens WHERE token_hash=? AND expires_at>?)",
          ).bind(tokenHash, now),
        ]);
        if (Number(result[3]?.meta?.changes || 0) < 1)
          return page(
            "Lien expiré",
            "<p>Ce lien a expiré ou a déjà été utilisé.</p>",
            410,
          );
        return page(
          "Inscription confirmée",
          "<p>Ton adresse est maintenant inscrite.</p>",
        );
      }
      // Phase 8: email-confirmed unsubscribe. Never deactivate by a bare email/phone.
      if (p === "/api/contacts/unsubscribe" && request.method === "POST") {
        if (await publicRateLimited(request, env, "unsubscribe"))
          return apiError(json, "Trop de demandes. Réessaie plus tard.", 429);
        const b = await request.json();
        const email = String(b.email || "")
          .trim()
          .toLowerCase();
        if (!validEmail(email))
          return apiError(json, "Adresse email invalide", 400);
        if (
          env.CONTACT_OPTIN_MODE === "direct" &&
          (!env.RESEND_API_KEY || !env.UNSUBSCRIBE_FROM_EMAIL)
        ) {
          // Queue a private request for the administrator; never deactivate via a bare address.
          await env.DB.prepare(
            "INSERT INTO messages(prenom,contact,message,lu,date_creation) VALUES(?,?,?,0,CURRENT_TIMESTAMP)",
          )
            .bind(
              "Désinscription",
              email,
              "Demande de désinscription reçue depuis le formulaire public. Vérifier la demande avant de désactiver le contact.",
            )
            .run();
          return json({
            ok: true,
            message:
              "Demande de désinscription transmise à l’équipe. Elle doit encore être traitée.",
          });
        }
        // A mail provider is required; never promise an email that cannot be delivered.
        if (!env.RESEND_API_KEY || !env.UNSUBSCRIBE_FROM_EMAIL)
          return apiError(json, "Confirmation par email indisponible pour le moment.", 503);
        const existing = await env.DB.prepare(
          "SELECT id FROM contacts WHERE email=? AND active=1 AND trashed_at IS NULL LIMIT 1",
        )
          .bind(email)
          .first();
        // Identical public response for unknown and known email addresses.
        if (existing) {
          const token = [...crypto.getRandomValues(new Uint8Array(32))]
            .map((x) => x.toString(16).padStart(2, "0"))
            .join("");
          const now = Math.floor(Date.now() / 1000);
          const tokenHash = await hash(token);
          await env.DB.prepare(
            "INSERT INTO unsubscribe_tokens(token_hash,email,expires_at,created_at) VALUES(?,?,?,?)",
          )
            .bind(tokenHash, email, now + 1800, now)
            .run();
          const endpoint =
            new URL(request.url).origin +
            "/api/contacts/unsubscribe/confirm?token=" +
            encodeURIComponent(token);
          let mail;
          try {
            mail = await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: {
                Authorization: "Bearer " + env.RESEND_API_KEY,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                from: env.UNSUBSCRIBE_FROM_EMAIL,
                to: [email],
                subject: "Confirmer votre désinscription — Balèti Sauvage",
                text:
                  "Pour confirmer votre désinscription, ouvrez ce lien dans les 30 minutes :\n" +
                  endpoint +
                  "\n\nSi vous n'avez rien demandé, ignorez cet email.",
              }),
            });
          } catch (e) {
            await env.DB.prepare(
              "DELETE FROM unsubscribe_tokens WHERE token_hash=?",
            )
              .bind(tokenHash)
              .run();
            return apiError(json, "Impossible d’envoyer la confirmation actuellement.", 503);
          }
          if (!mail.ok) {
            await env.DB.prepare(
              "DELETE FROM unsubscribe_tokens WHERE token_hash=?",
            )
              .bind(tokenHash)
              .run();
            return apiError(json, "Impossible d'envoyer la confirmation actuellement.", 503);
          }
          try {
            await env.DB.prepare(
              "DELETE FROM unsubscribe_tokens WHERE expires_at<?",
            )
              .bind(now)
              .run();
          } catch (e) {
            console.error("Unsubscribe token cleanup failed", e);
          }
        }
        return json({
          ok: true,
          message:
            "Si cette adresse est inscrite, un email de confirmation sera envoyé.",
        });
      }
      // Phase 9: opening an email link never changes contact status.
      if (
        p === "/api/contacts/unsubscribe/confirm" &&
        (request.method === "GET" || request.method === "POST")
      ) {
        const secureHeaders = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, max-age=0",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        };
        const page = (title, body, status = 200) =>
          new Response(
            `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Balèti Sauvage</title><style>body{font-family:Arial,sans-serif;background:#f4f0e7;color:#17130d;margin:0}main{max-width:560px;margin:12vh auto;padding:24px;border-top:1px solid #17130d}h1{font-family:Georgia,serif;font-weight:500}button{padding:12px 18px;background:#17130d;color:#f4f0e7;border:0;cursor:pointer}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
            { status, headers: secureHeaders },
          );
        let token = "";
        if (request.method === "GET")
          token = new URL(request.url).searchParams.get("token") || "";
        else {
          const ct = request.headers.get("content-type") || "";
          if (!ct.toLowerCase().startsWith("application/x-www-form-urlencoded"))
            return page("Requête refusée", "<p>Formulaire invalide.</p>", 415);
          const raw = await request.text();
          if (raw.length > 512)
            return page("Requête refusée", "<p>Formulaire invalide.</p>", 400);
          token = new URLSearchParams(raw).get("token") || "";
        }
        if (!/^[a-f0-9]{64}$/.test(token))
          return page(
            "Lien invalide",
            "<p>Ce lien de désinscription est invalide.</p>",
            400,
          );
        const tokenHash = await hash(token),
          now = Math.floor(Date.now() / 1000);
        const row = await env.DB.prepare(
          "SELECT email,expires_at FROM unsubscribe_tokens WHERE token_hash=?",
        )
          .bind(tokenHash)
          .first();
        if (!row || Number(row.expires_at) <= now)
          return page(
            "Lien expiré",
            "<p>Ce lien a expiré ou a déjà été utilisé.</p>",
            410,
          );
        if (request.method === "GET")
          return page(
            "Confirmer la désinscription",
            `<p>Souhaites-tu ne plus recevoir les informations de Balèti Sauvage ?</p><form method="post" action="/api/contacts/unsubscribe/confirm"><input type="hidden" name="token" value="${token}"><button type="submit">Confirmer ma désinscription</button></form>`,
          );
        // Phase 10: D1 batch executes the contact update and token consumption
        // in one transaction. The UPDATE checks that the token still exists and
        // has not expired at execution time, not merely at the earlier SELECT.
        const result = await env.DB.batch([
          env.DB.prepare(
            "UPDATE contacts SET active=0,consent=CASE WHEN trashed_at IS NOT NULL THEN 0 ELSE consent END,approval_status=CASE WHEN trashed_at IS NOT NULL AND approval_status='pending' THEN 'approved' ELSE approval_status END,updated_at=CURRENT_TIMESTAMP WHERE email=(SELECT email FROM unsubscribe_tokens WHERE token_hash=? AND expires_at>?) AND (active=1 OR trashed_at IS NOT NULL)",
          ).bind(tokenHash, now),
          // A confirmed unsubscribe also cancels outstanding opt-in requests.
          env.DB.prepare(
            "DELETE FROM contact_optin_tokens WHERE email=(SELECT email FROM unsubscribe_tokens WHERE token_hash=? AND expires_at>?)",
          ).bind(tokenHash, now),
          env.DB.prepare(
            "DELETE FROM unsubscribe_tokens WHERE email=(SELECT email FROM unsubscribe_tokens WHERE token_hash=? AND expires_at>?)",
          ).bind(tokenHash, now),
        ]);
        if (Number(result[2]?.meta?.changes || 0) < 1)
          return page(
            "Lien expiré",
            "<p>Ce lien a expiré ou a déjà été utilisé.</p>",
            410,
          );
        return page(
          "Désinscription confirmée",
          "<p>Ton adresse a été désinscrite.</p>",
        );
      }
      if (p === "/api/public" && request.method === "GET") {
        // Phase 24: do not silently turn an upstream GitHub failure into empty galleries.
        // An explicit 503 allows the public site to distinguish outage from no content.
        let s,
          o,
          ph,
          vi,
          pa,
          published = [];
        const publicTiming = { totalStart: performance.now() };
        try {
          // Mesure du bloc de lectures indépendantes pour isoler la latence de /api/public.
          const readStart = performance.now();
          const reads = await Promise.all([
            settings(env.DB),
            overrides(env.DB),
            ...(env.GITHUB_TOKEN
              ? [photoData(env), videoData(env), paperData(env)]
              : [
                  Promise.resolve({ photos: [] }),
                  Promise.resolve({ videos: [] }),
                  Promise.resolve({ papers: [] }),
                ]),
            env.DB.prepare(
              "SELECT id,original_name,kind,title,date_media,credit,visible,principale,published_at FROM published_attachments WHERE visible=1 ORDER BY published_at DESC",
            )
              .all()
              .then((r) => r.results || []),
          ]);
          [s, o, ph, vi, pa, published] = reads;
          publicTiming.parallelReadsMs = Math.round(
            performance.now() - readStart,
          );
        } catch (error) {
          console.error("Public data unavailable", error);
          return json(
            {
              ok: false,
              error:
                "Les données publiques sont temporairement indisponibles. Réessaie plus tard.",
            },
            503,
            { "Cache-Control": "no-store" },
          );
        }
        const photos = ph.photos.filter((x) => x.visible).map(photoPublic);
        const videos = vi.videos.filter((x) => x.visible);
        const papers = pa.papers.filter((x) => x.visible).map(paperPublic);
        // Utiliser l’index B2 pour les fichiers existants, sans modifier les manifestes GitHub.
        const mediaUrl = (kind, file) =>
          API_ORIGIN +
          "/api/media/file?kind=" +
          encodeURIComponent(kind) +
          "&file=" +
          encodeURIComponent(file);
        // Mesure des recherches D1 d'index média, lancées en parallèle.
        const indexStart = performance.now();
        const mediaIndexItems = [
          ["photos", photos],
          ["videos", videos],
          ["papiers", papers],
        ].flatMap(([kind, items]) =>
          items
            .filter((item) => item.fichier)
            .map(async (item) => {
              const idx = await env.DB.prepare(
                "SELECT b2_file_id FROM b2_file_index WHERE logical_key=?",
              )
                .bind("media:" + kind + ":" + item.fichier)
                .first();
              if (idx) item.url = mediaUrl(kind, item.fichier);
            }),
        );
        publicTiming.mediaIndexLookups = mediaIndexItems.length;
        await Promise.all(mediaIndexItems);
        publicTiming.mediaIndexMs = Math.round(performance.now() - indexStart);
        for (const item of published) {
          if (!item?.id) continue;
          const url = `${API_ORIGIN}/api/published/file?id=${encodeURIComponent(item.id)}`;
          const titre = String(
            item.title || item.original_name || "Sans titre",
          );
          if (item.kind === "photo")
            photos.push({
              url,
              titre,
              credit: item.credit || "",
              datePhoto: item.date_media || "",
              published_at: item.published_at || "",
              principale: Number(item.principale) === 1,
            });
          else if (item.kind === "video")
            videos.push({
              url,
              titre,
              fichier: `publication-${item.id}`,
              dateVideo: item.date_media || "",
              published_at: item.published_at || "",
              principale: Number(item.principale) === 1,
            });
          else if (item.kind === "document")
            papers.push({
              url,
              titre,
              nomOriginal: String(item.original_name || "document"),
              datePapier: item.date_media || "",
              published_at: item.published_at || "",
              credit: item.credit || "",
            });
        }
        publicTiming.totalMs = Math.round(
          performance.now() - publicTiming.totalStart,
        );
        console.log(
          "api_public_timing",
          JSON.stringify({
            ...publicTiming,
            photos: photos.length,
            videos: videos.length,
            papers: papers.length,
            published: published.length,
          }),
        );
        return json(
          {
            ok: true,
            settings: s,
            overrides: o,
            photos: chronologicalMedia(photos, "datePhoto"),
            videos: chronologicalMedia(videos, "dateVideo"),
            papers: chronologicalMedia(papers, "datePapier"),
          },
          200,
          publishedHeaders(request),
        );
      }

      // Les médias publiés proviennent d’une copie B2 indépendante sous published/.
      if (p === "/api/published" && request.method === "GET") {
        const rows =
          (
            await env.DB.prepare(
              "SELECT id,original_name,media_type,title,kind,published_at FROM published_attachments WHERE visible=1 ORDER BY published_at DESC",
            ).all()
          ).results || [];
        return json({
          ok: true,
          items: rows.map((x) => ({
            ...x,
            url: `${API_ORIGIN}/api/published/file?id=${encodeURIComponent(x.id)}`,
          })),
        }, 200, publishedHeaders(request));
      }
      if (
        (p === "/api/published/file" || p === "/api/published/admin/file") &&
        request.method === "GET"
      ) {
        const adminFile = p === "/api/published/admin/file";
        const privacyHeaders = publishedHeaders(request, adminFile);
        const respondError = (error, status) =>
          json({ ok: false, error }, status, privacyHeaders);
        // Aucun fichier (même visible) sur cette route privée sans session valide.
        if (adminFile && !(await auth(request, env)))
          return respondError("Non autorisé", 401);
        const id = url.searchParams.get("id") || "";
        if (!/^[a-f0-9-]{36}$/.test(id))
          return respondError("Fichier invalide", 400);
        const m = await env.DB.prepare(
          adminFile
            ? "SELECT id,media_type,original_name FROM published_attachments WHERE id=?"
            : "SELECT id,media_type,original_name FROM published_attachments WHERE id=? AND visible=1",
        )
          .bind(id)
          .first();
        // Même réponse pour un média masqué et un identifiant inexistant.
        // Ne pas contacter B2 avant d'avoir vérifié la visibilité ou la session.
        if (!m) return respondError("Fichier introuvable", 404);
        const bytes = await attachmentGet(env, "published/" + id);
        if (!bytes) return respondError("Fichier introuvable", 404);
        const safeType =
          /^(image\/(jpeg|png|webp)|video\/(mp4|webm|quicktime)|application\/pdf|text\/plain)$/.test(
            m.media_type,
          )
            ? m.media_type
            : "application/octet-stream";
        const name = String(m.original_name).replace(/[^a-zA-Z0-9._-]/g, "_");
        return new Response(bytes, {
          headers: headers({
            ...privacyHeaders,
            "Content-Type": safeType,
            "Content-Disposition": `inline; filename="${name}"`,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
          }),
        });
      }
      if (p === "/api/login" && request.method === "POST") {
        const k = await rateKey(request, env);
        const rawLogin = await request.text();
        if (rawLogin.length > 1024)
          return apiError(json, "Requête trop longue", 413);
        let b;
        try {
          b = JSON.parse(rawLogin);
        } catch {
          return apiError(json, "Requête invalide", 400);
        }
        if (
          !b ||
          typeof b !== "object" ||
          Array.isArray(b) ||
          typeof b.password !== "string" ||
          b.password.length > 256
        )
          return apiError(json, "Requête invalide", 400);

        if (!(await reserveLoginAttempt(env, k)))
          return apiError(json, "Trop de tentatives. R\xE9essaie dans quelques minutes.", 429);

        if (!env.ADMIN_PASSWORD || !safe(b.password, env.ADMIN_PASSWORD)) {
          return apiError(json, "Mot de passe incorrect", 401);
        }

        await env.DB.prepare("DELETE FROM admin_login_rate WHERE key=?")
          .bind(k)
          .run();

        const token = [...crypto.getRandomValues(new Uint8Array(32))]
          .map((x) => x.toString(16).padStart(2, "0"))
          .join("");
        const now = Math.floor(Date.now() / 1000);
        await env.DB.prepare(
          "INSERT INTO admin_sessions(token_hash,expires_at,created_at) VALUES(?,?,?)",
        )
          .bind(await hash(token), now + SESSION, now)
          .run();
        return json({ ok: true }, 200, {
          "Set-Cookie": `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${SESSION}`,
        });
      }

      if (p === "/api/visits" && request.method === "POST") {
        const month = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Europe/Paris",
          year: "numeric",
          month: "2-digit",
        })
          .format(new Date())
          .slice(0, 7);
        const origin = request.headers.get("Origin");
        if (origin !== SITE)
          return apiError(json, "Origine refusée", 403);
        const body = await request.json().catch(() => null);
        const visitorId = body && body.visitorId;
        if (typeof visitorId !== "string" || !/^[a-f0-9]{32}$/.test(visitorId))
          return apiError(json, "Identifiant invalide", 400);
        // Empreinte mensuelle : aucun identifiant brut ni adresse IP en base.
        const visitorHash = await hash(
          month + ":" + visitorId + ":" + env.ADMIN_PASSWORD,
        );
        const inserted = await env.DB.prepare(
          "INSERT OR IGNORE INTO site_monthly_unique(month,visitor_hash) VALUES(?,?)",
        )
          .bind(month, visitorHash)
          .run();
        if (inserted.meta?.changes === 1) {
          await env.DB.prepare(
            "INSERT INTO site_monthly_visits(month,visits) VALUES(?,1) ON CONFLICT(month) DO UPDATE SET visits=visits+1",
          )
            .bind(month)
            .run();
        }
        await env.DB.prepare("DELETE FROM site_monthly_unique WHERE month < ?")
          .bind(month)
          .run();
        return json({ ok: true });
      }
      if (p === "/api/visits/admin" && request.method === "GET") {
        if (!(await auth(request, env)))
          return apiError(json, "Non autorisé", 401);
        const rows = await env.DB.prepare(
          "SELECT month,visits FROM site_monthly_visits ORDER BY month ASC",
        ).all();
        return json({ ok: true, months: rows.results || [] });
      }
      if (p === "/api/session" && request.method === "GET")
        return json({ ok: true, authenticated: await auth(request, env) });

      if (p === "/api/logout" && request.method === "POST") {
        const m = (request.headers.get("Cookie") || "").match(
          /(?:^|;\s*)baleti_admin=([^;]+)/,
        );
        if (m && /^[a-f0-9]{64}$/.test(m[1]))
          await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?")
            .bind(await hash(m[1]))
            .run();
        return json({ ok: true }, 200, {
          "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0`,
        });
      }

      if (!(await auth(request, env)))
        return apiError(json, "Non autoris\xE9", 401);
      if (p === "/api/admin/gmail/history" && request.method === "GET")
        return gmailHistory(request, env);
      if (p === "/api/admin/gmail/contact" && request.method === "POST") {
        const b=await request.json().catch(()=>({})), email=typeof b.email==="string"?b.email.trim().toLowerCase():"";
        if(!validRecipient(email))return json({ok:false,error:"Adresse invalide."},400);
        const prenom=String(b.prenom||"").trim().slice(0,60);
        // Explicit address-book addition does not subscribe or reactivate anyone.
        const added=await env.DB.prepare("INSERT INTO contacts(prenom,email,telephone,consent,active,approval_status) SELECT ?,?,'',0,0,'approved' WHERE NOT EXISTS(SELECT 1 FROM contacts WHERE lower(trim(email))=?)").bind(prenom,email,email).run();
        if(!added.meta.changes && !await env.DB.prepare("SELECT id FROM contacts WHERE lower(trim(email))=? AND trashed_at IS NULL LIMIT 1").bind(email).first())
          return apiError(json,"Cette fiche est dans la corbeille. Restaure-la depuis CONTACTS.",409);
        return json({ok:true});
      }
      if (p === "/api/admin/gmail/theme" && ["GET", "POST"].includes(request.method))
        return gmailTheme(request, env);
      if (p === "/api/admin/gmail/status" && request.method === "GET")
        return gmailStatus(env);
      if (p === "/api/admin/gmail/send" && request.method === "POST")
        return gmailSend(request, env);
      if (p === "/api/admin/gmail/prepare" && request.method === "POST")
        return gmailPrepare(request, env);
      if (p === "/api/admin/gmail/upload" && request.method === "POST") {
        try { return json(await uploadLinkedFile(request, env)); }
        catch (error) { return fileError(error); }
      }

      if (p === "/api/admin/storage" && request.method === "GET")
        return json(await storageReport(env, false));
      if (p === "/api/admin/storage/refresh" && request.method === "POST")
        return json(await storageReport(env, true));

      if (p === "/api/admin/migrate-gallery-v71" && request.method === "POST") {
        const q = await request.json().catch(() => ({}));
        const start = Number(q.start || 0);
        if (!Number.isInteger(start) || start < 0 || start > 10000)
          return apiError(json, "Index invalide", 400);
        const manifests = [
          ["photos", PHOTO_MANIFEST],
          ["videos", VIDEO_MANIFEST],
          ["papiers", PAPER_MANIFEST],
        ];
        const all = [];
        for (const [kind, path] of manifests) {
          const d = await arrayData(env, path);
          for (const item of d.items) {
            if (item && typeof item.fichier === "string" && item.fichier)
              all.push({ kind, file: item.fichier });
          }
        }
        const slice = all.slice(start, start + 2);
        const results = [];
        for (const item of slice) {
          try {
            results.push({
              ...item,
              ...(await v71MediaCopy(env, item.kind, item.file)),
            });
          } catch (e) {
            results.push({
              ...item,
              status: "échec",
              error: String(e.message || e).slice(0, 160),
            });
          }
        }
        return json({
          ok: results.every((x) => x.status !== "échec"),
          total: all.length,
          next: start + slice.length,
          done: start + slice.length >= all.length,
          results,
          originalsPreserved: true,
        });
      }
      if (p === "/api/admin/b2-check" && request.method === "GET") {
        try {
          if (!env.B2_KEY_ID || !env.B2_APPLICATION_KEY || !env.B2_BUCKET_ID)
            throw Error("Missing B2 binding");
          const a = await fetch(
            "https://api.backblazeb2.com/b2api/v3/b2_authorize_account",
            {
              headers: {
                Authorization:
                  "Basic " + btoa(env.B2_KEY_ID + ":" + env.B2_APPLICATION_KEY),
              },
            },
          );
          if (!a.ok) throw Error("Authorization refused");
          const d = await a.json();
          const st = d.apiInfo?.storageApi;
          const api = st?.apiUrl || d.apiUrl;
          const allowed = st?.allowed?.bucketId || d.allowed?.bucketId;
          if (
            !api ||
            !d.authorizationToken ||
            (allowed && allowed !== env.B2_BUCKET_ID)
          )
            throw Error("Bucket mismatch");
          const u = await fetch(api + "/b2api/v3/b2_get_upload_url", {
            method: "POST",
            headers: {
              Authorization: d.authorizationToken,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ bucketId: env.B2_BUCKET_ID }),
          });
          if (!u.ok) throw Error("Bucket authorization refused");
          const v = await u.json();
          if (!v.uploadUrl || !v.authorizationToken)
            throw Error("Invalid upload authorization");
          return json({
            ok: true,
            b2Authorized: true,
            bucketWriteAuthorized: true,
            uploaded: false,
            deleted: false,
          });
        } catch (_) {
          return json(
            {
              ok: false,
              error: "Connexion B2 ou accès au bucket refusé",
              uploaded: false,
              deleted: false,
            },
            502,
          );
        }
      }

      if (p === "/api/admin/github-cleanup" && request.method === "GET") {
        const rows =
          (
            await env.DB.prepare(
              "SELECT path,kind,attempts,last_error,created_at FROM github_cleanup_queue ORDER BY created_at LIMIT 100",
            ).all()
          ).results || [];
        return json({ ok: true, pending: rows });
      }
      if (
        p === "/api/admin/github-cleanup/retry" &&
        request.method === "POST"
      ) {
        return json({ ok: true, results: await cleanupGithubQueue(env, 20) });
      }

      // Paginated private messages: independent of public GitHub media availability.
      if (p === "/api/admin/messages" && request.method === "GET") {
        const raw = new URL(request.url).searchParams.get("page") || "1";
        if (!/^[1-9]\d{0,5}$/.test(raw))
          return apiError(json, "Page invalide", 400);
        const page = Number(raw),
          limit = 50,
          offset = (page - 1) * limit;
        const [rows, count] = await Promise.all([
          env.DB.prepare(
            "SELECT m.id,m.prenom,m.contact,m.message,m.date_creation,m.lu,m.attachment_file_id,m.attachment_name,m.attachment_type,m.attachment_size,"+CONTACT_TRASH_FLAG+",(SELECT COUNT(*) FROM published_attachments p WHERE p.source_message_id=m.id) AS published_count,(SELECT COUNT(*) FROM photo_trash t WHERE t.source='published' AND t.source_message_id=m.id) AS published_photo_trash_count,(SELECT COUNT(*) FROM media_trash t WHERE t.source='published' AND t.source_message_id=m.id) AS published_media_trash_count FROM messages m WHERE m.trashed_at IS NULL ORDER BY m.id DESC LIMIT ? OFFSET ?",
          )
            .bind(limit, offset)
            .all(),
          env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE trashed_at IS NULL").first(),
        ]);
        return json({
          ok: true,
          messages: rows.results || [],
          page,
          limit,
          total: Number(count?.total || 0),
        });
      }

      if (p === "/api/admin" && request.method === "GET") {
        const fields = new URL(request.url).searchParams.get("fields");
        if (fields !== null) {
          const readers = {
            settings: () => settings(env.DB),
            overrides: () => overrides(env.DB),
            locations: () => locations(env.DB),
            photos: async () =>
              chronologicalMedia(
                (env.GITHUB_TOKEN
                  ? await photoData(env)
                  : { photos: [] }
                ).photos.map(photoPublic),
                "datePhoto",
              ),
            videos: async () =>
              chronologicalMedia(
                (env.GITHUB_TOKEN ? await videoData(env) : { videos: [] })
                  .videos,
                "dateVideo",
              ),
            messages: () => messages(env.DB),
            contacts: () => contacts(env.DB),
            papers: async () =>
              chronologicalMedia(
                (env.GITHUB_TOKEN
                  ? await paperData(env)
                  : { papers: [] }
                ).papers.map(paperPublic),
                "datePapier",
              ),
          };
          const keys = [...new Set(fields.split(","))];
          if (
            !keys.every((k) => Object.prototype.hasOwnProperty.call(readers, k))
          )
            return apiError(json, "Champs invalides", 400);
          const entries = await Promise.all(
            keys.map(async (k) => [k, await readers[k]()]),
          );
          return json({ ok: true, ...Object.fromEntries(entries) });
        }

        // Sans GITHUB_TOKEN : consultation D1 possible, galeries non chargées.
        // Les appels GitHub de gh() restent bloqués sans secret.
        const [s, o, l, ph, vi, ms, pa] = await Promise.all([
          settings(env.DB),
          overrides(env.DB),
          locations(env.DB),
          env.GITHUB_TOKEN ? photoData(env) : Promise.resolve({ photos: [] }),
          env.GITHUB_TOKEN ? videoData(env) : Promise.resolve({ videos: [] }),
          messages(env.DB),
          env.GITHUB_TOKEN ? paperData(env) : Promise.resolve({ papers: [] }),
        ]);

        return json({
          ok: true,
          settings: s,
          overrides: o,
          locations: l,
          photos: chronologicalMedia(ph.photos.map(photoPublic), "datePhoto"),
          videos: chronologicalMedia(vi.videos, "dateVideo"),
          messages: ms,
          contacts: await contacts(env.DB),
          papers: chronologicalMedia(pa.papers.map(paperPublic), "datePapier"),
        });
      }

      if (p === "/api/messages/activate-contact" && request.method === "POST") {
        const b = await request.json(),
          id = Number(b.id);
        if (!Number.isSafeInteger(id) || id < 1)
          return apiError(json, "Identifiant invalide", 400);
        const m = await env.DB.prepare(
          "SELECT m.prenom,m.contact,"+CONTACT_TRASH_FLAG+" FROM messages m WHERE m.id=? AND m.trashed_at IS NULL",
        ).bind(id).first();
        if (!m) return apiError(json, "Message introuvable", 404);
        if(Number(m.contact_trashed))return apiError(json,"Fiche dans la corbeille : restaure-la depuis CONTACTS.",409);
        const raw = String(m.contact || "").trim(),
          email = validEmail(raw) ? raw.toLowerCase() : "",
          phone = normalizePhone(raw.replace(/^0033/, "+33"));
        if (!email && !phone)
          return apiError(json, "Coordonnée non compatible avec les contacts", 400);
        const match = matchCoordinates("email","telephone"),
          args = coordinateArgs(email,phone);
        await env.DB.prepare(
          "INSERT INTO contacts(prenom,email,telephone,consent,active,approval_status) SELECT ?,?,?,0,1,'approved' WHERE NOT EXISTS(SELECT 1 FROM contacts WHERE " +
            match +
            ")",
        )
          .bind(
            String(m.prenom || "")
              .trim()
              .slice(0, 60) || "Contact",
            email,
            phone,
            ...args,
          )
          .run();
        const existing = await env.DB.prepare(
          "SELECT active FROM contacts WHERE " +
            match +
            " AND trashed_at IS NULL ORDER BY active DESC LIMIT 1",
        )
          .bind(...args)
          .first();
        if (!existing?.active)
          return apiError(json, "Contact existant inactif : gérer sa fiche dans CONTACTS.", 409);
        return json({ ok: true, contacts: await contacts(env.DB) });
      }
      if (p === "/api/messages/treated" && request.method === "POST") {
        const b = await request.json(),
          id = Number(b.id);
        if (
          !Number.isSafeInteger(id) ||
          id < 1 ||
          typeof b.treated !== "boolean"
        )
          return apiError(json, "Requête invalide", 400);
        await env.DB.prepare("UPDATE messages SET treated=? WHERE id=? AND trashed_at IS NULL")
          .bind(b.treated ? 1 : 0, id)
          .run();
        return json({ ok: true, messages: await messages(env.DB) });
      }
      if (p === "/api/admin/contacts/save" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const result=await saveAdminContact(env.DB,b,validRecipient);
        if(result.error)return apiError(json,result.error,result.status);
        return json({ok:true,coordinatesChanged:!!result.coordinatesChanged,contacts:await contacts(env.DB),messages:await messages(env.DB)});
      }
      if (p === "/api/contacts/approve" && request.method === "POST") {
        const b = await request.json(),
          id = Number(b.id);
        if (!Number.isSafeInteger(id) || id < 1)
          return apiError(json, "Identifiant invalide", 400);
        const updated=await env.DB.prepare(
          "UPDATE contacts SET active=1,approval_status='approved',updated_at=CURRENT_TIMESTAMP WHERE id=? AND trashed_at IS NULL AND approval_status='pending'",
        ).bind(id).run();
        if(!updated.meta.changes)return apiError(json,"Fiche absente ou demande déjà traitée",409);
        return json({ ok: true, contacts: await contacts(env.DB) });
      }
      if (p === "/api/contacts/reject" && request.method === "POST") {
        const b = await request.json(),
          id = Number(b.id);
        if (!Number.isSafeInteger(id) || id < 1)
          return apiError(json, "Identifiant invalide", 400);
        const updated=await env.DB.prepare(
          "UPDATE contacts SET active=0,approval_status='rejected',updated_at=CURRENT_TIMESTAMP WHERE id=? AND trashed_at IS NULL AND approval_status='pending'",
        ).bind(id).run();
        if(!updated.meta.changes)return apiError(json,"Fiche absente ou demande déjà traitée",409);
        return json({ ok: true, contacts: await contacts(env.DB) });
      }
      if (p === "/api/contacts/deactivate" && request.method === "POST") {
        const b = await request.json();
        const ids = Array.isArray(b.contacts) ? b.contacts : [b.id];
        if (
          !ids.length ||
          ids.length > 200 ||
          ids.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) < 1)
        )
          return apiError(json, "Identifiants invalides", 400);
        await env.DB.batch(
          [...new Set(ids.map(Number))].map((id) =>
            env.DB.prepare(
              "UPDATE contacts SET active=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND trashed_at IS NULL",
            ).bind(id),
          ),
        );
        return json({ ok: true, contacts: await contacts(env.DB) });
      }
      if (p === "/api/contacts/trash" && request.method === "GET") {
        const raw = new URL(request.url).searchParams.get("page") || "1";
        if (!/^[1-9]\d{0,5}$/.test(raw))
          return apiError(json, "Page invalide", 400);
        return json(await listContactTrash(env.DB, Number(raw)), 200, {"Cache-Control":"no-store"});
      }

      if (p === "/api/contacts/trash" && request.method === "POST") {
        const b = await request.json().catch(() => null);
        const ids = Array.isArray(b?.ids) ? b.ids : [b?.id];
        if (!ids.length || ids.length > 200 ||
            ids.some(id => !Number.isSafeInteger(id) || id < 1))
          return apiError(json, "Identifiants invalides", 400);
        const moved = await moveContactsToTrash(env.DB, [...new Set(ids)]);
        return json({ok:true,moved,contacts:await contacts(env.DB),messages:await messages(env.DB)});
      }

      if (p === "/api/contacts/restore" && request.method === "POST") {
        const b = await request.json().catch(() => null);
        if (!Number.isSafeInteger(b?.id) || b.id < 1)
          return apiError(json, "Identifiant invalide", 400);
        if (!await restoreContact(env.DB, b.id))
          return apiError(json, "Contact non restaurable ou déjà restauré", 409);
        return json({ok:true,contacts:await contacts(env.DB),messages:await messages(env.DB)});
      }

      if (p === "/api/contacts/purge" && request.method === "POST") {
        const b = await request.json().catch(() => null);
        if (!Number.isSafeInteger(b?.id) || b.id < 1)
          return apiError(json, "Identifiant invalide", 400);
        if (!await purgeContact(env.DB,b.id))
          return apiError(json, "Contact absent de la corbeille", 409);
        return json({ok:true,contacts:await contacts(env.DB),messages:await messages(env.DB)});
      }

      // Preserve the explicitly destructive legacy API; the new UI uses trash/purge.
      if (p === "/api/contacts/delete" && request.method === "POST") {
        const b = await request.json();
        const ids = Array.isArray(b.contacts) ? b.contacts : [b.id];
        if (
          !ids.length ||
          ids.length > 200 ||
          ids.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) < 1)
        )
          return apiError(json, "Identifiants invalides", 400);
        await env.DB.batch(
          [...new Set(ids.map(Number))].map((id) =>
            env.DB.prepare("DELETE FROM contacts WHERE id=?").bind(id),
          ),
        );
        return json({ ok: true, contacts: await contacts(env.DB) });
      }
      // La publication avec autorisation explicite crée une copie B2 durable séparée.
      if (p === "/api/messages/publish" && request.method === "POST") {
        const b = await request.json(),
          id = Number(b.id);
        if (!Number.isSafeInteger(id) || id < 1 || b.confirmRights !== true)
          return apiError(json, "Autorisation de publication requise", 400);
        const m = await env.DB.prepare(
          "SELECT attachment_file_id,attachment_name,attachment_type,attachment_size FROM messages WHERE id=? AND trashed_at IS NULL",
        )
          .bind(id)
          .first();
        if (!m?.attachment_file_id)
          return apiError(json, "Pièce jointe introuvable", 404);
        const name = String(m.attachment_name || "fichier"),
          type = String(m.attachment_type || "");
        const kind = /^image\/(jpeg|png|webp)$/.test(type)
          ? "photo"
          : /^video\/(mp4|webm|quicktime)$/.test(type)
            ? "video"
            : /^(application\/pdf|text\/plain)$/.test(type)
              ? "document"
              : null;
        if (!kind)
          return apiError(json, "Format non publiable", 415);
        if (
          Number(m.attachment_size) >
          (kind === "video" ? 50 : 8) * 1024 * 1024
        )
          return json(
            {
              ok: false,
              error:
                kind === "video"
                  ? "Publication limitée à 50 Mo"
                  : "Publication limitée à 8 Mo",
            },
            413,
          );
        const title = String(b.title || name)
          .trim()
          .slice(0, 100);
        if (!title) return apiError(json, "Titre obligatoire", 400);
        const existing = await env.DB.prepare(
          "SELECT id FROM published_attachments WHERE source_message_id=? AND original_name=?",
        )
          .bind(id, name)
          .first();
        if (existing)
          return json({
            ok: true,
            alreadyPublished: true,
            publishedId: existing.id,
          });
        if(kind==="photo" && await env.DB.prepare("SELECT photo_key FROM photo_trash WHERE source='published' AND source_message_id=? AND original_name=?").bind(id,name).first())
          return apiError(json,"Photo dans la corbeille : restaure-la depuis PHOTOS.",409);
        if(validKind(kind) && await env.DB.prepare("SELECT media_key FROM media_trash WHERE kind=? AND source='published' AND source_message_id=? AND original_name=?").bind(kind,id,name).first())
          return apiError(json,"Publication dans la corbeille : restaure-la depuis "+(kind==="video"?"VIDÉOS.":"PAPIERS."),409);
        const bytes = await attachmentGet(env, m.attachment_file_id);
        const publishedId = crypto.randomUUID();
        await attachmentPut(env, "published/" + publishedId, bytes);
        try {
          const inserted = await env.DB.prepare(
            "INSERT INTO published_attachments(id,source_message_id,original_name,media_type,title,kind) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM messages WHERE id=? AND trashed_at IS NULL) AND NOT EXISTS(SELECT 1 FROM published_attachments WHERE source_message_id=? AND original_name=?) AND NOT EXISTS(SELECT 1 FROM photo_trash WHERE source='published' AND source_message_id=? AND original_name=?) AND NOT EXISTS(SELECT 1 FROM media_trash WHERE source='published' AND source_message_id=? AND original_name=?)",
          )
            .bind(publishedId, id, name, type, title, kind, id, id, name, id, name, id, name)
            .run();
          if (!inserted.meta.changes) {
            await attachmentDelete(env, "published/" + publishedId);
            return apiError(json, "Message ou publication modifié(e). Recharge avant de réessayer.", 409);
          }
        } catch (e) {
          try {
            await attachmentDelete(env, "published/" + publishedId);
          } catch (_) {}
          throw e;
        }
        return json({ ok: true, publishedId });
      }
      if (p === "/api/published/admin" && request.method === "GET") {
        const rows =
          (
            await env.DB.prepare(
              "SELECT * FROM published_attachments ORDER BY published_at DESC",
            ).all()
          ).results || [];
        return json({ ok: true, items: rows }, 200, publishedHeaders(request, true));
      }
      if (p === "/api/published/update" && request.method === "POST") {
        const b = await request.json(),
          id = String(b.id || "");
        if (!/^[a-f0-9-]{36}$/.test(id))
          return apiError(json, "Identifiant invalide", 400);
        const title = String(b.title || "")
            .trim()
            .slice(0, 120),
          date = String(b.date_media || "").trim(),
          credit = String(b.credit || "")
            .trim()
            .slice(0, 160);
        if (!title) return apiError(json, "Titre obligatoire", 400);
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
          return apiError(json, "Date invalide", 400);
        const old = await env.DB.prepare(
          "SELECT id FROM published_attachments WHERE id=?",
        )
          .bind(id)
          .first();
        if (!old)
          return apiError(json, "Publication introuvable", 404);
        const updated=await env.DB.prepare(
          "UPDATE published_attachments SET title=?,date_media=?,credit=?,visible=?,principale=? WHERE id=?",
        )
          .bind(
            title,
            date,
            credit,
            b.visible === false ? 0 : 1,
            b.principale === true ? 1 : 0,
            id,
          )
          .run();
        if(!updated.meta.changes)return apiError(json,"Photo ou publication absente de la galerie",409);
        return json({ ok: true });
      }
      if (p === "/api/published/delete" && request.method === "POST") {
        const b = await request.json();
        if (!/^[a-f0-9-]{36}$/.test(String(b.id || "")))
          return apiError(json, "ID invalide", 400);
        const m = await env.DB.prepare(
          "SELECT id,kind FROM published_attachments WHERE id=?",
        )
          .bind(b.id)
          .first();
        if (!m) return apiError(json, "Introuvable", 404);
        if(m.kind==="photo")return apiError(json,"Les photos se suppriment depuis la corbeille. Recharge la page PHOTOS.",409);
        const r=await archiveMedia(env,m.kind,"published",String(b.id));
        return r.error?apiError(json,r.error,r.status):json({ok:true,message:"Publication mise à la corbeille pour 30 jours."});
      }
      if (p === "/api/messages/attachment" && request.method === "GET") {
        const id = Number(new URL(request.url).searchParams.get("id"));
        if (!Number.isSafeInteger(id) || id < 1)
          return apiError(json, "Identifiant invalide", 400);
        const m = await env.DB.prepare(
          "SELECT attachment_file_id,attachment_name,attachment_type FROM messages WHERE id=? AND trashed_at IS NULL",
        )
          .bind(id)
          .first();
        if (!m?.attachment_file_id)
          return apiError(json, "Pièce jointe introuvable", 404);
        if (!env.B2_KEY_ID || !env.B2_APPLICATION_KEY || !env.B2_BUCKET_ID)
          return apiError(json, "Stockage B2 indisponible", 503);
        const file = await attachmentGet(env, m.attachment_file_id);
        if (!file)
          return apiError(json, "Fichier introuvable", 404);
        const name = String(m.attachment_name || "piece-jointe").replace(
          /["\r\n\\]/g,
          "_",
        );
        return new Response(file, {
          headers: headers({
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          }),
        });
      }
      if (p === "/api/messages/read-bulk" && request.method === "POST") {
        const b = await request.json();
        if (
          !Array.isArray(b?.ids) ||
          b.ids.length < 1 ||
          b.ids.length > 200 ||
          !b.ids.every((id) => Number.isSafeInteger(id) && id > 0)
        )
          return apiError(json, "Identifiants invalides", 400);
        const ids = [...new Set(b.ids)];
        const statements = [];
        for (let i = 0; i < ids.length; i += 50) {
          const part = ids.slice(i, i + 50);
          statements.push(
            env.DB.prepare(
              "UPDATE messages SET lu=1 WHERE trashed_at IS NULL AND id IN (" +
                part.map(() => "?").join(",") +
                ")",
            ).bind(...part),
          );
        }
        await env.DB.batch(statements);
        return json({ ok: true, messages: await messages(env.DB) });
      }

      if (p === "/api/messages/read" && request.method === "POST") {
        const b = await request.json(),
          id = Number(b.id);

        if (!Number.isSafeInteger(id) || id < 1)
          return apiError(json, "Message introuvable.", 400);

        await env.DB.prepare("UPDATE messages SET lu=1 WHERE id=? AND trashed_at IS NULL")
          .bind(id)
          .run();

        return json({ ok: true, messages: await messages(env.DB) });
      }

      if (p === "/api/messages/trash" && request.method === "GET") {
        const raw = new URL(request.url).searchParams.get("page") || "1";
        if (!/^[1-9]\d{0,5}$/.test(raw))
          return apiError(json, "Page invalide", 400);
        return json(await listTrash(env.DB, Number(raw)), 200, {"Cache-Control":"no-store"});
      }

      if (p === "/api/messages/trash" && request.method === "POST") {
        const b = await request.json().catch(() => null);
        const ids = Array.isArray(b?.ids) ? b.ids : [b?.id];
        if (!ids.length || ids.length > 200 ||
            ids.some(id => !Number.isSafeInteger(id) || id < 1))
          return apiError(json, "Identifiants invalides", 400);
        const moved = await moveToTrash(env.DB, [...new Set(ids)]);
        return json({ok:true, moved, messages:await messages(env.DB)});
      }

      if (p === "/api/messages/restore" && request.method === "POST") {
        const b = await request.json().catch(() => null);
        if (!Number.isSafeInteger(b?.id) || b.id < 1)
          return apiError(json, "Identifiant invalide", 400);
        if (!await restoreMessage(env.DB, b.id))
          return apiError(json, "Message non restaurable ou déjà restauré", 409);
        return json({ok:true, messages:await messages(env.DB)});
      }

      // Conserver le contrat de suppression définitive des anciens clients.
      if (p === "/api/messages/delete" && request.method === "POST") {
        const b = await request.json().catch(() => null), id = Number(b?.id);
        if (!Number.isSafeInteger(id) || id < 1)
          return apiError(json, "Message introuvable.", 400);
        const result = await permanentlyDeleteMessage(env, id);
        if (result.error) return apiError(json, result.error, result.status);
        return json({ok:true, messages:await messages(env.DB)});
      }

      // Capture une annonce immuable lors de la préparation du programme habituel.
      // Les dates sont calculées dans le fuseau Europe/Paris, indépendamment du serveur.
      function parisCivilDay(now = new Date()) {
        return new Intl.DateTimeFormat("en-CA", {
          timeZone: "Europe/Paris",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(now);
      }
      function isoDay(d) {
        return d.toISOString().slice(0, 10);
      }
      function nextWeeklyDate(mode, today) {
        const d = new Date(today + "T12:00:00Z"),
          target = mode === "sun" ? 0 : 4;
        d.setUTCDate(d.getUTCDate() + ((target - d.getUTCDay() + 7) % 7));
        return isoDay(d);
      }
      function previousAnnouncement(oldSettings, oldOverrides, today) {
        const next = nextWeeklyDate(oldSettings.mode, today);
        const d = new Date(next + "T12:00:00Z");
        d.setUTCDate(d.getUTCDate() - 7);
        const date = isoDay(d),
          o = oldOverrides.find((x) => x.event_date === date) || {};
        return {
          date,
          time: o.time || (oldSettings.mode === "sun" ? "14:00" : "21:30"),
          place: o.place || oldSettings.usualPlace || "",
          comment: o.comment || "",
          cancelled:
            o.cancelled === true || o.cancelled === 1 || o.cancelled === "1",
          lat: o.lat ?? oldSettings.usualLat,
          lng: o.lng ?? oldSettings.usualLng,
        };
      }
      if (p === "/api/habitual" && request.method === "POST") {
        const b = await request.json();

        if (
          !["thu", "sun"].includes(b.mode) ||
          !String(b.place || "").trim() ||
          !coordsOK(b.lat, b.lng)
        )
          return apiError(json, "Programme invalide", 400);

        const oldSettings = await settings(env.DB);
        const today = parisCivilDay();
        const next = nextWeeklyDate(b.mode, today);
        const reveal = new Date(next + "T12:00:00Z");
        reveal.setUTCDate(reveal.getUTCDate() - 2);
        // Conserver le cliché initial jusqu'à sa date de révélation, même si
        // l'administrateur modifie plusieurs fois le programme entre-temps.
        const existing = oldSettings.announcementHold;
        const hold =
          existing && today < existing.revealDate
            ? existing
            : {
                revealDate: isoDay(reveal),
                event: previousAnnouncement(
                  oldSettings,
                  await overrides(env.DB),
                  today,
                ),
              };
        await save(env.DB, "announcementHold", hold);
        await Promise.all([
          save(env.DB, "mode", b.mode),
          save(env.DB, "usualPlace", String(b.place).trim()),
          save(env.DB, "usualLat", +b.lat),
          save(env.DB, "usualLng", +b.lng),
        ]);

        await env.DB.prepare(
          "INSERT INTO locations(name,lat,lng,latitude,longitude,created_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)",
        )
          .bind(String(b.place).trim(), +b.lat, +b.lng, +b.lat, +b.lng)
          .run();

        return json({ ok: true });
      }

      if (p === "/api/override" && request.method === "POST") {
        const b = await request.json();

        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ||
          Number.isNaN(Date.parse(b.date)) ||
          new Date(b.date).toISOString().slice(0, 10) !== b.date
        )
          return apiError(json, "Date invalide", 400);
        if (
          b.time != null &&
          b.time !== "" &&
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.time)
        )
          return apiError(json, "Heure invalide", 400);
        if ((b.lat == null) !== (b.lng == null))
          return apiError(json, "Coordonnées incomplètes", 400);
        if (b.lat != null && !coordsOK(b.lat, b.lng))
          return apiError(json, "Coordonnées invalides", 400);
        if (
          String(b.place || "").length > 200 ||
          String(b.comment || "").length > 2000
        )
          return apiError(json, "Texte trop long", 400);

        await env.DB.prepare(
          "INSERT INTO event_overrides(event_date,time,place,lat,lng,comment,cancelled,updated_at) VALUES(?,?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(event_date) DO UPDATE SET time=excluded.time,place=excluded.place,lat=excluded.lat,lng=excluded.lng,comment=excluded.comment,cancelled=excluded.cancelled,updated_at=CURRENT_TIMESTAMP",
        )
          .bind(
            b.date,
            b.time || null,
            b.place || null,
            b.lat == null ? null : +b.lat,
            b.lng == null ? null : +b.lng,
            String(b.comment || ""),
            b.cancelled ? 1 : 0,
          )
          .run();

        if (b.place && b.lat != null && coordsOK(b.lat, b.lng))
          await env.DB.prepare(
            "INSERT INTO locations(name,lat,lng,latitude,longitude,created_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)",
          )
            .bind(String(b.place).trim(), +b.lat, +b.lng, +b.lat, +b.lng)
            .run();

        return json({ ok: true });
      }

      if (p === "/api/override/clear" && request.method === "POST") {
        const b = await request.json();

        if (
          typeof b.date !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(b.date) ||
          Number.isNaN(Date.parse(b.date)) ||
          new Date(b.date).toISOString().slice(0, 10) !== b.date
        )
          return apiError(json, "Date invalide", 400);
        await env.DB.prepare("DELETE FROM event_overrides WHERE event_date=?")
          .bind(b.date)
          .run();

        return json({ ok: true });
      }

      if (p === "/api/presentation" && request.method === "POST") {
        await save(
          env.DB,
          "baletiText",
          String((await request.json()).text || ""),
        );

        return json({ ok: true });
      }

      if (p === "/api/links" && request.method === "POST") {
        const body = await request.json();
        if (
          !body ||
          !Array.isArray(body.links) ||
          body.links.length > 50 ||
          body.links.some(
            (x) =>
              !x ||
              typeof x.title !== "string" ||
              !x.title.trim() ||
              x.title.length > 120 ||
              typeof x.url !== "string" ||
              x.url.length > 1000 ||
              !validHttpUrl(x.url),
          )
        )
          return apiError(json, "Liste de liens invalide (maximum 50 liens, titres et URL http(s) obligatoires).", 400);
        const l = cleanLinks(body.links);

        await save(env.DB, "links", l);

        return json({ ok: true, links: l });
      }

      if (
        p === "/api/admin/gallery-v71/health/deep" &&
        request.method === "GET"
      ) {
        const report = [];
        let ok = true;
        const a = await v71B2Auth(env);
        for (const [kind, path] of [
          ["photos", PHOTO_MANIFEST],
          ["videos", VIDEO_MANIFEST],
          ["papiers", PAPER_MANIFEST],
        ]) {
          const d = await arrayData(env, path);
          for (const item of d.items) {
            const file = item?.fichier;
            if (
              typeof file !== "string" ||
              !/^[A-Za-z0-9_.-]{1,180}$/.test(file)
            ) {
              ok = false;
              report.push({
                kind,
                file: null,
                ok: false,
                reason: "Nom invalide",
              });
              continue;
            }
            const row = await env.DB.prepare(
              "SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?",
            )
              .bind("media:" + kind + ":" + file)
              .first();
            if (
              !row?.b2_file_id ||
              row.b2_file_name !== "media/" + kind + "/" + file
            ) {
              ok = false;
              report.push({ kind, file, ok: false, reason: "Index absent" });
              continue;
            }
            try {
              const res = await fetch(
                a.api +
                  "/b2api/v2/b2_download_file_by_id?fileId=" +
                  encodeURIComponent(row.b2_file_id),
                { headers: { Authorization: a.token, Range: "bytes=0-0" } },
              );
              const valid = res.status === 206 || res.status === 200;
              if (res.body) await res.body.cancel();
              if (!valid) ok = false;
              report.push({ kind, file, ok: valid, httpStatus: res.status });
            } catch (e) {
              ok = false;
              report.push({
                kind,
                file,
                ok: false,
                reason: "Lecture B2 impossible",
              });
            }
          }
        }
        return json({ ok, checked: report.length, report }, ok ? 200 : 502);
      }
      if (p === "/api/admin/gallery-v71/health" && request.method === "GET") {
        const report = [];
        let ok = true;
        for (const [kind, path] of [
          ["photos", PHOTO_MANIFEST],
          ["videos", VIDEO_MANIFEST],
          ["papiers", PAPER_MANIFEST],
        ]) {
          const d = await arrayData(env, path);
          const files = new Set();
          let missing = 0,
            invalid = 0,
            duplicates = 0;
          for (const item of d.items) {
            if(kind==="videos"&&!item?.direct&&/^[A-Za-z0-9_-]{11}$/.test(item?.youtubeId||""))continue;
            const name = item?.fichier;
            if (
              typeof name !== "string" ||
              !/^[A-Za-z0-9_.-]{1,180}$/.test(name)
            ) {
              invalid++;
              continue;
            }
            if (files.has(name)) {
              duplicates++;
              continue;
            }
            files.add(name);
            const row = await env.DB.prepare(
              "SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?",
            )
              .bind("media:" + kind + ":" + name)
              .first();
            if (
              !row?.b2_file_id ||
              row.b2_file_name !== "media/" + kind + "/" + name
            )
              missing++;
          }
          const archivedPhotos=kind==="photos"
            ? new Map(((await env.DB.prepare("SELECT photo_key,b2_file_id FROM photo_trash WHERE source='gallery'").all()).results||[]).map(r=>[r.photo_key,r.b2_file_id]))
            : new Map(((await env.DB.prepare("SELECT media_key,b2_file_id FROM media_trash WHERE kind=? AND source='gallery'").bind(kind==="videos"?"video":"document").all()).results||[]).map(r=>[r.media_key,r.b2_file_id]));
          const indexed = await env.DB.prepare(
            "SELECT b2_file_name,b2_file_id FROM b2_file_index WHERE logical_key LIKE ?",
          )
            .bind("media:" + kind + ":%")
            .all();
          let orphaned = 0;
          for (const row of indexed.results || []) {
            const name = String(row.b2_file_name || "").slice(
              ("media/" + kind + "/").length,
            );
            if (
              !row.b2_file_name?.startsWith("media/" + kind + "/") ||
              (!files.has(name)&&(!archivedPhotos.has(name)||archivedPhotos.get(name)!==row.b2_file_id))
            )
              orphaned++;
          }
          if (missing || invalid || duplicates || orphaned) ok = false;
          report.push({
            kind,
            total: d.items.length,
            missing,
            invalid,
            duplicates,
            orphaned,
          });
        }
        return json({
          ok,
          report,
          note: "Contrôle des manifestes et de l’index D1 uniquement ; ne vérifie pas le contenu distant B2.",
        });
      }
      if (p === "/api/admin/gallery-v71" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT path,content FROM staging_gallery_manifests",
        ).all();
        return json({ ok: true, manifests: rows.results });
      }
      if (p === "/api/admin/gallery-v71/upload" && request.method === "POST") {
        const rawVideo =
          url.searchParams.get("kind") === "videos" &&
          request.headers.get("Content-Type") === "video/mp4";
        const rawBytes = rawVideo ? await boundedGalleryVideo(request) : null;
        const f = rawVideo
          ? new Map([
              ["kind", "videos"],
              ["title", url.searchParams.get("title") || ""],
              ["dateVideo", url.searchParams.get("dateVideo") || ""],
              ["evenement", url.searchParams.get("evenement") || ""],
              [
                "file",
                {
                  size: rawBytes.byteLength,
                  type: "video/mp4",
                  arrayBuffer: async () => rawBytes,
                },
              ],
            ])
          : await boundedAdminForm(request);
        const kind = String(f.get("kind") || "");
        const file = f.get("file");
        if (!["photos", "videos", "papiers"].includes(kind) || !file?.size)
          return apiError(json, "Fichier manquant", 400);
        const mime =
          kind === "photos"
            ? "image/jpeg"
            : kind === "videos"
              ? "video/mp4"
              : "application/pdf";
        if (
          file.type !== mime ||
          file.size > (kind === "videos" ? 50 : 8) * 1024 * 1024
        )
          return json(
            {
              ok: false,
              error:
                kind === "videos"
                  ? "Format ou taille non autorisé (50 Mo maximum)"
                  : "Format ou taille non autorisé (8 Mo maximum)",
            },
            400,
          );
        const dateVideo = kind === "videos" ? String(f.get("dateVideo") || "") : "";
        if (!validVideoDate(dateVideo))
          return apiError(json, "Date de vidéo invalide.", 400);
        const bytes = await file.arrayBuffer();
        if (kind !== "videos" && !validFileSignature(file, bytes))
          return apiError(json, "Signature de fichier invalide", 400);
        if (kind === "videos") {
          const v = new Uint8Array(bytes);
          if (
            v.length < 12 ||
            String.fromCharCode(...v.slice(4, 8)) !== "ftyp" ||
            ![
              "isom",
              "iso2",
              "mp41",
              "mp42",
              "avc1",
              "M4V ",
              "MSNV",
              "dash",
            ].includes(String.fromCharCode(...v.slice(8, 12)))
          )
            return apiError(json, "Fichier MP4 invalide", 400);
        }
        const ext =
          kind === "photos" ? "jpg" : kind === "videos" ? "mp4" : "pdf";
        const name = "v71-" + crypto.randomUUID() + "." + ext;
        await v71GalleryPut(env, kind, name, bytes, mime);
        const path =
          kind === "photos"
            ? PHOTO_MANIFEST
            : kind === "videos"
              ? VIDEO_MANIFEST
              : PAPER_MANIFEST;
        const d = await arrayData(env, path);
        const item =
          kind === "photos"
            ? {
                fichier: name,
                titre: String(f.get("title") || ""),
                visible: true,
                principale: false,
                ajouteLe: new Date().toISOString(),
              }
            : kind === "videos"
              ? {
                  fichier: name,
                  titre: String(f.get("title") || ""),
                  url: "/api/media/file?kind=videos&file=" + name,
                  direct: true,
                  dateVideo,
                  evenement: String(f.get("evenement") || "").trim().slice(0, 120),
                  visible: true,
                  ajouteLe: new Date().toISOString(),
                }
              : {
                  fichier: name,
                  titre: String(f.get("title") || ""),
                  nomOriginal: file.name,
                  visible: true,
                  taille: file.size,
                  ajouteLe: new Date().toISOString(),
                };
        try {
          await saveArray(env, path, [item, ...d.items], d.file?.sha, "V7.1");
        } catch (e) {
          let cleaned = false;
          try {
            await v71GalleryDelete(env, kind, name);
            cleaned = true;
          } catch (cleanupError) {}
          return json(
            {
              ok: false,
              error: cleaned
                ? "Enregistrement annulé, fichier nettoyé"
                : "Enregistrement annulé ; nettoyage B2 nécessaire",
              retry: cleaned,
              status: e.status || 500,
            },
            e.status || 500,
          );
        }
        return json({ ok: true, file: name, kind });
      }
      if (p === "/api/admin/gallery-v71/delete" && request.method === "POST") {
        const b = await request.json();
        const kind = String(b.kind || ""),
          file = String(b.file || "");
        if (
          !["photos", "videos", "papiers"].includes(kind) ||
          !/^v71-[a-f0-9-]{36}\.(jpg|mp4|pdf)$/.test(file)
        )
          return apiError(json, "Suppression limitée aux nouveaux fichiers V7.1", 400);
        if(kind==="photos"){
          const r=await archivePhoto(env,"gallery",file);
          return r.error?apiError(json,r.error,r.status):json({ok:true,message:"Photo mise à la corbeille pour 30 jours."});
        }
        const r=await archiveMedia(env,kind==="videos"?"video":"document","gallery",file);
        return r.error?apiError(json,r.error,r.status):json({ok:true,message:"Média mis à la corbeille pour 30 jours."});
      }
      // Les modifications de galerie utilisent D1 et B2, sans écrire ni supprimer dans le dépôt GitHub officiel.
      if (p === "/api/photos/upload" && request.method === "POST") {
        try {
          return json({ ok: true, photos: await uploadPhoto(request, env) });
        } catch (e) {
          if (e.status === 413)
            return json({ ok: false, error: e.message }, 413);
          throw e;
        }
      }

      if (p === "/api/photos/update" && request.method === "POST") {
        const b = await request.json(),
          d = await photoData(env);

        let ok = false,
          ps = d.photos,
          main = !!b.principale;

        ps = ps.map((x) => {
          if (x.fichier === b.fichier) {
            ok = true;

            return cleanPhoto({
              ...x,
              ...b,
              visible: main || !!b.visible,
              principale: main,
            });
          }

          return main ? { ...x, principale: false } : x;
        });

        if (!ok) return apiError(json, "Photo introuvable", 404);

        await savePhotos(
          env,
          ps,
          d.file?.sha,
          "Mise \xE0 jour photo Bal\xE8ti Sauvage",
        );

        return json({ ok: true, photos: ps.map(photoPublic) });
      }

      if (p === "/api/media/trash" && request.method === "GET") {
        const kind=url.searchParams.get("kind"),raw=url.searchParams.get("page")||"1";
        if(!validKind(kind)||!/^[1-9]\d{0,5}$/.test(raw))return apiError(json,"Filtre ou page invalide",400);
        return json(await listMediaTrash(env.DB,kind,Number(raw)),200,publishedHeaders(request,true));
      }
      if (["/api/media/trash","/api/media/restore","/api/media/purge"].includes(p) && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const fn=p==="/api/media/trash"?archiveMedia:p==="/api/media/restore"?restoreMedia:purgeMedia;
        const r=await fn(env,b?.kind,b?.source,b?.key);
        return r.error?apiError(json,r.error,r.status):json({ok:true});
      }
      if (p === "/api/photos/trash" && request.method === "GET") {
        const raw=url.searchParams.get("page")||"1";
        if(!/^[1-9]\d{0,5}$/.test(raw))return apiError(json,"Page invalide",400);
        return json(await listPhotoTrash(env.DB,Number(raw)),200,publishedHeaders(request,true));
      }
      if (p === "/api/photos/trash/file" && request.method === "GET") {
        const r=await previewPhoto(env,url.searchParams.get("source"),url.searchParams.get("key"));
        if(r.error)return json({ok:false,error:r.error},r.status,publishedHeaders(request,true));
        return new Response(r.body,{headers:headers({...publishedHeaders(request,true),"Content-Type":r.mime,"Content-Security-Policy":"default-src 'none'; sandbox","X-Content-Type-Options":"nosniff"})});
      }
      if (p === "/api/photos/trash" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const r=await archivePhoto(env,b?.source,b?.key);
        return r.error?apiError(json,r.error,r.status):json({ok:true});
      }
      if (p === "/api/photos/restore" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const r=await restorePhoto(env,b?.source,b?.key);
        return r.error?apiError(json,r.error,r.status):json({ok:true});
      }
      if (p === "/api/photos/purge" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const r=await purgePhoto(env,b?.source,b?.key);
        return r.error?apiError(json,r.error,r.status):json({ok:true});
      }
      if (p === "/api/photos/delete" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const r=await archivePhoto(env,"gallery",b?.fichier);
        if(r.error)return apiError(json,r.error,r.status);
        return json({ok:true,photos:(await photoData(env)).photos.map(photoPublic),message:"Photo mise à la corbeille pour 30 jours."});
      }

      if (p === "/api/papers/upload" && request.method === "POST") {
        try {
          return json({ ok: true, papers: await uploadPaper(request, env) });
        } catch (e) {
          if (e.status === 413)
            return json({ ok: false, error: e.message }, 413);
          throw e;
        }
      }

      if (p === "/api/papers/update" && request.method === "POST") {
        const b = await request.json(),
          d = await paperData(env);

        let ok = false,
          ps = d.papers.map((x) => {
            if (x.fichier === b.fichier) {
              ok = true;

              return cleanPaper({ ...x, titre: b.titre, visible: !!b.visible });
            }

            return x;
          });

        if (!ok) return apiError(json, "Papier introuvable", 404);

        await savePapers(
          env,
          ps,
          d.file?.sha,
          "Mise \xE0 jour papier Bal\xE8ti Sauvage",
        );

        return json({ ok: true, papers: ps.map(paperPublic) });
      }

      if (p === "/api/papers/delete" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const r=await archiveMedia(env,"document","gallery",b?.fichier);
        if(r.error)return apiError(json,r.error,r.status);
        return json({ok:true,papers:(await paperData(env)).papers.map(paperPublic),message:"Papier mis à la corbeille pour 30 jours."});
      }

      if (p === "/api/videos/add" && request.method === "POST") {
        const b = await request.json(),
          id = youtubeId(b.url);

        if (!String(b.titre || "").trim())
          return apiError(json, "Indique le titre de la vid\xE9o.", 400);

        if (!/^[A-Za-z0-9_-]{11}$/.test(id))
          return apiError(json, "Le lien YouTube n\u2019est pas reconnu.", 400);

        if (!validVideoDate(b.dateVideo))
          return apiError(json, "Date de vidéo invalide.", 400);

        const d = await videoData(env);
        if(d.videos.some(v=>!v.direct&&v.youtubeId===id))return apiError(json,"Ce lien YouTube figure déjà dans la galerie.",409);
        if(await env.DB.prepare("SELECT media_key FROM media_trash WHERE kind='video' AND source='youtube' AND media_key=?").bind(id).first())
          return apiError(json,"Ce lien YouTube est dans la corbeille. Restaure-le depuis VIDÉOS.",409);

        let vs = d.videos;

        if (b.principale) vs = vs.map((v) => ({ ...v, principale: false }));

        vs.unshift(
          cleanVideo({
            titre: b.titre,
            youtubeId: id,
            dateVideo: b.dateVideo,
            evenement: b.evenement,
            visible: b.visible !== false,
            principale: !!b.principale,
            ajouteLe: new Date().toISOString(),
          }),
        );

        await saveVideos(
          env,
          vs,
          d.file?.sha,
          `Ajout vid\xE9o Bal\xE8ti Sauvage : ${b.titre}`,
        );

        return json({ ok: true, videos: vs });
      }

      if (p === "/api/videos/update" && request.method === "POST") {
        const b = await request.json();
        if (!validVideoDate(b.dateVideo))
          return apiError(json, "Date de vidéo invalide.", 400);
        const d = await videoData(env);

        let found = false,
          vs = d.videos,
          main = !!b.principale;

        vs = vs.map((v) => {
          if (v.direct && v.fichier) {
            if (v.fichier === b.fichier) {
              found = true;
              return {
                ...v,
                titre: String(b.titre || v.titre).slice(0, 120),
                ...(b.dateVideo === undefined ? {} : { dateVideo: b.dateVideo }),
                ...(b.evenement === undefined ? {} : {
                  evenement: String(b.evenement || "").trim().slice(0, 120),
                }),
                visible: main || b.visible !== false,
                principale: main,
              };
            }
            return main ? { ...v, principale: false } : v;
          }
          if (v.youtubeId === b.youtubeId) {
            found = true;

            return cleanVideo({
              ...v,
              ...b,
              visible: main || b.visible !== false,
              principale: main,
            });
          }

          return main ? { ...v, principale: false } : v;
        });

        if (!found)
          return apiError(json, "Vid\xE9o introuvable.", 404);

        await saveVideos(
          env,
          vs,
          d.file?.sha,
          `Mise \xE0 jour vid\xE9o Bal\xE8ti Sauvage : ${b.titre || b.youtubeId}`,
        );

        return json({ ok: true, videos: vs });
      }

      if (p === "/api/videos/delete" && request.method === "POST") {
        const b=await request.json().catch(()=>null);
        const r=await archiveMedia(env,"video",b?.fichier?"gallery":"youtube",b?.fichier||b?.youtubeId);
        if(r.error)return apiError(json,r.error,r.status);
        return json({ok:true,videos:(await videoData(env)).videos,message:"Vidéo mise à la corbeille pour 30 jours."});
      }

      return apiError(json, "Route inconnue", 404);
    } catch (e) {
      if (e?.status === 409)
        return apiError(json, "Conflit de modification GitHub. Rechargez la galerie avant de réessayer.", 409);
      if ([400, 413, 415].includes(e?.status))
        return json({ ok: false, error: e.message }, e.status);
      return json(
        { ok: false, error: "Erreur Worker", detail: undefined },
        500,
      );
    }
}

export { worker_default as default };
