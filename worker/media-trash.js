import { ensureInitialized } from "./database.js";
import { VIDEO_MANIFEST, PAPER_MANIFEST } from "./config.js";
import { arrayData, saveArray } from "./github.js";
import { v71B2Auth } from "./storage.js";

const RETENTION=30*24*60*60,LEASE=15*60;
const now=()=>Math.floor(Date.now()/1000);
const fail=(status,error)=>({status,error});
const validKind=kind=>kind==="video"||kind==="document";
const validRef=(kind,source,key)=>validKind(kind)&&typeof key==="string"&&(
  (source==="gallery"&&/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,179}$/.test(key))||
  (kind==="video"&&source==="youtube"&&/^[A-Za-z0-9_-]{11}$/.test(key))||
  (source==="published"&&/^[a-f0-9-]{36}$/.test(key))
);
const manifestPath=kind=>kind==="video"?VIDEO_MANIFEST:PAPER_MANIFEST;
const folder=kind=>kind==="video"?"videos":"papiers";
const logicalKey=(kind,source,key)=>source==="published"?"published/"+key:"media:"+folder(kind)+":"+key;
const fileName=(kind,source,key)=>source==="published"?"published/"+key:"media/"+folder(kind)+"/"+key;
const matches=(kind,source,key,item)=>source==="youtube"
  ? !(item?.direct&&item?.fichier)&&item?.youtubeId===key
  : item?.fichier===key&&(kind!=="video"||!!item.direct);
const archived=(DB,kind,source,key)=>DB.prepare("SELECT * FROM media_trash WHERE kind=? AND source=? AND media_key=?").bind(kind,source,key).first();
const versionGuard=" AND ((media_trash.b2_file_id IS NULL AND NOT EXISTS(SELECT 1 FROM b2_file_index WHERE logical_key=?)) OR (media_trash.b2_file_id IS NOT NULL AND EXISTS(SELECT 1 FROM b2_file_index i WHERE i.logical_key=? AND i.b2_file_id=media_trash.b2_file_id AND i.b2_file_name=?)))";
const versionArgs=(kind,source,key)=>[logicalKey(kind,source,key),logicalKey(kind,source,key),fileName(kind,source,key)];
async function localManifest(DB,path){
  const row=await DB.prepare("SELECT content,revision FROM staging_gallery_manifests WHERE path=?").bind(path).first();
  if(!row)return null;
  const items=JSON.parse(row.content);
  if(!Array.isArray(items)||!Number.isSafeInteger(Number(row.revision)))throw Error("Manifeste invalide");
  return {items,revision:Number(row.revision)};
}
function single(items,kind,source,key){
  const found=items.filter(x=>matches(kind,source,key,x));
  return found.length===1?found[0]:null;
}
async function archiveManifest(env,kind,source,key){
  const DB=env.DB,path=manifestPath(kind);
  let d=await localManifest(DB,path);
  if(!d){
    const original=await arrayData(env,path);
    if(!single(original.items,kind,source,key))return fail(404,"Média introuvable ou identifiant en double");
    await saveArray(env,path,original.items,original.file?.sha,"Initialisation corbeille médias");
    d=await localManifest(DB,path);
  }
  const item=single(d.items,kind,source,key);
  if(!item)return fail(409,"Média absent, déjà dans la corbeille ou identifiant en double");
  const mutation=crypto.randomUUID(),remaining=JSON.stringify(d.items.filter(x=>!matches(kind,source,key,x)));
  const results=await DB.batch([
    DB.prepare("INSERT OR IGNORE INTO media_trash(kind,source,media_key,metadata,position,b2_file_id,trashed_at,mutation) SELECT ?,?,?,?,?,(SELECT b2_file_id FROM b2_file_index WHERE logical_key=? AND b2_file_name=?),?,? WHERE EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=? AND revision=?)")
      .bind(kind,source,key,JSON.stringify(item),d.items.indexOf(item),source==="youtube"?null:logicalKey(kind,source,key),source==="youtube"?null:fileName(kind,source,key),now(),mutation,path,d.revision),
    DB.prepare("UPDATE staging_gallery_manifests SET content=?,revision=revision+1 WHERE path=? AND revision=? AND EXISTS(SELECT 1 FROM media_trash WHERE kind=? AND source=? AND media_key=? AND mutation=?)")
      .bind(remaining,path,d.revision,kind,source,key,mutation),
  ]);
  if(results.some(r=>r.meta.changes!==1))return fail(409,"Conflit de galerie. Recharge avant de réessayer.");
  return {ok:true};
}
async function archivePublished(env,kind,key){
  const DB=env.DB,mutation=crypto.randomUUID();
  const results=await DB.batch([
    DB.prepare("INSERT OR IGNORE INTO media_trash(kind,source,media_key,metadata,source_message_id,original_name,b2_file_id,trashed_at,mutation) SELECT p.kind,'published',p.id,json_object('id',p.id,'source_message_id',p.source_message_id,'original_name',p.original_name,'media_type',p.media_type,'title',p.title,'kind',p.kind,'published_at',p.published_at,'date_media',p.date_media,'credit',p.credit,'visible',p.visible,'principale',p.principale),p.source_message_id,p.original_name,(SELECT b2_file_id FROM b2_file_index WHERE logical_key=? AND b2_file_name=?),?,? FROM published_attachments p WHERE p.id=? AND p.kind=?")
      .bind(logicalKey(kind,"published",key),fileName(kind,"published",key),now(),mutation,key,kind),
    DB.prepare("DELETE FROM published_attachments WHERE id=? AND kind=? AND EXISTS(SELECT 1 FROM media_trash WHERE kind=? AND source='published' AND media_key=? AND mutation=?)").bind(key,kind,kind,key,mutation),
  ]);
  if(results.some(r=>r.meta.changes!==1))return fail(409,"Publication absente ou déjà dans la corbeille");
  return {ok:true};
}
async function archiveMedia(env,kind,source,key){
  if(!validRef(kind,source,key))return fail(400,"Média invalide");
  return source==="published"?archivePublished(env,kind,key):archiveManifest(env,kind,source,key);
}
async function listMediaTrash(DB,kind,page){
  const limit=50;
  const [rows,count]=await Promise.all([
    DB.prepare("SELECT source,media_key,metadata,trashed_at,purge_started,b2_file_id FROM media_trash WHERE kind=? ORDER BY trashed_at DESC,source,media_key LIMIT ? OFFSET ?").bind(kind,limit,(page-1)*limit).all(),
    DB.prepare("SELECT COUNT(*) AS total FROM media_trash WHERE kind=?").bind(kind).first(),
  ]);
  return {ok:true,kind,page,limit,total:Number(count?.total||0),serverTime:now(),retention:RETENTION,items:(rows.results||[]).map(r=>{
    const m=JSON.parse(r.metadata);
    return {source:r.source,key:r.media_key,title:r.source==="published"?(m.title||m.original_name||r.media_key):(m.titre||m.nomOriginal||r.media_key),
      date:r.source==="published"?(m.date_media||""):(kind==="video"?m.dateVideo||"":m.datePapier||m.date||""),
      trashed_at:r.trashed_at,purge_started:r.purge_started,missing:r.source==="published"&&!r.b2_file_id};
  })};
}
async function restorable(DB,kind,source,key){
  const r=await archived(DB,kind,source,key);
  return r&&r.purge_started==null&&r.trashed_at>now()-RETENTION?r:null;
}
async function restoreManifest(env,kind,source,key){
  const DB=env.DB,path=manifestPath(kind),r=await restorable(DB,kind,source,key);
  if(!r)return fail(409,"Média non restaurable ou délai dépassé");
  const d=await localManifest(DB,path);
  if(!d||d.items.some(x=>source==="gallery"?x?.fichier===key:matches(kind,source,key,x)))return fail(409,"Média déjà présent ou manifeste indisponible");
  const item=JSON.parse(r.metadata);
  if(!matches(kind,source,key,item))return fail(409,"Métadonnées incohérentes");
  // Une restauration ne remplace jamais la vidéo principale actuelle.
  d.items.splice(Math.max(0,Math.min(r.position,d.items.length)),0,kind==="video"?{...item,principale:false}:item);
  const content=JSON.stringify(d.items),mutation=crypto.randomUUID();
  const hasB2=source!=="youtube";
  const results=await DB.batch([
    DB.prepare("UPDATE media_trash SET mutation=? WHERE kind=? AND source=? AND media_key=? AND mutation=? AND purge_started IS NULL AND trashed_at>? AND EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=? AND revision=?)"+(hasB2?versionGuard:""))
      .bind(mutation,kind,source,key,r.mutation,now()-RETENTION,path,d.revision,...(hasB2?versionArgs(kind,source,key):[])),
    DB.prepare("UPDATE staging_gallery_manifests SET content=?,revision=revision+1 WHERE path=? AND revision=? AND EXISTS(SELECT 1 FROM media_trash WHERE kind=? AND source=? AND media_key=? AND mutation=?)")
      .bind(content,path,d.revision,kind,source,key,mutation),
    DB.prepare("DELETE FROM media_trash WHERE kind=? AND source=? AND media_key=? AND mutation=? AND EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=? AND revision=? AND content=?)")
      .bind(kind,source,key,mutation,path,d.revision+1,content),
  ]);
  if(results.some(x=>x.meta.changes!==1))return fail(409,"Conflit, version B2 modifiée ou délai dépassé");
  return {ok:true};
}
async function restorePublished(env,kind,key){
  const DB=env.DB,mutation=crypto.randomUUID();
  const results=await DB.batch([
    DB.prepare("UPDATE media_trash SET mutation=? WHERE kind=? AND source='published' AND media_key=? AND purge_started IS NULL AND trashed_at>? AND b2_file_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM published_attachments p WHERE p.id=? OR (p.source_message_id=media_trash.source_message_id AND p.original_name=media_trash.original_name))"+versionGuard)
      .bind(mutation,kind,key,now()-RETENTION,key,...versionArgs(kind,"published",key)),
    DB.prepare("INSERT INTO published_attachments(id,source_message_id,original_name,media_type,title,kind,published_at,date_media,credit,visible,principale) SELECT t.media_key,(SELECT id FROM messages WHERE id=t.source_message_id),t.original_name,json_extract(t.metadata,'$.media_type'),json_extract(t.metadata,'$.title'),t.kind,json_extract(t.metadata,'$.published_at'),json_extract(t.metadata,'$.date_media'),json_extract(t.metadata,'$.credit'),json_extract(t.metadata,'$.visible'),0 FROM media_trash t WHERE t.kind=? AND t.source='published' AND t.media_key=? AND t.mutation=?").bind(kind,key,mutation),
    DB.prepare("DELETE FROM media_trash WHERE kind=? AND source='published' AND media_key=? AND mutation=? AND EXISTS(SELECT 1 FROM published_attachments WHERE id=?)").bind(kind,key,mutation,key),
  ]);
  if(results.some(x=>x.meta.changes!==1))return fail(409,"Publication non restaurable, copie B2 indisponible ou conflit");
  return {ok:true};
}
async function restoreMedia(env,kind,source,key){
  if(!validRef(kind,source,key))return fail(400,"Média invalide");
  return source==="published"?restorePublished(env,kind,key):restoreManifest(env,kind,source,key);
}
async function deleteObject(env,r){
  const {kind,source,media_key:key,b2_file_id:id}=r;
  if(source==="youtube")return; // seulement le lien local, jamais YouTube.
  const DB=env.DB,logical=logicalKey(kind,source,key),name=fileName(kind,source,key);
  const index=await DB.prepare("SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?").bind(logical).first();
  if(index&&(index.b2_file_id!==id||index.b2_file_name!==name))throw Error("Version B2 modifiée");
  if(!id)return; // Aucun objet indexé : ne pas toucher à GitHub ou aux messages.
  if(!env.B2_KEY_ID||!env.B2_APPLICATION_KEY||!env.B2_BUCKET_ID)throw Error("Stockage B2 indisponible");
  const a=await v71B2Auth(env);
  const res=await fetch(a.api+"/b2api/v3/b2_delete_file_version",{method:"POST",headers:{Authorization:a.token,"Content-Type":"application/json"},body:JSON.stringify({fileId:id,fileName:name})});
  if(!res.ok){
    const error=await res.json().catch(()=>null);
    if(!([400,404].includes(res.status)&&error?.code==="file_not_present"))throw Error("Suppression B2 échouée");
  }
  await DB.prepare("DELETE FROM b2_file_index WHERE logical_key=? AND b2_file_id=? AND b2_file_name=?").bind(logical,id,name).run();
}
async function purgeMedia(env,kind,source,key,expiredOnly=false){
  if(!validRef(kind,source,key))return fail(400,"Média invalide");
  const DB=env.DB,time=now(),path=manifestPath(kind);
  const activeGuard=source==="published"?" AND NOT EXISTS(SELECT 1 FROM published_attachments WHERE id=?)"
    :" AND EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=?) AND NOT EXISTS(SELECT 1 FROM staging_gallery_manifests g,json_each(g.content) j WHERE g.path=? AND json_extract(j.value,'$."+(source==="youtube"?"youtubeId":"fichier")+"')=?)";
  const args=source==="published"?[key]:[path,path,key];
  const claim=await DB.prepare("UPDATE media_trash SET purge_started=? WHERE kind=? AND source=? AND media_key=? AND (purge_started IS NULL OR purge_started<=?)"+(expiredOnly?" AND (trashed_at<=? OR purge_started IS NOT NULL)":"")+activeGuard)
    .bind(time,kind,source,key,time-LEASE,...(expiredOnly?[time-RETENTION]:[]),...args).run();
  if(!claim.meta.changes)return fail(409,"Média absent, restauré ou suppression en cours");
  const r=await archived(DB,kind,source,key);
  if(!r||r.purge_started!==time)return fail(409,"Suppression en cours");
  try{
    await deleteObject(env,r);
    const removed=await DB.prepare("DELETE FROM media_trash WHERE kind=? AND source=? AND media_key=? AND purge_started=?").bind(kind,source,key,time).run();
    if(removed.meta.changes!==1)return fail(409,"Suppression en cours");
    return {ok:true};
  }catch(error){
    console.error("Media purge pending",error);
    return fail(503,"Suppression définitive en attente. Un nouvel essai sera effectué automatiquement.");
  }
}
async function purgeExpiredMedia(env){
  await ensureInitialized(env.DB);
  const time=now(),{results=[]}=await env.DB.prepare("SELECT kind,source,media_key FROM media_trash WHERE (trashed_at<=? OR purge_started IS NOT NULL) AND (purge_started IS NULL OR purge_started<=?) ORDER BY COALESCE(purge_started,trashed_at),kind,source,media_key LIMIT 5")
    .bind(time-RETENTION,time-LEASE).all();
  for(const r of results)try{await purgeMedia(env,r.kind,r.source,r.media_key,true);}catch(error){console.error("Media cleanup deferred",error);}
}
export {validKind,archiveMedia,listMediaTrash,restoreMedia,purgeMedia,purgeExpiredMedia,RETENTION};
