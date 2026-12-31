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

  function mailOptions(panel) {
    const input=panel.querySelector("[data-gmail-attachments]"),area=panel.querySelector("textarea"),
      files=Array.from(input.files||[]),total=files.reduce((sum,f)=>sum+f.size,0),body=area.value;
    if(!body.trim()||body.length>30000)throw Error("Écris une réponse (30 000 caractères maximum).");
    if(files.length>5||files.some(f=>!f.size)||total>TOTAL_MAX)throw Error("Maximum 5 pièces jointes non vides et 50 Mio au total.");
    const state=appearanceStates.get(panel);
    if(state?.pending)throw Error("Attends la fin de la préparation de l’image.");
    const chosen=panel.querySelector("[data-gmail-theme]")?.value;
    const theme=["default","custom","none"].includes(chosen)?chosen:"default";
    if(theme==="custom"&&!state?.blob)throw Error("Choisis une image ou le fond habituel.");
    return {input,area,files,total,body,theme,background:state?.blob};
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
    const label=button.textContent;
    try{
      button.textContent="Envoi…";
      const r=await sendOne(api,{...options,to:button.dataset.to},s=>status.textContent=s);
      if(!r.ok){status.textContent=r.error;return;}
      status.textContent="✓ Mail envoyé depuis "+SENDER+"."+(options.total>DIRECT_MAX?" Liens privés valables 7 jours.":"")+(r.historyRecorded?"":" Historique non confirmé : ne renvoie pas le message.");
      options.input.value="";
    }finally{
      button.disabled=options.area.disabled=options.input.disabled=false;button.textContent=label;busy=false;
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

  window.baletiOpenComposer=function(api,presets=[],onSent=()=>{},directory=[]){
    if(busy)return;
    const old=document.getElementById("baletiComposer");if(old?.open)return;if(old)old.remove();
    const names=new Map(),initial=[];
    for(const p of [...presets,...directory]){const email=String(p.email||"").trim().toLowerCase();if(email&&!names.has(email))names.set(email,String(p.name||""));}
    for(const p of presets){const email=String(p.email||"").trim().toLowerCase();if(email&&!initial.includes(email))initial.push(email);}
    const dialog=document.createElement("dialog");dialog.id="baletiComposer";dialog.className="ba-dialog";dialog.setAttribute("aria-labelledby","baletiComposerTitle");
    dialog.style.cssText="box-sizing:border-box;width:min(760px,94vw);max-height:90vh;overflow:auto;background:#f4f0e7;color:#17130d;border:1px solid #62594c;padding:20px;box-shadow:0 12px 40px #0004";
    dialog.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h2 id="baletiComposerTitle" style="margin:0;font:28px Georgia,serif">Nouveau message</h2><button type="button" data-compose-close aria-label="Fermer">×</button></div>'+
      '<label style="display:block;margin:12px 0">Destinataires<textarea data-compose-to rows="2" placeholder="adresse@example.fr" style="box-sizing:border-box;width:100%;margin-top:5px;font:16px Arial"></textarea></label>'+
      '<small data-compose-count role="status"></small><label style="display:block;margin:10px 0">Objet<input data-compose-subject maxlength="150" style="box-sizing:border-box;width:100%;font:16px Arial" value="Balèti Sauvage Montpellier"></label>'+
      '<small>Chaque destinataire reçoit son propre mail. Le texte {prénom} est remplacé par le prénom connu, sinon laissé vide.</small>'+
      window.baletiReplyBox("","compose","", "", true)+
      '<div data-compose-results aria-live="polite"></div><button type="button" data-compose-save hidden>Ajouter les adresses envoyées aux contacts (sans inscription)</button>';
    document.body.append(dialog);
    const panel=dialog.querySelector(".reply-panel"),to=dialog.querySelector("[data-compose-to]"),subject=dialog.querySelector("[data-compose-subject]"),
      send=panel.querySelector('[data-channel="gmail"]'),status=panel.querySelector("[data-gmail-status]"),close=dialog.querySelector("[data-compose-close]"),count=dialog.querySelector("[data-compose-count]"),results=dialog.querySelector("[data-compose-results]"),save=dialog.querySelector("[data-compose-save]");
    wireAppearance(panel,api);send.style.cssText="background:#24543f;color:white;border:1px solid #24543f;padding:12px 18px;font-weight:bold";
    to.value=initial.join("\n");
    function refreshCount(){try{const n=recipients(to.value).length;count.textContent=n+" destinataire(s) · 25 maximum";send.disabled=busy;}catch(e){count.textContent=to.value.trim()?e.message:"25 destinataires maximum";send.disabled=true;}}
    to.addEventListener("input",refreshCount);refreshCount();
    close.onclick=()=>{if(!busy)dialog.close();};dialog.addEventListener("cancel",e=>{if(busy)e.preventDefault();});
    dialog.addEventListener("close",()=>dialog.remove());
    let savedRecipients=[];
    save.onclick=async()=>{
      save.disabled=true;let done=0;
      try{for(const email of savedRecipients){await checkedFetch(api+"/api/admin/gmail/contact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,prenom:names.get(email)||""})});done++;}
        save.textContent=done+" adresse(s) enregistrée(s) sans inscription.";
      }catch(e){save.textContent=done+" ajout(s). "+e.message;save.disabled=false;}
    };
    send.onclick=async()=>{
      if(busy)return;
      let list,options;
      try{list=recipients(to.value);options=mailOptions(panel);if(!subject.value.trim()||subject.value.length>150||/[\r\n]/.test(subject.value))throw Error("Indique un objet valide (150 caractères maximum).");}
      catch(e){status.textContent=e.message;return;}
      // Freeze the composer during the operation, including optional appearance.
      busy=true;const controls=[...dialog.querySelectorAll("button,input,textarea,select")],previous=controls.map(c=>c.disabled);controls.forEach(c=>c.disabled=true);
      const label=send.textContent;send.textContent="Envoi…";results.replaceChildren();save.hidden=true;savedRecipients=[];
      try{
        const outcomes=await sendGroup(api,{...options,subject:subject.value.trim()},list,names,(i,n,email,step)=>status.textContent=i+"/"+n+" — "+email+" : "+step);
        const sent=outcomes.filter(r=>r.ok),unknown=outcomes.filter(r=>r.uncertain),failed=outcomes.filter(r=>!r.ok&&!r.uncertain);
        savedRecipients=sent.map(r=>r.to);
        status.textContent=sent.length+" sur "+list.length+" envoi(s) confirmé(s)."+(unknown.length?" Envoi incertain : vérifie Gmail ou l’historique avant toute nouvelle tentative.":"");
        for(const r of outcomes){
          const line=document.createElement("p");line.style.cssText="margin:5px 0;font-size:13px;overflow-wrap:anywhere";
          line.textContent=r.to+" — "+(r.ok?(r.historyRecorded?"Envoyé":"Envoyé (historique non confirmé)"):r.error);results.append(line);
        }
        for(const address of list.slice(outcomes.length)){const line=document.createElement("p");line.textContent=address+" — Non tenté";results.append(line);}
        // Never leave confirmed or uncertain recipients selected for an accidental duplicate.
        const excluded=new Set([...sent,...unknown].map(r=>r.to));to.value=list.filter(email=>!excluded.has(email)).join("\n");
        if(sent.length===list.length)options.input.value="";
        if(savedRecipients.length){save.hidden=false;save.textContent="Ajouter les adresses envoyées aux contacts (sans inscription)";save.disabled=false;}
        try{onSent();}catch{}
      }finally{
        controls.forEach((c,i)=>c.disabled=previous[i]);busy=false;send.textContent=label;refreshCount();
      }
    };
    dialog.showModal();to.focus();
  };
})();
