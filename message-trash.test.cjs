const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const fs=require("node:fs");
const SITE="https://baletisauvage.github.io",API="https://test.invalid";
test("Corbeille privée : cycle de vie, pièces jointes, concurrence et expiration",async t=>{
  const sql=new DatabaseSync(":memory:");
  class Q{
    constructor(q,args=[]){this.q=q;this.args=args;}
    bind(...args){return new Q(this.q,args);}
    async first(){return sql.prepare(this.q).get(...this.args)||null;}
    async all(){return {results:sql.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(sql.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB={prepare:q=>new Q(q),async batch(qs){
    sql.exec("BEGIN");try{const results=[];for(const q of qs)results.push(await q.run());sql.exec("COMMIT");return results;}
    catch(e){sql.exec("ROLLBACK");throw e;}
  }};
  const {default:worker}=await import("./worker.js");
  const {ensureInitialized}=await import("./worker/database.js");
  const {RETENTION,purgeExpiredMessages}=await import("./worker/message-trash.js");
  const origFetch=global.fetch,origNow=Date.now;
  let clock=Date.UTC(2026,11,30)/1000,fail=false,called=0;
  let enterDelete,releaseDelete;
  const deleted=[],files=new Set(["private-one","private-two","published-copy"]);
  Date.now=()=>clock*1000;
  global.fetch=async (url,opt={})=>{
    called++;
    if(String(url).includes("b2_authorize_account"))return Response.json({authorizationToken:"fake",apiInfo:{storageApi:{apiUrl:"https://fake.invalid",allowed:{bucketId:"fake"}}}});
    if(String(url).endsWith("b2_delete_file_version")){
      const {fileId,fileName}=JSON.parse(opt.body);
      assert(fileName.startsWith("messages/"));
      if(enterDelete){enterDelete();await new Promise(r=>releaseDelete=r);enterDelete=null;}
      if(fail)return Response.json({code:"service_unavailable"},{status:503});
      if(!files.has(fileId))return Response.json({code:"file_not_present"},{status:400});
      files.delete(fileId);deleted.push(fileId);return Response.json({});
    }
    throw Error("Unexpected request "+url);
  };
  t.after(()=>{global.fetch=origFetch;Date.now=origNow;sql.close();});
  await ensureInitialized(DB);
  sql.exec("CREATE TABLE b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT); CREATE TABLE gmail_files(id TEXT,batch_id TEXT,b2_id TEXT); CREATE TABLE gmail_batches(id TEXT,expires_at INTEGER)");
  const env={DB,B2_KEY_ID:"fake",B2_APPLICATION_KEY:"fake",B2_BUCKET_ID:"fake"};
  const token="a".repeat(64),cookie="baleti_admin="+token;
  sql.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(createHash("sha256").update(token).digest("hex"),clock+RETENTION*3,clock);
  const post=(path,data,c=cookie,origin=SITE)=>worker.fetch(new Request(API+path,{method:"POST",headers:{Origin:origin,Cookie:c,"Content-Type":"application/json"},body:JSON.stringify(data)}),env);
  const get=(path,c=cookie)=>worker.fetch(new Request(API+path,{headers:{Cookie:c,Origin:SITE}}),env);
  const add= (id,key=null)=>sql.prepare("INSERT INTO messages(id,prenom,contact,message,contact_id,lu,treated,attachment_file_id,attachment_name,attachment_type,attachment_size) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(id,"Test","fake@example.invalid","<script>message fictif</script>",7,1,1,key,key?"test.pdf":null,key?"application/pdf":null,key?20:null);
  add(1,"private-one");add(2,"private-two");add(3);add(4);add(5);
  sql.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run("private-one","private-one","messages/private-one","application/pdf");
  sql.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run("private-two","private-two","messages/private-two","application/pdf");
  sql.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run("published/copy","published-copy","published/copy","application/pdf");
  sql.prepare("INSERT INTO published_attachments(id,source_message_id,original_name,media_type,title,kind) VALUES('copy',1,'test.pdf','application/pdf','Exemple','document')").run();
  const row=id=>sql.prepare("SELECT * FROM messages WHERE id=?").get(id);
  const j=async r=>{assert.equal(r.status,200);return r.json();};
  const inbox=async()=> (await j(await get("/api/admin?fields=messages"))).messages.map(m=>m.id);
  const trash=async()=> (await j(await get("/api/messages/trash"))).items.map(m=>m.id);
  await t.test("Session et origine requises, identifiants validés",async()=>{
    assert.equal((await get("/api/messages/trash","")).status,401);
    assert.equal((await post("/api/messages/trash",{id:1},"")).status,401);
    assert.equal((await post("/api/messages/restore",{id:1},"")).status,401);
    assert.equal((await post("/api/messages/trash",{id:1},cookie,"https://other.invalid")).status,403);
    for(const data of [{id:0},{id:"1"},{ids:[]},{ids:[1,"2"]}])assert.equal((await post("/api/messages/trash",data)).status,400);
    assert.equal(called,0);
  });
  const original=row(1);
  await t.test("Mise en corbeille atomique, aucune action B2, invisibilité inbox et listes",async()=>{
    const r=await j(await post("/api/messages/trash",{ids:[1,1,2]}));assert.equal(r.moved,2);
    assert.deepEqual(await inbox(),[5,4,3]);assert.deepEqual(await trash(),[2,1]);
    const pg=await j(await get("/api/admin/messages"));assert.equal(pg.total,3);assert(!pg.messages.some(m=>m.id===1));
    assert.equal((await get("/api/messages/attachment?id=1")).status,404);
    assert.equal((await post("/api/messages/publish",{id:1,confirmRights:true})).status,404);
    assert.equal((await post("/api/messages/activate-contact",{id:1})).status,404);
    assert.equal((await j(await post("/api/messages/trash",{id:1}))).moved,0);
    assert.equal(called,0);assert(files.has("private-one"));
  });
  await t.test("Restauration fidèle avant expiration ; aucune prolongation involontaire",async()=>{
    clock+=10;
    assert.equal((await j(await post("/api/messages/trash",{id:1}))).moved,0);
    assert.equal(row(1).trashed_at,clock-10);
    await j(await post("/api/messages/restore",{id:1}));assert.deepEqual(row(1),original);
    assert.equal((await post("/api/messages/restore",{id:1})).status,409);
    assert.equal(called,0);
  });
  await t.test("Échéance à 30 jours, purge planifiée, aucun message actif touché",async()=>{
    await j(await post("/api/messages/trash",{id:3}));
    clock+=RETENTION-11;
    await purgeExpiredMessages(env);assert(row(2));assert(row(3));assert.equal(called,0);
    clock++;
    await worker.scheduled({cron:"17 * * * *"},env);
    assert.equal(row(2),undefined);assert(row(3));assert(row(1));assert(row(4));assert.deepEqual(deleted,["private-two"]);
    clock+=10;assert.equal((await post("/api/messages/restore",{id:3})).status,409);
    await purgeExpiredMessages(env);assert.equal(row(3),undefined);
  });
  await t.test("Suppression définitive : la restauration concurrente est bloquée, copie publiée intacte",async()=>{
    await j(await post("/api/messages/trash",{id:1}));
    const entered=new Promise(r=>enterDelete=r);
    const operation=post("/api/messages/delete",{id:1});await entered;
    assert.equal((await post("/api/messages/restore",{id:1})).status,409);
    assert.equal((await post("/api/messages/delete",{id:1})).status,409);
    releaseDelete();await j(await operation);
    assert.equal(row(1),undefined);assert(!files.has("private-one"));assert(files.has("published-copy"));
    assert.equal(sql.prepare("SELECT source_message_id FROM published_attachments WHERE id='copy'").get().source_message_id,null);
    assert(sql.prepare("SELECT * FROM b2_file_index WHERE logical_key='published/copy'").get());
  });
  await t.test("Erreur de stockage : aucune fausse confirmation, reprise automatique idempotente",async()=>{
    add(6,"private-one");sql.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run("private-one","private-one","messages/private-one","application/pdf");
    fail=true;await j(await post("/api/messages/trash",{id:6}));
    assert.equal((await post("/api/messages/delete",{id:6})).status,503);
    assert(row(6).purge_started);assert.equal((await post("/api/messages/restore",{id:6})).status,409);
    assert.equal((await post("/api/messages/delete",{id:6})).status,409);
    fail=false;clock+=901;await purgeExpiredMessages(env);
    assert.equal(row(6),undefined);assert(!sql.prepare("SELECT * FROM b2_file_index WHERE logical_key='private-one'").get());
    assert(row(4));assert(row(5));assert.deepEqual(await trash(),[]);
  });
  await t.test("Ancien client : suppression définitive explicite conservée",async()=>{await j(await post("/api/messages/delete",{id:4}));assert.equal(row(4),undefined);assert(row(5));});
  await t.test("Sélection importante et pagination : toutes les entrées restent récupérables",async()=>{
    const ids=Array.from({length:151},(_,i)=>100+i);ids.forEach(id=>add(id));
    const before=called;
    const r=await j(await post("/api/messages/trash",{ids}));assert.equal(r.moved,151);
    const first=await j(await get("/api/messages/trash")),last=await j(await get("/api/messages/trash?page=4"));
    assert.equal(first.total,151);assert.equal(first.items.length,50);assert.equal(last.items.length,1);assert.equal(last.items[0].id,100);
    assert.equal((await get("/api/messages/trash?page=0")).status,400);
    assert.deepEqual(await inbox(),[5]);assert.equal(called,before);
  });
});
test("Chromium mobile : corbeille chargée à la demande, restauration et confirmation",{skip:process.env.RUN_BROWSER_TESTS!=="1"},async()=>{
  const {chromium}=require("playwright");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1}),site="https://admin.example.invalid";
    const now=Math.floor(Date.now()/1000),messages=[{id:1,prenom:"Élodie",contact:"fake@example.invalid",message:"Message <script> fictif",date_creation:"2026-12-01 09:00:00",lu:0,treated:0,attachment_file_id:"test",attachment_name:"test.pdf"}];
    let listCalls=0,deleteCalls=0;const trash=[],errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
    await page.route("**/*",async r=>{
      const u=new URL(r.request().url()),p=u.pathname,method=r.request().method();
      if(p==="/api/admin")return r.fulfill({json:{ok:true,messages,contacts:[]}});
      if(p==="/api/messages/trash"&&method==="GET"){listCalls++;return r.fulfill({json:{ok:true,items:trash,total:trash.length,limit:50,page:1,serverTime:now,retention:2592000}});}
      if(p==="/api/messages/trash"&&method==="POST"){const item=messages.splice(0,1)[0];trash.push({...item,trashed_at:now,purge_started:null});return r.fulfill({json:{ok:true,messages,moved:1}});}
      if(p==="/api/messages/restore"){const item=trash.pop();messages.push(item);return r.fulfill({json:{ok:true,messages}});}
      if(p==="/api/messages/delete"){deleteCalls++;trash.pop();return r.fulfill({json:{ok:true,messages}});}
      if(p.startsWith("/api/"))return r.fulfill({json:{ok:true,authenticated:true}});
      const file=p.slice(1);
      if(u.origin===site&&/^[a-z0-9-]+\.(?:html|css|js)$/.test(file)&&fs.existsSync(file)){
        return r.fulfill({contentType:file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript",body:fs.readFileSync(file,"utf8").replaceAll("https://baleti-sauvage.baletisauvage.workers.dev",site)});
      }
      return r.abort();
    });
    await page.goto(site+"/admin-messages.html");
    await page.locator(".msg").first().waitFor();assert.equal(listCalls,0);
    const move=async()=>{
      await page.locator(".msg details[data-inbox-id] > summary").first().click();
      await page.locator("[data-del]").click();
      await page.locator(".ba-confirm [value=yes]").click();
      await page.getByText("Message placé à la corbeille.",{exact:true}).waitFor();
      assert.equal(deleteCalls,0);
      await page.getByRole("button",{name:"Corbeille",exact:true}).click();
      await page.locator(".trash-row summary").click();
      assert.match(await page.locator(".trash-row .sent-body").innerText(),/Message <script> fictif/);
      assert.equal(await page.locator(".trash-row script").count(),0);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    };
    await move();
    await page.getByRole("button",{name:"Restaurer",exact:true}).click();
    await page.getByText("Message restauré.",{exact:false}).waitFor();
    await page.locator('[data-mail-view="received"]').click();
    await page.locator(".msg").first().waitFor();
    // Existing inbox preserves expansion on restore.
    if(await page.locator(".msg details[data-inbox-id]").getAttribute("open")!==null)await page.locator(".msg details[data-inbox-id] > summary").click();
    await move();
    await page.getByRole("button",{name:"Supprimer définitivement",exact:true}).click();
    await page.locator(".ba-confirm [value=no]").click();assert.equal(deleteCalls,0);
    await page.getByRole("button",{name:"Supprimer définitivement",exact:true}).click();
    await page.locator(".ba-confirm [value=yes]").click();
    await page.getByText("Message supprimé définitivement.",{exact:false}).waitFor();
    assert.equal(deleteCalls,1);assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
