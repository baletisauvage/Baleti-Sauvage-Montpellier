import { ensureInitialized } from "./database.js";
import { PHOTO_MANIFEST } from "./config.js";
import { arrayData, saveArray } from "./github.js";
import { v71B2Auth } from "./storage.js";

const RETENTION=30*24*60*60,LEASE=15*60;
const nowSeconds=()=>Math.floor(Date.now()/1000);
const validPhotoRef=(source,key)=>typeof key==="string"&&(
  (source==="gallery"&&/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,179}$/.test(key))||
  (source==="published"&&/^[a-f0-9-]{36}$/.test(key))
);
const fail=(status,error)=>({status,error});
const logicalKey=(source,key)=>source==="gallery"?"media:photos:"+key:"published/"+key;
const fileName=(source,key)=>source==="gallery"?"media/photos/"+key:"published/"+key;
const archived=(DB,source,key)=>DB.prepare("SELECT * FROM photo_trash WHERE source=? AND photo_key=?").bind(source,key).first();
const versionGuard=" AND ((photo_trash.b2_file_id IS NULL AND NOT EXISTS(SELECT 1 FROM b2_file_index WHERE logical_key=?)) OR (photo_trash.b2_file_id IS NOT NULL AND EXISTS(SELECT 1 FROM b2_file_index i WHERE i.logical_key=? AND i.b2_file_id=photo_trash.b2_file_id AND i.b2_file_name=?)))";
const versionArgs=(source,key)=>[logicalKey(source,key),logicalKey(source,key),fileName(source,key)];
async function localManifest(DB){
  const row=await DB.prepare("SELECT content,revision FROM staging_gallery_manifests WHERE path=?").bind(PHOTO_MANIFEST).first();
  if(!row)return null;
  const items=JSON.parse(row.content);
  if(!Array.isArray(items)||!Number.isSafeInteger(Number(row.revision)))throw Error("Manifeste photo invalide");
  return {items,revision:Number(row.revision)};
}
function onePhoto(items,key){
  const matches=items.filter(x=>x?.fichier===key);
  return matches.length===1?matches[0]:null;
}

// The original manifest is materialized into D1 only when a real photo is
// archived. Archive metadata + removal from the active manifest are a single,
// revision-guarded transactional D1 batch, with no B2 or GitHub deletion.
async function archiveGalleryPhoto(env,key){
  const DB=env.DB;
  let d=await localManifest(DB);
  if(!d){
    const original=await arrayData(env,PHOTO_MANIFEST);
    if(!onePhoto(original.items,key))return fail(404,"Photo introuvable ou ambiguë");
    await saveArray(env,PHOTO_MANIFEST,original.items,original.file?.sha,"Initialisation corbeille photos");
    d=await localManifest(DB);
  }
  const item=onePhoto(d.items,key);
  if(!item)return fail(409,"Photo absente ou déjà dans la corbeille");
  const mutation=crypto.randomUUID(),now=nowSeconds(),remaining=JSON.stringify(d.items.filter(x=>x?.fichier!==key));
  const results=await DB.batch([
    DB.prepare("INSERT OR IGNORE INTO photo_trash(source,photo_key,metadata,position,b2_file_id,trashed_at,mutation) SELECT 'gallery',?,?,?,(SELECT b2_file_id FROM b2_file_index WHERE logical_key=? AND b2_file_name=?),?,? WHERE EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=? AND revision=?)")
      .bind(key,JSON.stringify(item),d.items.indexOf(item),logicalKey("gallery",key),fileName("gallery",key),now,mutation,PHOTO_MANIFEST,d.revision),
    DB.prepare("UPDATE staging_gallery_manifests SET content=?,revision=revision+1 WHERE path=? AND revision=? AND EXISTS(SELECT 1 FROM photo_trash WHERE source='gallery' AND photo_key=? AND mutation=?)")
      .bind(remaining,PHOTO_MANIFEST,d.revision,key,mutation),
  ]);
  if(results[0].meta.changes!==1||results[1].meta.changes!==1)return fail(409,"Conflit de galerie. Recharge avant de réessayer.");
  return {ok:true};
}
async function archivePublishedPhoto(env,key){
  const DB=env.DB,mutation=crypto.randomUUID(),now=nowSeconds();
  const results=await DB.batch([
    DB.prepare("INSERT OR IGNORE INTO photo_trash(source,photo_key,metadata,source_message_id,original_name,b2_file_id,trashed_at,mutation) SELECT 'published',p.id,json_object('id',p.id,'source_message_id',p.source_message_id,'original_name',p.original_name,'media_type',p.media_type,'title',p.title,'kind',p.kind,'published_at',p.published_at,'date_media',p.date_media,'credit',p.credit,'visible',p.visible,'principale',p.principale),p.source_message_id,p.original_name,(SELECT b2_file_id FROM b2_file_index WHERE logical_key=? AND b2_file_name=?),?,? FROM published_attachments p WHERE p.id=? AND p.kind='photo'")
      .bind(logicalKey("published",key),fileName("published",key),now,mutation,key),
    DB.prepare("DELETE FROM published_attachments WHERE id=? AND kind='photo' AND EXISTS(SELECT 1 FROM photo_trash WHERE source='published' AND photo_key=? AND mutation=?)").bind(key,key,mutation),
  ]);
  if(results[0].meta.changes!==1||results[1].meta.changes!==1)return fail(409,"Photo publiée absente ou déjà dans la corbeille");
  return {ok:true};
}
async function archivePhoto(env,source,key){
  if(!validPhotoRef(source,key))return fail(400,"Photo invalide");
  return source==="gallery"?archiveGalleryPhoto(env,key):archivePublishedPhoto(env,key);
}

async function listPhotoTrash(DB,page){
  const limit=50;
  const [rows,count]=await Promise.all([
    DB.prepare("SELECT source,photo_key,metadata,trashed_at,purge_started,b2_file_id FROM photo_trash ORDER BY trashed_at DESC,source,photo_key LIMIT ? OFFSET ?").bind(limit,(page-1)*limit).all(),
    DB.prepare("SELECT COUNT(*) AS total FROM photo_trash").first(),
  ]);
  const items=(rows.results||[]).map(r=>{
    const m=JSON.parse(r.metadata);
    return {source:r.source,key:r.photo_key,title:r.source==="gallery"?(m.titre||r.photo_key):(m.title||m.original_name||r.photo_key),
      date:r.source==="gallery"?(m.datePhoto||""):(m.date_media||""),credit:m.credit||"",
      trashed_at:r.trashed_at,purge_started:r.purge_started,preview:!!r.b2_file_id&&r.purge_started==null};
  });
  return {ok:true,page,limit,total:Number(count?.total||0),serverTime:nowSeconds(),retention:RETENTION,items};
}
async function restorable(DB,source,key){
  const r=await archived(DB,source,key);
  if(!r||r.purge_started!=null||r.trashed_at<=nowSeconds()-RETENTION)return null;
  return r;
}
async function restoreGalleryPhoto(env,key){
  const DB=env.DB,row=await restorable(DB,"gallery",key);
  if(!row)return fail(409,"Photo non restaurable ou déjà restaurée");
  const d=await localManifest(DB);
  if(!d||d.items.some(x=>x?.fichier===key))return fail(409,"Photo déjà présente ou manifeste indisponible");
  const item=JSON.parse(row.metadata);
  if(item?.fichier!==key)return fail(409,"Métadonnées de la photo incohérentes");
  // A restore retains the original visibility, but must not replace the
  // current featured photo (an administrator can select it again).
  d.items.splice(Math.max(0,Math.min(row.position,d.items.length)),0,{...item,principale:false});
  const content=JSON.stringify(d.items),mutation=crypto.randomUUID(),cutoff=nowSeconds()-RETENTION;
  const results=await DB.batch([
    DB.prepare("UPDATE photo_trash SET mutation=? WHERE source='gallery' AND photo_key=? AND mutation=? AND purge_started IS NULL AND trashed_at>? AND EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=? AND revision=?)"+versionGuard).bind(mutation,key,row.mutation,cutoff,PHOTO_MANIFEST,d.revision,...versionArgs("gallery",key)),
    DB.prepare("UPDATE staging_gallery_manifests SET content=?,revision=revision+1 WHERE path=? AND revision=? AND EXISTS(SELECT 1 FROM photo_trash WHERE source='gallery' AND photo_key=? AND mutation=?)").bind(content,PHOTO_MANIFEST,d.revision,key,mutation),
    DB.prepare("DELETE FROM photo_trash WHERE source='gallery' AND photo_key=? AND mutation=? AND EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=? AND revision=? AND content=?)").bind(key,mutation,PHOTO_MANIFEST,d.revision+1,content),
  ]);
  if(results.some(r=>r.meta.changes!==1))return fail(409,"Conflit, version B2 modifiée ou délai de restauration dépassé");
  return {ok:true};
}
async function restorePublishedPhoto(env,key){
  const DB=env.DB,mutation=crypto.randomUUID(),cutoff=nowSeconds()-RETENTION;
  const results=await DB.batch([
    DB.prepare("UPDATE photo_trash SET mutation=? WHERE source='published' AND photo_key=? AND purge_started IS NULL AND trashed_at>? AND NOT EXISTS(SELECT 1 FROM published_attachments WHERE id=?)"+versionGuard).bind(mutation,key,cutoff,key,...versionArgs("published",key)),
    DB.prepare("INSERT INTO published_attachments(id,source_message_id,original_name,media_type,title,kind,published_at,date_media,credit,visible,principale) SELECT t.photo_key,(SELECT id FROM messages WHERE id=t.source_message_id),t.original_name,json_extract(t.metadata,'$.media_type'),json_extract(t.metadata,'$.title'),'photo',json_extract(t.metadata,'$.published_at'),json_extract(t.metadata,'$.date_media'),json_extract(t.metadata,'$.credit'),json_extract(t.metadata,'$.visible'),0 FROM photo_trash t WHERE t.source='published' AND t.photo_key=? AND t.mutation=?").bind(key,mutation),
    DB.prepare("DELETE FROM photo_trash WHERE source='published' AND photo_key=? AND mutation=? AND EXISTS(SELECT 1 FROM published_attachments WHERE id=?)").bind(key,mutation,key),
  ]);
  if(results.some(r=>r.meta.changes!==1))return fail(409,"Photo non restaurable, version B2 modifiée ou déjà restaurée");
  return {ok:true};
}
async function restorePhoto(env,source,key){
  if(!validPhotoRef(source,key))return fail(400,"Photo invalide");
  return source==="gallery"?restoreGalleryPhoto(env,key):restorePublishedPhoto(env,key);
}

async function indexedObject(DB,source,key){
  return DB.prepare("SELECT b2_file_id,b2_file_name FROM b2_file_index WHERE logical_key=?").bind(logicalKey(source,key)).first();
}
async function previewPhoto(env,source,key){
  if(!validPhotoRef(source,key))return fail(400,"Photo invalide");
  const row=await restorable(env.DB,source,key);
  if(!row?.b2_file_id)return fail(404,"Aperçu indisponible");
  const index=await indexedObject(env.DB,source,key);
  if(!index||index.b2_file_id!==row.b2_file_id||index.b2_file_name!==fileName(source,key))return fail(404,"Aperçu indisponible");
  const meta=JSON.parse(row.metadata);
  const mime=source==="gallery"?"image/jpeg":String(meta.media_type);
  if(!/^image\/(jpeg|png|webp)$/.test(mime))return fail(415,"Format non affichable");
  const a=await v71B2Auth(env);
  const upstream=await fetch(a.api+"/b2api/v2/b2_download_file_by_id?fileId="+encodeURIComponent(row.b2_file_id),{headers:{Authorization:a.token}});
  if(!upstream.ok)return fail(502,"Lecture B2 impossible");
  return {body:upstream.body,mime};
}

// The exact archived B2 version is captured at archival. Never delete a
// different version that might later occupy the same logical key.
async function deleteArchivedObject(env,row){
  const {source,photo_key:key,b2_file_id:id}=row,DB=env.DB,name=fileName(source,key);
  const index=await indexedObject(DB,source,key);
  if(index&&(index.b2_file_id!==id||index.b2_file_name!==name))throw Error("Version B2 modifiée");
  if(!id)return; // No B2 version was indexed on archival; GitHub is untouched.
  if(!env.B2_KEY_ID||!env.B2_APPLICATION_KEY||!env.B2_BUCKET_ID)throw Error("Stockage B2 indisponible");
  const a=await v71B2Auth(env);
  const r=await fetch(a.api+"/b2api/v3/b2_delete_file_version",{
    method:"POST",headers:{Authorization:a.token,"Content-Type":"application/json"},
    body:JSON.stringify({fileId:id,fileName:name}),
  });
  if(!r.ok){
    const error=await r.json().catch(()=>null);
    if(!([400,404].includes(r.status)&&error?.code==="file_not_present"))throw Error("Suppression B2 échouée");
  }
  await DB.prepare("DELETE FROM b2_file_index WHERE logical_key=? AND b2_file_id=? AND b2_file_name=?").bind(logicalKey(source,key),id,name).run();
}

async function purgePhoto(env,source,key,expiredOnly=false){
  if(!validPhotoRef(source,key))return fail(400,"Photo invalide");
  const DB=env.DB,now=nowSeconds();
  // Refuse to claim if a currently active reference exists. D1 executes
  // this statement atomically, so a restoration cannot win after the claim.
  const activeGuard=source==="gallery"
    ? " AND EXISTS(SELECT 1 FROM staging_gallery_manifests WHERE path=?) AND NOT EXISTS(SELECT 1 FROM staging_gallery_manifests g,json_each(g.content) j WHERE g.path=? AND json_extract(j.value,'$.fichier')=?)"
    : " AND NOT EXISTS(SELECT 1 FROM published_attachments WHERE id=?)";
  const guardArgs=source==="gallery"?[PHOTO_MANIFEST,PHOTO_MANIFEST,key]:[key];
  const claim=await DB.prepare("UPDATE photo_trash SET purge_started=? WHERE source=? AND photo_key=? AND (purge_started IS NULL OR purge_started<=?)"+(expiredOnly?" AND (trashed_at<=? OR purge_started IS NOT NULL)":"")+activeGuard)
    .bind(now,source,key,now-LEASE,...(expiredOnly?[now-RETENTION]:[]),...guardArgs).run();
  if(!claim.meta.changes)return fail(409,"Photo absente, restaurée ou suppression en cours");
  const row=await archived(DB,source,key);
  if(!row||row.purge_started!==now)return fail(409,"Suppression en cours");
  try{
    await deleteArchivedObject(env,row);
    const removed=await DB.prepare("DELETE FROM photo_trash WHERE source=? AND photo_key=? AND purge_started=?").bind(source,key,now).run();
    if(removed.meta.changes!==1)return fail(409,"Suppression en cours");
    return {ok:true};
  }catch(error){
    console.error("Photo purge pending",error);
    return fail(503,"Suppression définitive en attente. Un nouvel essai sera effectué automatiquement.");
  }
}
async function purgeExpiredPhotos(env){
  await ensureInitialized(env.DB);
  const now=nowSeconds();
  const {results=[]}=await env.DB.prepare("SELECT source,photo_key FROM photo_trash WHERE (trashed_at<=? OR purge_started IS NOT NULL) AND (purge_started IS NULL OR purge_started<=?) ORDER BY COALESCE(purge_started,trashed_at),source,photo_key LIMIT 5")
    .bind(now-RETENTION,now-LEASE).all();
  for(const row of results){
    try{await purgePhoto(env,row.source,row.photo_key,true);}
    catch(error){console.error("Photo cleanup deferred",error);}
  }
}

export {archivePhoto,listPhotoTrash,restorePhoto,purgePhoto,purgeExpiredPhotos,previewPhoto,RETENTION};
