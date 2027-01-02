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

  window.baletiReplyBox = function (name, email, phone, extra = "", compose = false) {
    if (!email && !phone && !extra) return "";
    return (
      '<section class="reply-panel">' + (compose?'':'<h4>Correspondance</h4>') +
      extra +
      (email || phone
        ? '<label>'+(compose?'Message':'Votre réponse')+'<textarea aria-label="'+(compose?'Message':'Votre réponse')+'">' +
          window.baletiEscape(
            compose ? "Bonjour {prénom},\n\n\nBalèti Sauvage Montpellier" : "Bonjour" +
              (name ? " " + name : "") +
              ",\n\n\nBalèti Sauvage Montpellier",
          ) +
          '</textarea></label>' +
          (email
            ? (compose ? '' : '<p style="font-size:.9em;margin:8px 0"><strong>À : </strong>' + window.baletiEscape(email) + '</p>') +
              (compose?'':'<label>Objet<input data-gmail-subject maxlength="150" value="Balèti Sauvage Montpellier" style="box-sizing:border-box;width:100%;font:inherit"></label>') +
              '<label>Pièces jointes Gmail (facultatif, 50 Mio au total)<input type="file" multiple data-gmail-attachments aria-label="Pièces jointes Gmail" /></label>' +
              '<small>Au-delà de 20 Mio, les fichiers sont accessibles à toute personne possédant le lien pendant 7 jours.</small>' +
              '<label>Format du courriel<select data-gmail-theme style="display:block;width:100%;max-width:100%;min-height:44px;font:inherit"><option value="plain" selected>Texte simple (sans logo ni lien ajouté)</option><option value="light">Graphique sobre (sans lien automatique)</option><option value="default">Modèle graphique habituel</option><option value="site">Photo du site en fond (image intégrée)</option><option value="banner">Photo du site en bandeau (compatibilité)</option><option value="custom">Autre image privée</option><option value="none">Sans image de fond (avec logo)</option></select></label>' +
              '<details data-gmail-appearance style="margin:8px 0"><summary style="cursor:pointer">Aperçu du courriel · options du modèle graphique</summary>' +
              '<div style="padding:8px 0"><div data-gmail-graphics hidden><label>Choisir une image (facultatif)<input type="file" data-gmail-background accept="image/jpeg,image/png,image/webp" /></label>' +
              '<div class="actions"><button type="button" data-gmail-save-theme>Utiliser comme fond habituel</button><button type="button" data-gmail-reset-theme>Rétablir le fond du site</button></div>' +
              '<small data-gmail-theme-status role="status" aria-live="polite"></small>' +
              '<div data-gmail-preview style="box-sizing:border-box;background-color:#34463b;background-size:cover;background-position:center;border-radius:12px;padding:24px 12px 26px;text-align:center;max-width:640px;margin:10px auto">' +
              '<img data-gmail-preview-logo src="' + SITE + 'assets/icon-180.png" alt="Balèti Sauvage" loading="lazy" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:50%;margin:0 auto 22px">' +
              '<img data-gmail-preview-banner hidden src="' + SITE + 'assets/site-bg.jpg" alt="Les danseurs du Balèti Sauvage" loading="lazy" width="500" style="width:84%;max-width:500px;height:auto;margin:0 auto 18px;border-radius:8px">' +
              '<div data-gmail-preview-text style="box-sizing:border-box;width:84%;max-width:500px;margin:0 auto;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #e8dfc9;border-radius:10px;padding:24px 20px;font:17px/1.65 Georgia,Times New Roman,serif"></div>' +
              '<p style="margin:22px 0 0;padding:0;text-align:center"><a data-gmail-preview-link href="' + SITE + '" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:rgba(10,22,16,0.65);border-radius:16px;padding:6px 12px;color:#fff;font:14px/1.5 Georgia,Times New Roman,serif;text-decoration:underline">Balèti Sauvage Montpellier</a></p></div>' +
              '<small data-gmail-light-note hidden>Le modèle sobre place ton texte avant les images, sans fond graphique ni lien automatique vers le site.</small>' +
              '<small>Le logo et les photos sont intégrés au courriel (CID), sans téléchargement externe. Certaines messageries peuvent masquer le fond ou présenter ces images comme pièces jointes : le texte reste lisible.</small></div>' +
              '<div data-gmail-preview-plain style="white-space:pre-wrap;overflow-wrap:anywhere;background:#fffdf7;color:#21392e;border:1px solid #e8dfc9;border-radius:6px;padding:14px;font:16px/1.6 system-ui,sans-serif"></div><small data-gmail-plain-note>Le texte est envoyé tel quel, sans image ni lien ajouté vers le site. Les fichiers restent disponibles en pièce jointe ou par lien de téléchargement selon leur taille.</small></div></details>'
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
            ? '<small>Expéditeur : Balèti Sauvage Montpellier (baletisauvage@gmail.com).</small><small data-gmail-status role="status" aria-live="polite"></small>'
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
    const graphics=panel.querySelector("[data-gmail-graphics]"),plainPreview=panel.querySelector("[data-gmail-preview-plain]"),plainNote=panel.querySelector("[data-gmail-plain-note]");
    const state={blob:null,previewUrl:null,pending:false};appearanceStates.set(panel,state);
    function draw(){
      const plain=select.value==="plain",light=select.value==="light",banner=select.value==="banner"||light,no=plain||select.value==="none"||banner,custom=select.value==="custom";
      if(graphics)graphics.hidden=plain;
      if(plainPreview){plainPreview.hidden=!plain;plainPreview.textContent=area.value;}
      if(plainNote)plainNote.hidden=!plain;
      const url=no?null:custom?state.previewUrl:select.value==="site"?SITE+"assets/site-bg.jpg":(savedPreview||SITE+"assets/site-bg.jpg");
      const bannerImage=panel.querySelector("[data-gmail-preview-banner]"),logo=panel.querySelector("[data-gmail-preview-logo]"),lightNote=panel.querySelector("[data-gmail-light-note]");
      if(lightNote)lightNote.hidden=!light;
      if(bannerImage){bannerImage.hidden=!banner;bannerImage.style.display=banner?"block":"none";bannerImage.style.width=light?"100%":"84%";bannerImage.style.margin=light?"0":"0 auto 18px";}
      if(logo){logo.style.order=light?"-1":"";logo.style.margin=light?"18px 0 12px":"0 auto 22px";}
      preview.style.display=light?"flex":"";
      preview.style.flexDirection=light?"column":"";
      preview.style.alignItems=light?"flex-start":"";
      preview.style.padding=light?"16px":"24px 12px 26px";
      text.style.order=light?"-2":"";
      text.style.width=light?"100%":"84%";
      text.style.margin=light?"0":"0 auto";
      text.style.padding=light?"0":"24px 20px";
      text.style.border=light?"0":"1px solid #e8dfc9";
      text.style.font=light?"16px/1.6 Arial,sans-serif":"17px/1.65 Georgia,Times New Roman,serif";
      footer.hidden=light;
      if(footer.parentElement)footer.parentElement.hidden=light;
      preview.style.backgroundImage=url?'url("'+url+'")':"none";
      preview.style.backgroundColor=light?"#fff":no?"#e9e2d0":"#34463b";
      text.style.backgroundColor=light?"#fff":no?"#f8f5eb":"rgba(10,22,16,0.58)";
      footer.style.backgroundColor=no?"transparent":"rgba(10,22,16,0.65)";footer.style.color=no?"#21392e":"#fff";
      text.style.color=no?"#21392e":"#fff";text.textContent=area.value;
      save.disabled=plain||state.pending||!state.blob;reset.disabled=plain||state.pending;file.disabled=plain||state.pending;
    }
    function refreshPreview(){draw();if(details.open&&select.value==="default")readPreview(api).then(draw).catch(()=>{notice.textContent="Fond enregistré non vérifié. Réessaie d’ouvrir l’aperçu.";});}
    details.ontoggle=()=>{if(details.open)refreshPreview();};
    select.onchange=refreshPreview;area.addEventListener("input",()=>{if(details.open)draw();});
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
    save.onclick=()=>persist(false);reset.onclick=()=>persist(true);draw();
  }

  function mailOptions(panel) {
    const input=panel.querySelector("[data-gmail-attachments]"),area=panel.querySelector("textarea"),
      files=Array.from(input.files||[]),total=files.reduce((sum,f)=>sum+f.size,0),body=area.value;
    if(!body.trim()||body.length>30000)throw Error("Écris une réponse (30 000 caractères maximum).");
    if(files.length>5||files.some(f=>!f.size)||total>TOTAL_MAX)throw Error("Maximum 5 pièces jointes non vides et 50 Mio au total.");
    const state=appearanceStates.get(panel);
    if(state?.pending)throw Error("Attends la fin de la préparation de l’image.");
    const chosen=panel.querySelector("[data-gmail-theme]")?.value;
    const theme=["plain","light","default","site","banner","custom","none"].includes(chosen)?chosen:"default";
    if(theme==="custom"&&!state?.blob)throw Error("Choisis une image ou le fond habituel.");
    const subjectInput=panel.querySelector("[data-gmail-subject]");
    const subject=typeof subjectInput?.value==="string"?subjectInput.value.trim():undefined;
    if(subject!==undefined&&(!subject||subject.length>150||/[\x00-\x1f\x7f]/.test(subject)))throw Error("Indique un objet valide (150 caractères maximum).");
    return {input,area,files,total,body,theme,background:state?.blob,subject,subjectInput:subject!==undefined?subjectInput:null};
  }
  async function sendOne(api,m,progress) {
    const {to,body,subject,files,total,theme,background}=m;
    const linked=total>DIRECT_MAX;
    let attempted=false;
    try {
      const form=new FormData();
      form.append("to",to);form.append("body",body);form.append("theme",theme);
      if(subject)form.append("subject",subject);
      if(typeof crypto!=="undefined"&&typeof crypto.randomUUID==="function")form.append("attempt",crypto.randomUUID());
      if(theme==="custom")form.append("background",background,"baleti-fond.jpg");
      if(linked) {
        progress("Préparation des fichiers volumineux…");
        const metadata=[];
        for(const file of files) {
          const checksum=await crypto.subtle.digest("SHA-1",await file.arrayBuffer());
          const sha1=[...new Uint8Array(checksum)].map(v=>v.toString(16).padStart(2,"0")).join("");
          metadata.push({name:file.name,size:file.size,sha1});
        }
        const prepared=await checkedFetch(api+"/api/admin/gmail/prepare",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:metadata})});
        if(typeof prepared.batch!=="string"||prepared.files?.length!==files.length||prepared.files.some(f=>typeof f.id!=="string"))throw Error("Préparation B2 invalide.");
        for(let i=0;i<files.length;i++){
          progress("Transfert privé "+(i+1)+"/"+files.length+"…");
          const params=new URLSearchParams({batch:prepared.batch,file:prepared.files[i].id});
          await checkedFetch(api+"/api/admin/gmail/upload?"+params.toString(),{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:files[i]});
        }
        form.append("batch",prepared.batch);
      }else files.forEach(f=>form.append("attachments",f));
      progress("Vérification du compte Balèti et envoi en cours…");
      attempted=true;
      const response=await fetch(api+"/api/admin/gmail/send",{method:"POST",credentials:"include",body:form,cache:"no-store",redirect:"error"});
      const result=await response.json();
      if(!response.ok||result?.ok!==true||result.sender!==SENDER||typeof result.messageId!=="string"||!result.messageId)
        return {ok:false,uncertain:result?.ok!==false||result.uncertain===true,error:result?.ok===false&&typeof result.error==="string"?result.error:"Envoi non confirmé. Vérifie les messages envoyés avant de réessayer."};
      return {ok:true,historyRecorded:result.historyRecorded!==false};
    }catch(error){
      return {ok:false,uncertain:attempted,error:attempted?"Envoi non confirmé. Vérifie les messages envoyés avant de réessayer.":(error?.message||"Préparation impossible.")+" Aucun mail n’a été envoyé."};
    }
  }
  window.baletiSendGmail = async (button,api) => {
    const panel=button.closest(".reply-panel"),status=panel?.querySelector("[data-gmail-status]");
    if(!status||busy)return;
    let options;
    try{options=mailOptions(panel);}catch(e){status.textContent=e.message;return;}
    busy=true;button.disabled=options.area.disabled=options.input.disabled=true;
    if(options.subjectInput)options.subjectInput.disabled=true;
    const label=button.textContent;
    try{
      button.textContent="Envoi…";
      const r=await sendOne(api,{...options,to:button.dataset.to},s=>status.textContent=s);
      if(!r.ok){status.textContent=r.error;return;}
      status.textContent="✓ Mail envoyé depuis "+SENDER+"."+(options.total>DIRECT_MAX?" Liens privés valables 7 jours.":"")+(r.historyRecorded?"":" Historique non confirmé : ne renvoie pas le message.");
      options.input.value="";
    }finally{
      button.disabled=options.area.disabled=options.input.disabled=false;if(options.subjectInput)options.subjectInput.disabled=false;button.textContent=label;busy=false;
    }
  };

  const MAX_RECIPIENTS=25;
  function recipients(value) {
    const list=[...new Set(String(value||"").trim().split(/[;,\s]+/).filter(Boolean).map(v=>v.toLowerCase()))];
    if(!list.length)throw Error("Indique au moins une adresse e-mail.");
    if(list.length>MAX_RECIPIENTS)throw Error("25 destinataires maximum par envoi groupé.");
    for(const email of list){
      const parts=email.split("@");
      if(email.length>254||parts.length!==2||parts[0].length>64||
        !/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/.test(parts[0])||
        !/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(parts[1]))throw Error("Adresse invalide : "+email);
    }
    return list;
  }
  function personalBody(body,name) {
    return body.replaceAll("{prénom}",String(name||"").trim().slice(0,60)).replace(/Bonjour +,/g,"Bonjour,");
  }
  async function sendGroup(api,options,list,names,progress) {
    const outcomes=[];
    for(const to of list){
      const index=outcomes.length+1;
      const body=personalBody(options.body,names.get(to));
      const result=await sendOne(api,{...options,to,body},s=>progress(index,list.length,to,s));
      outcomes.push({to,...result});
      if(!result.ok||result.historyRecorded===false)break; // Never retry an uncertain or refused message automatically.
    }
    return outcomes;
  }
  // Stable author keys: verified coordinate strings, not just a shared first name.
  window.baletiInboxGroups=function(messages,mode="priority",filter="all",query=""){
    const norm=v=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
    const search=norm(query).trim(),name=m=>String(m.prenom||"Visiteur");
    const when=m=>{const s=String(m.date_creation||"").replace(" ","T");const t=Date.parse(s&&(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)?s:s+"Z"));return Number.isFinite(t)?t:0;};
    const recent=(a,b)=>when(b)-when(a)||Number(b.id)-Number(a.id);
    const alpha=(a,b)=>name(a).localeCompare(name(b),"fr",{sensitivity:"base"});
    const rows=messages.filter(m=>(filter==="all"||filter==="new"&&!Number(m.lu)||filter==="pending"&&!Number(m.treated)||filter==="done"&&!!Number(m.treated))&&
      (!search||[m.prenom,m.contact,m.message,m.attachment_name].some(v=>norm(v).includes(search))));
    if(mode==="priority"){
      const groups=[{key:"priority:new",label:"Nouveaux messages",rows:[]},{key:"priority:pending",label:"Messages lus à traiter",rows:[]},{key:"priority:done",label:"Messages traités",rows:[]}];
      for(const m of rows.sort(recent))groups[!Number(m.lu)?0:!Number(m.treated)?1:2].rows.push(m);
      return groups.filter(g=>g.rows.length);
    }
    if(mode==="author"){
      const map=new Map();
      for(const m of rows.sort(recent)){
        const c=window.baletiReplyCoords(m.contact),raw=String(m.contact||"").trim().toLowerCase();
        const key="author:"+(c.email||c.phone||raw||"message-"+m.id);
        if(!map.has(key))map.set(key,{key,label:name(m)+(c.email?" · "+c.email:c.phone?" · "+c.phone:""),rows:[]});
        map.get(key).rows.push(m);
      }
      return [...map.values()].sort((a,b)=>a.label.localeCompare(b.label,"fr",{sensitivity:"base"}));
    }
    rows.sort(mode==="oldest"?(a,b)=>recent(b,a):mode==="name-asc"?(a,b)=>alpha(a,b)||recent(a,b):mode==="name-desc"?(a,b)=>alpha(b,a)||recent(a,b):recent);
    return rows.length?[{key:"flat",label:"",rows}]:[];
  };
  window.baletiRecipientList=recipients;
  window.baletiPersonalBody=personalBody;
  window.baletiSendGroup=sendGroup;

  // One validated mailbox per row, with a personal salutation.
  function singleAddress(value) {
    const raw=String(value||"").trim();
    if(/[;,\s]/.test(raw))throw Error("Une seule adresse par ligne.");
    const list=recipients(raw);
    if(list.length!==1)throw Error("Une seule adresse par ligne.");
    return list[0];
  }
  function recipientRows(rows) {
    const entries=new Map();let duplicates=0;
    for(const row of rows){
      const name=String(row.name||"").trim().slice(0,60),raw=String(row.email||"").trim();
      if(!raw&&!name)continue;
      if(!raw)throw Error("Renseigne l’adresse e-mail de "+name+".");
      const email=singleAddress(raw);
      if(entries.has(email)){
        duplicates++;
        // Preserve the first non-empty name; conflicting non-empty names
        // are ambiguous and cannot silently personalize the wrong person.
        const previous=entries.get(email);
        if(previous&&name&&previous!==name)throw Error("Deux prénoms différents pour "+email+".");
        if(!previous&&name)entries.set(email,name);
      }else entries.set(email,name);
    }
    if(!entries.size)throw Error("Indique au moins une adresse e-mail.");
    if(entries.size>MAX_RECIPIENTS)throw Error("25 destinataires maximum par envoi groupé.");
    return {list:[...entries.keys()],names:entries,duplicates};
  }
  function recipientDirectory(presets,directory){
    const map=new Map();
    for(const person of [...presets,...directory]){
      try{
        const email=singleAddress(String(person.email||"").trim()),name=String(person.name||"").trim().slice(0,60);
        if(!map.has(email)||!map.get(email))map.set(email,name);
      }catch{}
    }
    return map;
  }
  const normalized=v=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
  function findRecipients(directory,query,excluded=new Set()){
    const q=normalized(query);
    if(!q)return [];
    return [...directory].filter(([email,name])=>!excluded.has(email)&&(normalized(email).includes(q)||normalized(name).includes(q))).slice(0,6).map(([email,name])=>({email,name}));
  }
  function pastedRecipients(value,existing){
    const list=recipients(value),used=new Set();
    for(const row of existing){try{used.add(singleAddress(row.email));}catch{}}
    const additions=list.filter(email=>!used.has(email));
    if(used.size+additions.length>MAX_RECIPIENTS)throw Error("25 destinataires maximum par envoi groupé.");
    return additions;
  }
  function checklistContacts(directory,query=""){
    const q=normalized(query);
    return [...directory].filter(([email,name])=>!q||normalized(email).includes(q)||normalized(name).includes(q))
      .sort(([a,x],[b,y])=>(x||a).localeCompare(y||b,"fr",{sensitivity:"base"})||a.localeCompare(b))
      .map(([email,name])=>({email,name}));
  }
  function changeContactSelection(rows,emails,checked,directory){
    const wanted=new Set(emails.filter(email=>directory.has(email)));
    const emailOf=r=>{try{return singleAddress(r.email);}catch{return "";}};
    // Keep typed names, including manual corrections, and unfinished addresses.
    // A blank placeholder takes no slot.
    const existing=rows.filter(r=>String(r.email||"").trim()||String(r.name||"").trim());
    if(!checked)return existing.filter(r=>!wanted.has(emailOf(r)));
    const used=new Set(existing.map(emailOf).filter(Boolean));
    const additions=[...wanted].filter(email=>!used.has(email));
    if(existing.length+additions.length>MAX_RECIPIENTS)throw Error("25 destinataires maximum. Affine ta recherche ou décoche des contacts.");
    return [...existing,...additions.map(email=>({email,name:directory.get(email)||""}))];
  }
  window.baletiChecklistContacts=checklistContacts;
  window.baletiChangeContactSelection=changeContactSelection;
  window.baletiRecipientRows=recipientRows;
  window.baletiRecipientDirectory=recipientDirectory;
  window.baletiFindRecipients=findRecipients;
  window.baletiPastedRecipients=pastedRecipients;

  window.baletiOpenComposer=function(api,presets=[],onSent=()=>{},directory=[]){
    if(busy)return;
    const old=document.getElementById("baletiComposer");if(old?.open)return;if(old)old.remove();
    const known=recipientDirectory(presets,directory),initial=[];
    for(const p of presets){const email=String(p.email||"").trim().toLowerCase();if(email&&!initial.includes(email))initial.push(email);}
    const initialError=initial.length>MAX_RECIPIENTS?"Plus de 25 destinataires sélectionnés : retire les adresses en trop avant d’envoyer.":"";
    const dialog=document.createElement("dialog");dialog.id="baletiComposer";dialog.className="ba-dialog";dialog.setAttribute("aria-labelledby","baletiComposerTitle");
    dialog.style.cssText="box-sizing:border-box;width:min(760px,94vw);max-height:90vh;overflow:auto;background:#f4f0e7;color:#17130d;border:1px solid #62594c;padding:20px;box-shadow:0 12px 40px #0004";
    dialog.innerHTML='<style>'+
      '#baletiComposer .recipient-entry{border:1px solid #d6cec0;border-radius:8px;background:#fffdf7;margin:6px 0;padding:8px}'+
      '#baletiComposer .recipient-fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr) 40px;gap:8px;align-items:end}'+
      '#baletiComposer .recipient-fields label{min-width:0;font:13px Arial,sans-serif;color:#51493c;margin:0}'+
      '#baletiComposer .recipient-fields input{display:block;box-sizing:border-box;width:100%;min-width:0;height:40px;padding:8px;margin:4px 0 0;background:white;border:1px solid #b9b1a3;border-radius:5px;font:16px Arial,sans-serif;color:#17130d}'+
      '#baletiComposer [data-recipient-remove]{height:40px;width:40px;padding:0;min-height:40px;font-size:20px;line-height:1;border:1px solid #b9b1a3;border-radius:5px;color:#62594c;background:transparent}'+
      '#baletiComposer [data-recipient-add]{min-height:40px;border:1px solid #24543f;border-radius:5px;color:#24543f;background:transparent;padding:8px 12px;font:600 14px Arial,sans-serif}'+
      '#baletiComposer .recipient-suggestions{display:grid;gap:3px;margin:5px 0 0}#baletiComposer .recipient-suggestions[hidden]{display:none}'+
      '#baletiComposer .recipient-suggestions button{min-height:36px;text-align:left;background:#f4f0e7;border:1px solid #d6cec0;border-radius:4px;color:#21392e;font:14px Arial,sans-serif;padding:7px;overflow-wrap:anywhere}'+
      '#baletiComposer .recipient-help{display:block;font:13px/1.5 Arial,sans-serif;color:#62594c;margin:5px 0 10px}'+
      '#baletiComposer .contact-picker{border:1px solid #d6cec0;border-radius:8px;background:#fffdf7;padding:12px;margin:6px 0 10px}'+
      '#baletiComposer .contact-search{box-sizing:border-box;width:100%;padding:10px;font:16px Arial,sans-serif;background:#fff;border:1px solid #b9b1a3;border-radius:5px}'+
      '#baletiComposer .contact-checklist{max-height:232px;overflow:auto;overscroll-behavior:contain;border-top:1px solid #ded7c9;margin-top:8px}'+
      '#baletiComposer .contact-option{display:grid;grid-template-columns:24px minmax(0,1fr);align-items:center;gap:8px;margin:0;padding:9px 5px;border-bottom:1px solid #e8e1d4;cursor:pointer;font:14px Arial,sans-serif}'+
      '#baletiComposer .contact-option:has(input:checked){background:#e5eee7}#baletiComposer .contact-option input{appearance:auto;width:18px;height:18px;min-height:0;margin:0;accent-color:#24543f}'+
      '#baletiComposer .contact-option span{min-width:0;overflow-wrap:anywhere}#baletiComposer .contact-option small{display:block;font:12px/1.45 Arial,sans-serif;color:#62594c}'+
      '#baletiComposer .contact-tools{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;margin-top:8px}#baletiComposer .contact-tools button{min-height:34px;padding:5px 8px;font:13px Arial,sans-serif;background:transparent;border:1px solid #b9b1a3;color:#24543f;border-radius:4px}'+
      '#baletiComposer [data-recipient-details] summary{cursor:pointer;padding:9px 0;font:14px Arial,sans-serif;color:#24543f}'+

      '@media(max-width:520px){#baletiComposer .recipient-fields{grid-template-columns:minmax(0,1fr) 40px}#baletiComposer .recipient-fields label{grid-column:1}#baletiComposer [data-recipient-remove]{grid-column:2;grid-row:1/3;align-self:center}}'+
      '</style><div style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h2 id="baletiComposerTitle" style="margin:0;font:28px Georgia,serif">Nouveau message</h2><button type="button" data-compose-close aria-label="Fermer">×</button></div>'+
      '<section aria-label="Destinataires" style="margin:12px 0"><h3 style="margin:8px 0;font:18px Georgia,serif">Destinataires</h3>'+
      '<div class="contact-picker" data-contact-picker hidden><input type="search" class="contact-search" data-contact-search placeholder="Rechercher un contact…" aria-label="Rechercher un contact" autocomplete="off">'+
      '<div class="contact-tools"><button type="button" data-contact-check-visible>Cocher les contacts affichés</button><button type="button" data-contact-uncheck-visible>Décocher les contacts affichés</button><small data-contact-visible-count></small></div>'+
      '<div class="contact-checklist" data-contact-checklist role="group" aria-label="Contacts à sélectionner"></div><small data-contact-warning role="status"></small></div>'+
      '<p style="margin:6px 0;font-weight:600" data-compose-count role="status"></p>'+
      '<button type="button" data-recipient-add>＋ Ajouter une adresse</button>'+
      '<details data-recipient-details><summary data-recipient-summary>Modifier les destinataires</summary><div data-compose-recipients></div>'+
      '<small class="recipient-help">Modifie un prénom ou colle plusieurs adresses dans un champ e-mail.</small></details></section>'+
      '<label style="display:block;margin:10px 0">Objet<input data-compose-subject maxlength="150" style="box-sizing:border-box;width:100%;font:16px Arial" value="Balèti Sauvage Montpellier"></label>'+
      '<small>Chaque destinataire reçoit son propre mail. Le texte {prénom} utilise le prénom de chaque ligne ; sans prénom, « Bonjour, ».</small>'+
      window.baletiReplyBox("","compose","", "", true)+
      '<div data-compose-results aria-live="polite"></div><button type="button" data-compose-save hidden>Ajouter les adresses envoyées aux contacts (sans inscription)</button>';
    document.body.append(dialog);
    const panel=dialog.querySelector(".reply-panel"),rowsBox=dialog.querySelector("[data-compose-recipients]"),add=dialog.querySelector("[data-recipient-add]"),subject=dialog.querySelector("[data-compose-subject]"),
      send=panel.querySelector('[data-channel="gmail"]'),status=panel.querySelector("[data-gmail-status]"),close=dialog.querySelector("[data-compose-close]"),count=dialog.querySelector("[data-compose-count]"),results=dialog.querySelector("[data-compose-results]"),save=dialog.querySelector("[data-compose-save]");
    wireAppearance(panel,api);send.style.cssText="background:#24543f;color:white;border:1px solid #24543f;padding:12px 18px;font-weight:bold";
    let rows=[],pasteProblem="";
    const details=dialog.querySelector("[data-recipient-details]"),recipientSummary=dialog.querySelector("[data-recipient-summary]"),picker=dialog.querySelector("[data-contact-picker]"),search=dialog.querySelector("[data-contact-search]"),checklist=dialog.querySelector("[data-contact-checklist]"),checkVisible=dialog.querySelector("[data-contact-check-visible]"),uncheckVisible=dialog.querySelector("[data-contact-uncheck-visible]"),visibleCount=dialog.querySelector("[data-contact-visible-count]"),warning=dialog.querySelector("[data-contact-warning]");
    const values=()=>rows.map(row=>({name:row.name.value,email:row.email.value,preserveName:row.manual}));
    let shown=[],checks=new Map();
    function selectedEmails(){
      const selected=new Set();
      for(const row of values())try{selected.add(singleAddress(row.email));}catch{}
      return selected;
    }
    function syncChecklist(){
      const selected=selectedEmails();
      for(const [email,input] of checks){input.checked=selected.has(email);input.disabled=busy;}
      checkVisible.disabled=busy||!shown.some(p=>!selected.has(p.email));
      uncheckVisible.disabled=busy||!shown.some(p=>selected.has(p.email));
      visibleCount.textContent=shown.length+" contact(s)";
      recipientSummary.textContent=selected.size?"Modifier les destinataires ("+selected.size+")":"Saisir une adresse ou modifier un prénom";
    }
    function applySelection(emails,checked){
      if(busy)return;
      try{
        const entries=changeContactSelection(values(),emails,checked,known);
        pasteProblem="";warning.textContent="";replaceRows(entries);hideSuggestions();refreshCount();
      }catch(e){warning.textContent=e.message;syncChecklist();}
    }
    function renderChecklist(){
      shown=checklistContacts(known,search.value);checks=new Map();checklist.replaceChildren();warning.textContent="";
      if(!shown.length){const empty=document.createElement("p");empty.textContent="Aucun contact correspondant.";checklist.append(empty);}
      for(const person of shown){
        const label=document.createElement("label");label.className="contact-option";
        const input=document.createElement("input");input.type="checkbox";input.setAttribute("data-compose-contact","");input.setAttribute("aria-label",person.name?person.name+" — "+person.email:person.email);
        const description=document.createElement("span");
        const name=document.createElement("strong");name.textContent=person.name||person.email;description.append(name);
        if(person.name){const address=document.createElement("small");address.textContent=person.email;description.append(address);}
        label.append(input,description);checklist.append(label);checks.set(person.email,input);
        input.onchange=()=>applySelection([person.email],input.checked);
      }
      syncChecklist();
    }
    search.oninput=renderChecklist;
    checkVisible.onclick=()=>applySelection(shown.map(p=>p.email),true);
    uncheckVisible.onclick=()=>applySelection(shown.map(p=>p.email),false);
    function hideSuggestions(except=null){for(const row of rows)if(row!==except){row.suggestions.hidden=true;row.suggestions.replaceChildren();}}
    function refreshCount(){
      syncChecklist();
      add.disabled=busy||rows.filter(r=>r.email.value.trim()||r.name.value.trim()).length>=MAX_RECIPIENTS;
      if(pasteProblem){count.textContent=pasteProblem;send.disabled=true;return;}
      try{
        const r=recipientRows(values());
        count.textContent=r.list.length+" / 25 destinataire(s) sélectionné(s) · "+[...r.names.values()].filter(Boolean).length+" prénom(s) renseigné(s)"+(r.duplicates?" · "+r.duplicates+" doublon(s) ignoré(s)":"");
        send.disabled=busy;
      }catch(e){count.textContent=values().some(r=>r.email.trim()||r.name.trim())?e.message:"0 / 25 destinataire(s) sélectionné(s)";send.disabled=true;}
    }
    function appendRow(entry={},manual=false){
      const element=document.createElement("div");element.className="recipient-entry";element.setAttribute("data-recipient-row","");
      element.innerHTML='<div class="recipient-fields"><label>Prénom (facultatif)<input type="text" data-recipient-name maxlength="60" placeholder="Prénom" autocapitalize="words" autocomplete="off"></label>'+
        '<label>Adresse e-mail<input type="text" inputmode="email" data-recipient-email maxlength="254" placeholder="adresse@example.fr" autocomplete="off" spellcheck="false"></label>'+
        '<button type="button" data-recipient-remove aria-label="Retirer ce destinataire">×</button></div>'+
        '<div class="recipient-suggestions" role="group" aria-label="Contacts correspondants" hidden></div>';
      rowsBox.append(element);
      const row={element,name:element.querySelector("[data-recipient-name]"),email:element.querySelector("[data-recipient-email]"),remove:element.querySelector("[data-recipient-remove]"),suggestions:element.querySelector(".recipient-suggestions"),manual};
      row.email.value=entry.email||"";row.name.value=entry.name??known.get(row.email.value)??"";
      rows.push(row);
      function suggestions(query){
        hideSuggestions(row);row.suggestions.replaceChildren();
        const excluded=new Set(rows.filter(r=>r!==row).map(r=>r.email.value.trim().toLowerCase()));
        const matches=findRecipients(known,query,excluded).filter(p=>p.email!==row.email.value.trim().toLowerCase()||!row.name.value.trim());
        row.suggestions.hidden=!matches.length;
        for(const p of matches){
          const button=document.createElement("button");button.type="button";button.textContent=(p.name?p.name+" — ":"")+p.email;
          button.onclick=()=>{if(busy)return;row.email.value=p.email;row.name.value=p.name;row.manual=false;pasteProblem="";hideSuggestions();refreshCount();row.email.focus();};row.suggestions.append(button);
        }
      }
      row.name.addEventListener("input",()=>{row.manual=true;pasteProblem="";suggestions(row.name.value);refreshCount();});
      row.email.addEventListener("input",()=>{
        const email=row.email.value.trim().toLowerCase();
        pasteProblem="";
        if(!row.manual)row.name.value=known.get(email)||"";
        if(known.has(email))hideSuggestions();else suggestions(row.email.value);
        refreshCount();
      });
      element.addEventListener("focusout",e=>{if(!element.contains(e.relatedTarget))hideSuggestions();});
      row.email.addEventListener("paste",e=>{
        const text=e.clipboardData?.getData("text")||"";
        if(!/[,;\s]/.test(text.trim()))return;
        e.preventDefault();
        try{
          const additions=pastedRecipients(text,values());
          if(!additions.length){pasteProblem="";refreshCount();return;}
          if(rows.length+additions.length-(row.email.value.trim()?0:1)>MAX_RECIPIENTS)throw Error("25 destinataires maximum par envoi groupé.");
          if(!row.email.value.trim()){
            row.email.value=additions.shift();if(!row.manual)row.name.value=known.get(row.email.value)||"";
          }
          for(const email of additions)appendRow({email});
          pasteProblem="";hideSuggestions();refreshCount();
        }catch(error){pasteProblem=error.message+" — Corrige la liste avant d’envoyer.";refreshCount();}
      });
      row.remove.onclick=()=>{
        if(busy)return;pasteProblem="";rows=rows.filter(r=>r!==row);element.remove();
        if(!rows.length)appendRow();
        hideSuggestions();refreshCount();
      };
      return row;
    }
    function replaceRows(entries){
      rowsBox.replaceChildren();rows=[];
      if(!entries.length)appendRow();else for(const entry of entries)appendRow(entry,!!entry.preserveName);
    }
    add.onclick=()=>{if(!busy&&rows.filter(r=>r.email.value.trim()||r.name.value.trim()).length<MAX_RECIPIENTS){
      pasteProblem="";warning.textContent="";hideSuggestions();details.open=true;
      (rows.find(r=>!r.email.value.trim()&&!r.name.value.trim())||appendRow()).email.focus();refreshCount();
    }};
    replaceRows(initial.map(email=>({email,name:known.get(email)||""})));
    picker.hidden=!known.size;details.open=!known.size;
    if(known.size)renderChecklist();
    refreshCount();
    if(initialError)count.textContent=initialError;
    close.onclick=()=>{if(!busy)dialog.close();};dialog.addEventListener("cancel",e=>{if(busy)e.preventDefault();});
    dialog.addEventListener("close",()=>dialog.remove());
    let savedRecipients=[];
    save.onclick=async()=>{
      save.disabled=true;let done=0;
      try{for(const {email,name} of savedRecipients){await checkedFetch(api+"/api/admin/gmail/contact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,prenom:name})});done++;}
        save.textContent=done+" adresse(s) enregistrée(s) sans inscription.";
      }catch(e){save.textContent=done+" ajout(s). "+e.message;save.disabled=false;}
    };
    send.onclick=async()=>{
      if(busy||pasteProblem)return;
      let list,names,options;
      try{({list,names}=recipientRows(values()));options=mailOptions(panel);if(!subject.value.trim()||subject.value.length>150||/[\r\n]/.test(subject.value))throw Error("Indique un objet valide (150 caractères maximum).");}
      catch(e){status.textContent=e.message;return;}
      // Freeze the composer during the operation, including optional appearance.
      hideSuggestions();busy=true;const controls=[...dialog.querySelectorAll("button,input,textarea,select")],previous=controls.map(c=>c.disabled);controls.forEach(c=>c.disabled=true);
      const label=send.textContent;send.textContent="Envoi…";results.replaceChildren();save.hidden=true;savedRecipients=[];
      try{
        const outcomes=await sendGroup(api,{...options,subject:subject.value.trim()},list,names,(i,n,email,step)=>status.textContent=i+"/"+n+" — "+email+" : "+step);
        const sent=outcomes.filter(r=>r.ok),unknown=outcomes.filter(r=>r.uncertain),failed=outcomes.filter(r=>!r.ok&&!r.uncertain);
        savedRecipients=sent.map(r=>({email:r.to,name:names.get(r.to)||""}));
        status.textContent=sent.length+" sur "+list.length+" envoi(s) confirmé(s)."+(unknown.length?" Envoi incertain : vérifie Gmail ou l’historique avant toute nouvelle tentative.":"");
        for(const r of outcomes){
          const line=document.createElement("p");line.style.cssText="margin:5px 0;font-size:13px;overflow-wrap:anywhere";
          line.textContent=r.to+" — "+(r.ok?(r.historyRecorded?"Envoyé":"Envoyé (historique non confirmé)"):r.error);results.append(line);
        }
        for(const address of list.slice(outcomes.length)){const line=document.createElement("p");line.textContent=address+" — Non tenté";results.append(line);}
        // Never leave confirmed or uncertain recipients selected for an accidental duplicate.
        const excluded=new Set([...sent,...unknown].map(r=>r.to));replaceRows(list.filter(email=>!excluded.has(email)).map(email=>({email,name:names.get(email)||"",preserveName:true})));
        if(sent.length===list.length)options.input.value="";
        if(savedRecipients.length){save.hidden=false;save.textContent="Ajouter les adresses envoyées aux contacts (sans inscription)";save.disabled=false;}
        try{onSent();}catch{}
      }finally{
        controls.forEach((c,i)=>c.disabled=previous[i]);busy=false;send.textContent=label;refreshCount();
      }
    };
    dialog.showModal();if(known.size)search.focus();else rows[0].email.focus();
  };
})();
