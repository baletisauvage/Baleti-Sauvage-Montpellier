import { json } from "./http.js";

// Administrator-only journal. Never store OAuth credentials, binary files or private download URLs.
async function ensureHistory(DB) {
  await DB.prepare("CREATE TABLE IF NOT EXISTS gmail_history (id INTEGER PRIMARY KEY AUTOINCREMENT, attempt TEXT NOT NULL UNIQUE, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, attachments INTEGER NOT NULL, created_at INTEGER NOT NULL, state TEXT NOT NULL, gmail_id TEXT DEFAULT '')").run();
}
async function claimHistory(DB,message) {
  await ensureHistory(DB);
  const attempt=message.attempt||crypto.randomUUID();
  const inserted=await DB.prepare("INSERT INTO gmail_history(attempt,recipient,subject,body,attachments,created_at,state) VALUES(?,?,?,?,?,?,'pending') ON CONFLICT(attempt) DO NOTHING").bind(attempt,message.to,message.subject,message.body,message.batch?-1:message.files.length,Date.now()).run();
  if(!Number(inserted.meta?.changes))return null;
  return attempt;
}
async function finishHistory(DB,attempt,state,gmailId="") {
  await DB.prepare("UPDATE gmail_history SET state=?,gmail_id=? WHERE attempt=? AND state='pending'").bind(state,gmailId,attempt).run();
}
async function gmailHistory(request,env) {
  try {
    await ensureHistory(env.DB);
    const q=new URL(request.url).searchParams;
    if(q.has("id")){
      const id=Number(q.get("id"));if(!Number.isSafeInteger(id)||id<1)return json({ok:false,error:"Référence invalide."},400);
      const entry=await env.DB.prepare("SELECT id,recipient,subject,body,attachments,created_at,state FROM gmail_history WHERE id=?").bind(id).first();
      return entry?json({ok:true,entry}):json({ok:false,error:"Message introuvable."},404);
    }
    const before=q.has("before")?Number(q.get("before")):Number.MAX_SAFE_INTEGER;
    const search=String(q.get("q")||"").trim().slice(0,200).toLowerCase();
    if(!Number.isSafeInteger(before)||before<1)return json({ok:false,error:"Page invalide."},400);
    const {results}=await env.DB.prepare("SELECT id,recipient,subject,substr(body,1,160) AS preview,attachments,created_at,state FROM gmail_history WHERE id<? AND (?='' OR instr(lower(recipient||' '||subject||' '||body),?)>0) ORDER BY id DESC LIMIT 31").bind(before,search,search).all();
    const entries=(results||[]).slice(0,30);
    return json({ok:true,entries,next:results?.length>30?entries.at(-1).id:null});
  }catch{return json({ok:false,error:"Historique indisponible."},503);}
}
export { claimHistory, finishHistory, gmailHistory };
