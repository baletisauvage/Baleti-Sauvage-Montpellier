import { ensureInitialized } from "./database.js";
const RETENTION = 30 * 24 * 60 * 60;
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function listContactTrash(DB, page) {
  const limit=50;
  const [rows,count]=await Promise.all([
    DB.prepare("SELECT id,prenom,nom,email,telephone,approval_status,trashed_at FROM contacts WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC,id DESC LIMIT ? OFFSET ?").bind(limit,(page-1)*limit).all(),
    DB.prepare("SELECT COUNT(*) AS total FROM contacts WHERE trashed_at IS NOT NULL").first(),
  ]);
  return {ok:true,page,limit,total:Number(count?.total||0),serverTime:nowSeconds(),retention:RETENTION,items:rows.results||[]};
}

// Disable the subscription atomically and invalidate any opt-in link issued
// before deletion. Keep the existing row and its ID until expiry or explicit purge.
async function moveContactsToTrash(DB, ids) {
  const now=nowSeconds(),statements=[];
  for(let i=0;i<ids.length;i+=50){
    const part=ids.slice(i,i+50),placeholders=part.map(()=>"?").join(",");
    statements.push(DB.prepare("UPDATE contacts SET trashed_at=?,active=0,updated_at=CURRENT_TIMESTAMP WHERE trashed_at IS NULL AND id IN ("+placeholders+")").bind(now,...part));
    statements.push(DB.prepare("DELETE FROM contact_optin_tokens WHERE EXISTS(SELECT 1 FROM contacts c WHERE c.trashed_at IS NOT NULL AND c.id IN ("+placeholders+") AND trim(c.email)<>'' AND lower(trim(c.email))=lower(trim(contact_optin_tokens.email)))").bind(...part));
  }
  const results=await DB.batch(statements);
  return results.reduce((sum,r,i)=>sum+(i%2===0?Number(r.meta.changes||0):0),0);
}

// A restored address-book entry never automatically resumes subscriptions.
// An approved contact can submit a new explicit consent request; pending
// requests and refusals retain their status.
async function restoreContact(DB,id) {
  const cutoff=nowSeconds()-RETENTION;
  const r=await DB.batch([
    DB.prepare("DELETE FROM contact_optin_tokens WHERE EXISTS(SELECT 1 FROM contacts c WHERE c.id=? AND c.trashed_at>? AND trim(c.email)<>'' AND lower(trim(c.email))=lower(trim(contact_optin_tokens.email)))").bind(id,cutoff),
    DB.prepare("UPDATE contacts SET trashed_at=NULL,active=0,consent=CASE WHEN approval_status='approved' THEN 0 ELSE consent END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND trashed_at>?").bind(id,cutoff),
  ]);
  return r[1].meta.changes===1;
}

// Atomic batch: restoration and purge cannot both win. The historical
// messages are independent and are never deleted or rewritten here.
async function purgeContact(DB,id){
  const r=await DB.batch([
    DB.prepare("DELETE FROM contact_optin_tokens WHERE EXISTS(SELECT 1 FROM contacts c WHERE c.id=? AND c.trashed_at IS NOT NULL AND trim(c.email)<>'' AND lower(trim(c.email))=lower(trim(contact_optin_tokens.email)))").bind(id),
    DB.prepare("DELETE FROM contacts WHERE id=? AND trashed_at IS NOT NULL").bind(id),
  ]);
  return r[1].meta.changes===1;
}
async function purgeExpiredContacts(DB){
  await ensureInitialized(DB);
  const cutoff=nowSeconds()-RETENTION;
  await DB.batch([
    DB.prepare("DELETE FROM contact_optin_tokens WHERE EXISTS(SELECT 1 FROM contacts c WHERE c.trashed_at<=? AND trim(c.email)<>'' AND lower(trim(c.email))=lower(trim(contact_optin_tokens.email)))").bind(cutoff),
    DB.prepare("DELETE FROM contacts WHERE trashed_at<=? AND id IN (SELECT id FROM contacts WHERE trashed_at<=? ORDER BY trashed_at,id LIMIT 100)").bind(cutoff,cutoff),
  ]);
}

export {listContactTrash,moveContactsToTrash,restoreContact,purgeContact,purgeExpiredContacts,RETENTION};
