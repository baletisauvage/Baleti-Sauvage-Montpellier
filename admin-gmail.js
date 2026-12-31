(() => {
  "use strict";

  window.baletiReplyCoords = function (v) {
    const raw = String(v || "").trim(),
      email =
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) && raw.length <= 254
          ? raw.toLowerCase()
          : "",
      p = raw.replace(/[\s.()-]/g, "").replace(/^00/, "+"),
      phone = /^0[1-9]\d{8}$/.test(p)
        ? "+33" + p.slice(1)
        : /^\+33[1-9]\d{8}$|^\+(?!33)[1-9]\d{7,14}$/.test(p)
          ? p
          : "";
    return {
      email,
      phone,
      local: phone.startsWith("+33") ? "0" + phone.slice(3) : "",
    };
  };

  window.baletiReplyBox = function (name, email, phone, extra = "") {
    if (!email && !phone && !extra) return "";
    return (
      '<section class="reply-panel"><h4>Correspondance</h4>' +
      extra +
      (email || phone
        ? '<label>Votre réponse<textarea aria-label="Votre réponse">' +
          window.baletiEscape(
            "Bonjour" +
              (name ? " " + name : "") +
              ",\n\n\nBalèti Sauvage Montpellier",
          ) +
          '</textarea></label>' +
          (email
            ? '<p style="font-size:.9em;margin:8px 0"><strong>À : </strong>' + window.baletiEscape(email) + '</p>' +
              '<label>Pièces jointes Gmail (facultatif, 50 Mio au total)<input type="file" multiple data-gmail-attachments aria-label="Pièces jointes Gmail" /></label>' +
              '<small>Au-delà de 20 Mio, les fichiers sont accessibles à toute personne possédant le lien pendant 7 jours.</small>' +
              '<details data-gmail-appearance style="margin:8px 0"><summary style="cursor:pointer">Apparence du mail · aperçu et fond</summary>' +
              '<div style="padding:8px 0"><label>Fond de ce mail<select data-gmail-theme><option value="default">Fond habituel (par défaut)</option><option value="custom">Autre image</option><option value="none">Sans image de fond</option></select></label>' +
              '<label>Choisir une image (facultatif)<input type="file" data-gmail-background accept="image/jpeg,image/png,image/webp" /></label>' +
              '<div class="actions"><button type="button" data-gmail-save-theme>Utiliser comme fond habituel</button><button type="button" data-gmail-reset-theme>Rétablir le fond du site</button></div>' +
              '<small data-gmail-theme-status role="status" aria-live="polite"></small>' +
              '<div data-gmail-preview style="box-sizing:border-box;background-color:#34463b;background-size:cover;background-position:center;border-radius:12px;padding:24px 12px 26px;text-align:center;max-width:640px;margin:10px auto">' +
              '<img src="' + SITE + 'assets/icon-180.png" alt="Balèti Sauvage" loading="lazy" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:50%;margin:0 auto 22px">' +
              '<div data-gmail-preview-text style="box-sizing:border-box;width:84%;max-width:500px;margin:0 auto;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #e8dfc9;border-radius:10px;padding:24px 20px;font:17px/1.65 Georgia,Times New Roman,serif"></div>' +
              '<p style="margin:22px 0 0;padding:0;text-align:center"><a data-gmail-preview-link href="' + SITE + '" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:rgba(10,22,16,0.65);border-radius:16px;padding:6px 12px;color:#fff;font:14px/1.5 Georgia,Times New Roman,serif;text-decoration:underline">Balèti Sauvage Montpellier</a></p></div>' +
              '<small>Aperçu indicatif : certaines messageries peuvent masquer les images. Le texte reste lisible.</small></div></details>'
            : "") +
          '<div class="actions">' +
          (email
            ? '<button type="button" class="gmail" data-channel="gmail" data-to="' +
              window.baletiEscape(email) +
              '">✉ Envoyer Gmail</button>'
            : "") +
          (phone
            ? '<button type="button" class="sms" data-channel="sms" data-to="' +
              window.baletiEscape(phone) +
              '">SMS</button><button type="button" class="whatsapp" data-channel="whatsapp" data-to="' +
              window.baletiEscape(phone) +
              '">WhatsApp</button>'
            : "") +
          '</div>' +
          (email
            ? '<small>Expéditeur : baletisauvage@gmail.com uniquement.</small><small data-gmail-status role="status" aria-live="polite"></small>'
            : '') +
          (phone
            ? '<small>WhatsApp : ajouter les pièces jointes dans WhatsApp ; MMS/RCS selon le téléphone.</small>'
            : '')
        : "") +
      "</section>"
    );
  };

  window.baletiWireReplies = function (api, root = document) {
    root.querySelectorAll("[data-channel]").forEach(
      (b) => {
        if(b.dataset.channel==="gmail")wireAppearance(b.closest(".reply-panel"),api);
        b.onclick = async () => {
          const t = b
              .closest(".reply-panel")
              .querySelector("textarea").value,
            to = b.dataset.to,
            c = b.dataset.channel,
            e = encodeURIComponent;
          if (c === "gmail") {
            if (typeof window.baletiSendGmail === "function")
              await window.baletiSendGmail(b, api);
            else
              b.closest(".reply-panel").querySelector("[data-gmail-status]").textContent =
                "Envoi Gmail indisponible. Recharge la page.";
          }
          else if (c === "whatsapp")
            window.open(
              "https://wa.me/" + to.replace(/\D/g, "") + "?text=" + e(t),
              "_blank",
              "noopener,noreferrer",
            );
          else
            location.href =
              "sms:" +
              to +
              (/iPad|iPhone|iPod/.test(navigator.userAgent) ? "&" : "?") +
              "body=" +
              e(t);
        };
      },
    );
  };

  const SITE = "https://baletisauvage.github.io/Baleti-Sauvage-Montpellier/";
  const SENDER = "baletisauvage@gmail.com";
  const DIRECT_MAX = 20 * 1024 * 1024;
  const TOTAL_MAX = 50 * 1024 * 1024;
  let busy = false;

  async function checkedFetch(url, options) {
    const response = await fetch(url, {credentials:"include",cache:"no-store",redirect:"error",...options});
    const result = await response.json();
    if (!response.ok || result?.ok !== true) throw Error(
      typeof result?.error === "string" ? result.error : "Préparation non confirmée."
    );
    return result;
  }

  const appearanceStates=new WeakMap();
  let savedPreview=null, previewPromise=null, previewRevision=0;
  function previewUrl(background){return typeof background==="string" && /^[A-Za-z0-9+/]+={0,2}$/.test(background)?"data:image/jpeg;base64,"+background:null;}
  function readPreview(api) {
    if(!previewPromise){
      const revision=previewRevision;
      previewPromise=checkedFetch(api+"/api/admin/gmail/theme",{method:"GET"})
        .then(result=>{if(revision===previewRevision)savedPreview=previewUrl(result.background);return savedPreview;})
        .catch(error=>{if(revision===previewRevision){previewPromise=null;throw error;}return savedPreview;});
    }
    return previewPromise;
  }
  async function prepareImage(file) {
    if(!file || !["image/jpeg","image/png","image/webp"].includes(file.type) || file.size>12*1024*1024)throw Error("Choisis une image JPG, PNG ou WebP de 12 Mio maximum.");
    const image=await createImageBitmap(file);
    try {
      if(!image.width||!image.height||image.width*image.height>40000000)throw Error("Image trop grande.");
      const canvas=document.createElement("canvas"),ratio=Math.min(1,1200/Math.max(image.width,image.height));
      canvas.width=Math.max(1,Math.round(image.width*ratio));canvas.height=Math.max(1,Math.round(image.height*ratio));
      const ctx=canvas.getContext("2d");if(!ctx)throw Error("Préparation de l’image impossible.");
      ctx.fillStyle="#e9e2d0";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
      for(const q of [.8,.65,.5,.35,.2]) {
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",q));
        if(blob&&blob.size<=256*1024)return blob;
      }
      throw Error("Image impossible à compresser. Choisis une autre image.");
    } finally {image.close();}
  }
  function wireAppearance(panel,api) {
    const details=panel?.querySelector("[data-gmail-appearance]");
    if(details?.tagName!=="DETAILS"||appearanceStates.has(panel))return;
    const select=panel.querySelector("[data-gmail-theme]"),file=panel.querySelector("[data-gmail-background]"),preview=panel.querySelector("[data-gmail-preview]"),text=panel.querySelector("[data-gmail-preview-text]"),footer=panel.querySelector("[data-gmail-preview-link]"),notice=panel.querySelector("[data-gmail-theme-status]"),area=panel.querySelector("textarea"),save=panel.querySelector("[data-gmail-save-theme]"),reset=panel.querySelector("[data-gmail-reset-theme]");
    const state={blob:null,previewUrl:null,pending:false};appearanceStates.set(panel,state);
    function draw(){
      const no=select.value==="none",custom=select.value==="custom";
      const url=no?null:custom?state.previewUrl:(savedPreview||SITE+"assets/site-bg-light.webp");
      preview.style.backgroundImage=url?'url("'+url+'")':"none";
      preview.style.backgroundColor=no?"#e9e2d0":"#34463b";
      text.style.backgroundColor=no?"#f8f5eb":"rgba(10,22,16,0.58)";
      footer.style.backgroundColor=no?"transparent":"rgba(10,22,16,0.65)";footer.style.color=no?"#21392e":"#fff";
      text.style.color=no?"#21392e":"#fff";text.textContent=area.value;
      save.disabled=state.pending||!state.blob;reset.disabled=state.pending;
    }
    details.ontoggle=()=>{if(details.open){draw();readPreview(api).then(draw).catch(()=>{notice.textContent="Fond enregistré non vérifié. Réessaie d’ouvrir l’aperçu.";});}};
    select.onchange=draw;area.addEventListener("input",()=>{if(details.open)draw();});
    file.onchange=async()=>{
      if(state.pending)return;
      const selected=file.files[0];if(!selected)return;
      state.pending=true;select.disabled=file.disabled=true;notice.textContent="Préparation de l’image…";draw();
      try{const blob=await prepareImage(selected);const bytes=new Uint8Array(await blob.arrayBuffer());let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));state.blob=blob;state.previewUrl="data:image/jpeg;base64,"+btoa(binary);select.value="custom";notice.textContent="Image prête pour ce mail.";}
      catch(e){notice.textContent=e.message||"Image inaccessible.";file.value="";}
      finally{state.pending=false;select.disabled=file.disabled=false;draw();}
    };
    async function persist(resetting){
      if(state.pending||(!resetting&&!state.blob))return;
      state.pending=true;select.disabled=file.disabled=true;draw();
      notice.textContent="Enregistrement…";
      try {
        const result=await checkedFetch(api+"/api/admin/gmail/theme"+(resetting?"?reset=1":""),{method:"POST",...(resetting?{}:{headers:{"Content-Type":"image/jpeg"},body:state.blob})});
        previewRevision++;savedPreview=previewUrl(result.background);
        previewPromise=Promise.resolve(savedPreview);select.value="default";
        notice.textContent=resetting?"Fond du site rétabli.":"Nouveau fond habituel enregistré.";
      } catch(e){notice.textContent=e.message||"Enregistrement impossible.";}
      finally{state.pending=false;select.disabled=file.disabled=false;draw();}
    }
    save.onclick=()=>persist(false);reset.onclick=()=>persist(true);save.disabled=true;
  }

  window.baletiSendGmail = async (button, api) => {
    const panel = button.closest(".reply-panel");
    const status = panel?.querySelector("[data-gmail-status]");
    const input = panel?.querySelector("[data-gmail-attachments]");
    const textarea = panel?.querySelector("textarea");
    if (!status || !input || !textarea || busy) return;
    const to = button.dataset.to;
    const body = textarea.value;
    const files = Array.from(input.files || []);
    const total = files.reduce((sum,file)=>sum+file.size,0);
    const linked = total > DIRECT_MAX;
    if (!body.trim() || body.length > 30000) {
      status.textContent = "Écris une réponse (30 000 caractères maximum).";
      return;
    }
    if (files.length > 5 || files.some(file => !file.size) || total > TOTAL_MAX) {
      status.textContent = "Maximum 5 pièces jointes non vides et 50 Mio au total.";
      return;
    }
    const state=appearanceStates.get(panel);
    if(state?.pending){status.textContent="Attends la fin de la préparation de l’image.";return;}
    const chosen=panel.querySelector("[data-gmail-theme]")?.value;
    const theme=["default","custom","none"].includes(chosen)?chosen:"default";
    if(theme==="custom"&&!state?.blob){status.textContent="Choisis une image ou le fond habituel.";return;}
    busy = true;
    button.disabled = true;
    textarea.disabled = true;
    input.disabled = true;
    const originalLabel = button.textContent;
    let attempted = false;
    try {
      button.textContent = "Envoi…";
      const form = new FormData();
      form.append("to", to);
      form.append("body", body);
      form.append("theme",theme);
      if(theme==="custom")form.append("background",state.blob,"baleti-fond.jpg");
      if (linked) {
        status.textContent = "Préparation des fichiers volumineux…";
        // Per-file checksum computed on the device; files are then streamed
        // one at a time rather than bundled into a 50 MiB Worker multipart.
        const metadata = [];
        for (const file of files) {
          const checksum = await crypto.subtle.digest("SHA-1", await file.arrayBuffer());
          const sha1 = [...new Uint8Array(checksum)].map(v=>v.toString(16).padStart(2,"0")).join("");
          metadata.push({name:file.name,size:file.size,sha1});
        }
        const prepared = await checkedFetch(api+"/api/admin/gmail/prepare",{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:metadata})
        });
        if (typeof prepared.batch !== "string" || prepared.files?.length !== files.length ||
            prepared.files.some(f=>typeof f.id !== "string")) throw Error("Préparation B2 invalide.");
        for (let i=0;i<files.length;i++) {
          status.textContent = "Transfert privé "+(i+1)+"/"+files.length+"…";
          const params = new URLSearchParams({batch:prepared.batch,file:prepared.files[i].id});
          await checkedFetch(api+"/api/admin/gmail/upload?"+params.toString(),{
            method:"POST",headers:{"Content-Type":"application/octet-stream"},body:files[i]
          });
        }
        form.append("batch",prepared.batch);
      } else {
        files.forEach(file=>form.append("attachments",file));
      }
      status.textContent = "Vérification du compte Balèti et envoi en cours…";
      attempted = true;
      const response = await fetch(api + "/api/admin/gmail/send", {
        method:"POST",credentials:"include",body:form,cache:"no-store",redirect:"error"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true ||
          result.sender !== SENDER || typeof result.messageId !== "string" || !result.messageId) {
        status.textContent = result?.ok === false && typeof result.error === "string"
          ? result.error
          : "Envoi non confirmé. Vérifie les messages envoyés avant de réessayer.";
        return;
      }
      status.textContent = "✓ Mail envoyé depuis " + SENDER + "." +
        (linked ? " Liens privés valables 7 jours." : "");
      input.value = "";
    } catch (error) {
      status.textContent = attempted
        ? "Envoi non confirmé. Vérifie les messages envoyés avant de réessayer."
        : (error?.message || "Préparation impossible.") + " Aucun mail n’a été envoyé.";
    } finally {
      button.disabled = false;
      textarea.disabled = false;
      input.disabled = false;
      button.textContent = originalLabel;
      busy = false;
    }
  };
})();
