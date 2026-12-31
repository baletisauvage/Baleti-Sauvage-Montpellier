import { ensureInitialized } from "./database.js";
import { attachmentDelete } from "./storage.js";

const RETENTION = 30 * 24 * 60 * 60;
const LEASE = 15 * 60;
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function listTrash(DB, page) {
  const limit = 50;
  const [rows, count] = await Promise.all([
    DB.prepare("SELECT id,prenom,contact,message,date_creation,attachment_name,trashed_at,purge_started FROM messages WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC,id DESC LIMIT ? OFFSET ?").bind(limit,(page-1)*limit).all(),
    DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE trashed_at IS NOT NULL").first(),
  ]);
  return {ok:true, page, limit, total:Number(count?.total||0), serverTime:nowSeconds(), retention:RETENTION, items:rows.results||[]};
}

async function moveToTrash(DB, ids) {
  const now = nowSeconds();
  const statements=[];
  for(let i=0;i<ids.length;i+=50){
    const part=ids.slice(i,i+50);
    statements.push(DB.prepare(
      "UPDATE messages SET trashed_at=? WHERE trashed_at IS NULL AND purge_started IS NULL AND id IN ("+part.map(()=>"?").join(",")+")"
    ).bind(now,...part));
  }
  const results = await DB.batch(statements);
  return results.reduce((sum,r)=>sum+Number(r.meta.changes||0),0);
}

async function restoreMessage(DB,id) {
  const result = await DB.prepare(
    "UPDATE messages SET trashed_at=NULL WHERE id=? AND trashed_at>? AND purge_started IS NULL"
  ).bind(id,nowSeconds()-RETENTION).run();
  return result.meta.changes===1;
}

// Mark before deleting any bytes: restoration and final deletion cannot both succeed.
// A failed or interrupted deletion stays non-restorable and can be retried after the lease.
async function permanentlyDeleteMessage(env,id,expiredOnly=false) {
  const DB=env.DB, now=nowSeconds();
  const claim=await DB.prepare(
    "UPDATE messages SET trashed_at=COALESCE(trashed_at,?),purge_started=? WHERE id=? AND (purge_started IS NULL OR purge_started<=?)" +
    (expiredOnly ? " AND (trashed_at<=? OR purge_started IS NOT NULL)" : "")
  ).bind(now,now,id,now-LEASE,...(expiredOnly?[now-RETENTION]:[])).run();
  if (!claim.meta.changes) {
    const row=await DB.prepare("SELECT id FROM messages WHERE id=?").bind(id).first();
    return {error:row?"Suppression en cours ou message non expiré":"Message introuvable",status:row?409:404};
  }
  const old=await DB.prepare("SELECT attachment_file_id FROM messages WHERE id=? AND purge_started=?").bind(id,now).first();
  if (!old) return {error:"Suppression en cours",status:409};
  try {
    if (old.attachment_file_id) {
      if (!env.B2_KEY_ID||!env.B2_APPLICATION_KEY||!env.B2_BUCKET_ID)
        throw Error("Stockage B2 indisponible");
      if (String(old.attachment_file_id).startsWith("published/"))
        throw Error("Référence de pièce jointe invalide");
      await attachmentDelete(env,old.attachment_file_id);
    }
    await DB.batch([
      DB.prepare("UPDATE published_attachments SET source_message_id=NULL WHERE source_message_id=? AND EXISTS(SELECT 1 FROM messages WHERE id=? AND purge_started=?)").bind(id,id,now),
      DB.prepare("DELETE FROM messages WHERE id=? AND purge_started=?").bind(id,now),
    ]);
    return {ok:true};
  } catch (error) {
    console.error("Message purge failed",error);
    return {error:"Suppression définitive en attente. Un nouvel essai sera effectué automatiquement.",status:503};
  }
}

async function purgeExpiredMessages(env) {
  await ensureInitialized(env.DB);
  const now=nowSeconds();
  const {results=[]}=await env.DB.prepare(
    "SELECT id FROM messages WHERE trashed_at IS NOT NULL AND (trashed_at<=? OR purge_started IS NOT NULL) AND (purge_started IS NULL OR purge_started<=?) ORDER BY COALESCE(purge_started,trashed_at),id LIMIT 10"
  ).bind(now-RETENTION,now-LEASE).all();
  for (const {id} of results) await permanentlyDeleteMessage(env,id,true);
}

export {listTrash,moveToTrash,restoreMessage,permanentlyDeleteMessage,purgeExpiredMessages,RETENTION};
