/* Corbeille administrative des vidéos et documents. Aucune ressource média
   n'est chargée : seules les métadonnées sont demandées à l'ouverture. */
(() => {
  const panel=document.getElementById("panel-trash");
  if(!panel)return;
  const kind=panel.dataset.trashKind;
  const api="https://baleti-sauvage.baletisauvage.workers.dev";
  const list=document.getElementById("mediaTrashList"),status=document.getElementById("mediaTrashStatus"),
    prev=document.getElementById("mediaTrashPrev"),next=document.getElementById("mediaTrashNext");
  const date=seconds=>new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Paris",dateStyle:"medium",timeStyle:"short"}).format(new Date(seconds*1000));
  let active=panel.classList.contains("active"),page=1,seq=0,busy=false;
  async function req(path,body){
    return window.baletiApi(api+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{},{"redirect401":true,"checkOk":"false","detail":true});
  }
  function el(tag,text){const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;}
  function button(label,attr){const b=el("button",label);b.type="button";b.dataset[attr]="1";return b;}
  function lock(value){
    busy=value;
    list.querySelectorAll("button").forEach(b=>b.disabled=value);
    prev.disabled=next.disabled=value;
  }
  async function load(number=1,notice=""){
    const current=++seq;status.textContent="Chargement…";list.replaceChildren();prev.hidden=next.hidden=true;
    try{
      const data=await req("/api/media/trash?kind="+kind+"&page="+number);
      if(!active||current!==seq)return;
      if(!data.items.length&&number>1)return load(number-1,notice);
      page=number;
      status.textContent=(notice?notice+" — ":"")+(data.total?data.total+" média(s) dans la corbeille.":"La corbeille est vide.");
      prev.hidden=page===1;next.hidden=page*data.limit>=data.total;
      for(const row of data.items){
        const d=el("details");d.className="media-trash-item";
        const summary=el("summary"),title=el("strong",row.title),origin=row.source==="youtube"?"Lien YouTube":row.source==="published"?"Publication issue d’un message":"Galerie";
        summary.append(title,document.createTextNode(" · "+origin),el("br"));
        const pending=row.purge_started!=null||row.trashed_at+data.retention<=data.serverTime;
        summary.append(el("small",pending?"Suppression définitive en attente":row.missing?"Copie B2 indisponible":"Récupérable jusqu’au "+date(row.trashed_at+data.retention)));
        d.append(summary,el("p",row.date||"Date non renseignée"));
        const actions=el("div");actions.className="actions";
        if(!pending){
          if(!row.missing){
            const restore=button("Restaurer","mediaRestore");restore.onclick=()=>action("restore",row);actions.append(restore);
          }
          const purge=button("Supprimer définitivement","mediaPurge");purge.className="danger";purge.onclick=()=>action("purge",row);actions.append(purge);
        }
        d.append(actions);list.append(d);
      }
      lock(busy);
    }catch(error){if(active&&current===seq)status.textContent="Erreur : "+error.message;}
  }
  async function action(operation,row){
    if(busy||!active)return;
    lock(true);
    try{
      if(operation==="purge"&&!(await window.baletiConfirm("Supprimer définitivement ce média de la corbeille ? Cette action est irréversible.")))return;
      await req("/api/media/"+operation,{kind,source:row.source,key:row.key});
      if(operation==="restore")await window.__refreshMediaGallery?.();
      if(active)await load(page,operation==="restore"?(kind==="video"?"Vidéo restaurée.":"Document restauré."):"Média supprimé définitivement de la corbeille.");
    }catch(error){
      if(active)await load(page,"Erreur : "+error.message);
    }finally{lock(false);}
  }
  prev.onclick=()=>{if(!busy&&page>1)load(page-1);};
  next.onclick=()=>{if(!busy)load(page+1);};
  window.__mediaTrashView=name=>{
    const show=name==="trash";
    if(show===active)return;
    active=show;
    if(active)load();
    else{seq++;list.replaceChildren();}
  };
  if(active)load();
})();
