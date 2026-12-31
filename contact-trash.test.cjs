const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const fs=require("node:fs");
const SITE="https://baletisauvage.github.io",API="https://test.invalid";
const sha=x=>createHash("sha256").update(x).digest("hex");
test("Corbeille contacts : Worker réel, SQLite, consentement et historique",async t=>{
  const sql=new DatabaseSync(":memory:");
  class Q{
    constructor(q,args=[]){this.q=q;this.args=args;}
    bind(...args){return new Q(this.q,args);}
    async first(){return sql.prepare(this.q).get(...this.args)||null;}
    async all(){return {results:sql.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(sql.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB={prepare:q=>new Q(q),async batch(qs){
    sql.exec("BEGIN");try{const results=qs.map(q=>({meta:{changes:Number(sql.prepare(q.q).run(...q.args).changes)}}));sql.exec("COMMIT");return results;}
    catch(e){sql.exec("ROLLBACK");throw e;}
  }};
  const {default:worker}=await import("./worker.js");
  const {ensureInitialized}=await import("./worker/database.js");
  const {RETENTION,purgeExpiredContacts}=await import("./worker/contact-trash.js");
  const oldFetch=global.fetch,oldNow=Date.now;
  let clock=Date.UTC(2026,11,30)/1000,network=0;
  Date.now=()=>clock*1000;
  global.fetch=async()=>{network++;throw Error("Réseau interdit");};
  t.after(()=>{global.fetch=oldFetch;Date.now=oldNow;sql.close();assert.equal(network,0);});
  await ensureInitialized(DB);
  sql.exec("CREATE TABLE gmail_files(id TEXT,batch_id TEXT,b2_id TEXT); CREATE TABLE gmail_batches(id TEXT,expires_at INTEGER)");
  const env={DB,CONTACT_OPTIN_MODE:"direct"};
  const token="a".repeat(64),cookie="baleti_admin="+token;
  sql.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(sha(token),clock+RETENTION*3,clock);
  const post=(path,data,c=cookie,origin=SITE)=>worker.fetch(new Request(API+path,{method:"POST",headers:{Origin:origin,Cookie:c,"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.1"},body:JSON.stringify(data)}),env);
  const get=(path,c=cookie)=>worker.fetch(new Request(API+path,{headers:{Cookie:c,Origin:SITE}}),env);
  const htmlPost=(path,token)=>worker.fetch(new Request(API+path,{method:"POST",headers:{Origin:API,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({token})}),env);
  const add=(id,email,telephone="",active=1,approval="approved",consent=1)=>sql.prepare("INSERT INTO contacts(id,prenom,nom,email,telephone,active,approval_status,consent) VALUES(?,?,?,?,?,?,?,?)").run(id,"Alice "+id,"<test>",email,telephone,active,approval,consent);
  add(1,"alice@example.invalid","0600010203");
  add(2,"pending@example.invalid","",0,"pending");
  add(3,"rejected@example.invalid","",0,"rejected");
  add(4,"other@example.invalid");
  add(5,"race@example.invalid");
  sql.prepare("INSERT INTO messages(id,prenom,contact,message,contact_id) VALUES(?,?,?,?,?)").run(1,"Alice","old@example.invalid","Ancien message conservé",1);
  sql.prepare("INSERT INTO messages(id,prenom,contact,message) VALUES(?,?,?,?)").run(2,"Alice"," ALICE@example.invalid ","Historique adresse");
  sql.prepare("INSERT INTO messages(id,prenom,contact,message) VALUES(?,?,?,?)").run(3,"Alice","+33\u202f6\u202f00\u202f01\u202f02\u202f03","Historique téléphone");
  sql.prepare("INSERT INTO messages(id,prenom,contact,message) VALUES(?,?,?,?)").run(4,"Autre","other@example.invalid","Autre message");
  const history=sql.prepare("SELECT * FROM messages ORDER BY id").all();
  const row=id=>sql.prepare("SELECT * FROM contacts WHERE id=?").get(id);
  const j=async r=>{assert.equal(r.status,200);return r.json();};
  const data=async()=>j(await get("/api/admin?fields=contacts,messages"));
  const trash=async()=>j(await get("/api/contacts/trash"));
  const optin=(t,email)=>sql.prepare("INSERT INTO contact_optin_tokens VALUES(?,?,?,?,?,?)").run(sha(t),email,"Alice","0600010203",clock+RETENTION,clock);
  const oldOptin="b".repeat(64);optin(oldOptin,"alice@example.invalid");
  await t.test("Authentification, origine, identifiants",async()=>{
    assert.equal((await get("/api/contacts/trash","")).status,401);
    for(const route of ["/api/contacts/trash","/api/contacts/restore","/api/contacts/purge"]){
      assert.equal((await post(route,{id:1},"")).status,401);
      assert.equal((await post(route,{id:1},cookie,"https://other.invalid")).status,403);
      for(const id of [0,"1",-1,1.5,null])assert.equal((await post(route,{id})).status,400);
    }
    assert.equal((await post("/api/contacts/trash",{ids:[]})).status,400);
    assert.equal((await get("/api/contacts/trash?page=0")).status,400);
    assert.equal((await post("/api/contacts/purge",{id:4})).status,409);
  });
  const original=row(1);
  const expected=Object.fromEntries(["prenom","nom","email","telephone","updated_at"].map(k=>[k,String(original[k]??"")]));
  await t.test("Archivage : désactivation, données préservées, exclusion des suggestions de messages",async()=>{
    assert.equal((await j(await post("/api/contacts/trash",{ids:[1,1,2]}))).moved,2);
    assert.equal(row(1).active,0);
    for(const k of ["id","prenom","nom","email","telephone","approval_status","consent","created_at"])assert.equal(row(1)[k],original[k]);
    const d=await data();
    assert.deepEqual(d.contacts.map(c=>c.id),[5,4,3]);
    assert.deepEqual(d.messages.filter(m=>m.contact_trashed).map(m=>m.id),[3,2,1]);
    assert.equal(d.messages.length,4);assert.deepEqual(sql.prepare("SELECT * FROM messages ORDER BY id").all(),history);
    assert.deepEqual((await trash()).items.map(c=>c.id),[2,1]);
    const paginated=await j(await get("/api/admin/messages"));assert.deepEqual(paginated.messages.filter(m=>m.contact_trashed).map(m=>m.id),[3,2,1]);
    assert.equal((await post("/api/express/identify",{contact:"alice@example.invalid"},"")).status,404);
    assert.equal((await post("/api/express/identify",{contact:"+33 6 00 01 02 03"},"")).status,404);
    assert.equal((await post("/api/messages/activate-contact",{id:1})).status,409);
    assert.equal((await post("/api/messages/activate-contact",{id:3})).status,409);
    assert.equal((await post("/api/admin/gmail/contact",{email:"ALICE@example.invalid",prenom:"Autre"})).status,409);
    assert.equal((await post("/api/admin/contacts/save",{...expected,expected,id:1})).status,404);
    assert.equal((await post("/api/admin/contacts/save",{prenom:"Dup",nom:"",email:"alice@example.invalid",telephone:""})).status,409);
    assert.equal((await post("/api/contacts/approve",{id:2})).status,409);
    assert.equal((await post("/api/contacts/reject",{id:2})).status,409);
    assert.equal((await post("/api/contacts",{prenom:"Doublon",email:"ALICE@example.invalid",telephone:"",consent:true},"")).status,200);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM contacts").get().n,5);
    assert.equal(row(1).active,0);
    assert.equal((await htmlPost("/api/contacts/confirm",oldOptin)).status,410);
    assert.equal((await j(await post("/api/contacts/trash",{id:1}))).moved,0);
  });
  await t.test("Désinscription confirmée en corbeille annule une demande en attente",async()=>{
    const unsub="c".repeat(64);
    sql.prepare("INSERT INTO unsubscribe_tokens VALUES(?,?,?,?)").run(sha(unsub),"pending@example.invalid",clock+600,clock);
    assert.equal((await htmlPost("/api/contacts/unsubscribe/confirm",unsub)).status,200);
    assert.equal(row(2).approval_status,"approved");assert.equal(row(2).consent,0);assert.equal(row(2).active,0);
  });
  await t.test("Restauration : ID et coordonnées conservés, consentement frais et modéré",async()=>{
    clock+=10;
    const late="d".repeat(64);optin(late,"alice@example.invalid");
    assert.equal((await htmlPost("/api/contacts/confirm",late)).status,410);
    assert.equal((await j(await post("/api/contacts/restore",{id:1}))).contacts.find(c=>c.id===1).active,0);
    assert.equal(row(1).trashed_at,null);assert.equal(row(1).active,0);assert.equal(row(1).consent,0);
    assert.equal((await htmlPost("/api/contacts/confirm",late)).status,410);
    assert.equal((await post("/api/contacts/restore",{id:1})).status,409);
    assert.equal((await post("/api/contacts/purge",{id:1})).status,409);
    assert((await data()).messages.every(m=>!m.contact_trashed));
    assert.deepEqual(sql.prepare("SELECT * FROM messages ORDER BY id").all(),history);
    assert.equal((await post("/api/contacts",{prenom:"Alice",email:"alice@example.invalid",telephone:"0600010203",consent:true},"")).status,200);
    assert.equal(row(1).approval_status,"pending");assert.equal(row(1).active,0);assert.equal(row(1).consent,1);
    assert.equal((await post("/api/contacts/approve",{id:1})).status,200);assert.equal(row(1).active,1);
    await j(await post("/api/contacts/trash",{id:3}));await j(await post("/api/contacts/restore",{id:3}));assert.equal(row(3).approval_status,"rejected");assert.equal(row(3).active,0);
  });
  await t.test("Échéance 30 jours et purge planifiée : autres contacts et messages intacts",async()=>{
    clock+=RETENTION-11;
    await purgeExpiredContacts(DB);assert(row(2));assert(row(1));assert(row(4));
    clock++;
    assert.equal((await post("/api/contacts/restore",{id:2})).status,409);
    await worker.scheduled({cron:"17 * * * *"},env);
    assert.equal(row(2),undefined);assert(row(1));assert(row(3));assert(row(4));
    assert.deepEqual(sql.prepare("SELECT * FROM messages ORDER BY id").all(),history);
  });
  await t.test("Restauration et purge concurrentes : un seul résultat possible",async()=>{
    await j(await post("/api/contacts/trash",{id:5}));
    const statuses=(await Promise.all([post("/api/contacts/restore",{id:5}),post("/api/contacts/purge",{id:5})])).map(r=>r.status).sort();
    assert.deepEqual(statuses,[200,409]);
    if(row(5))assert.equal(row(5).trashed_at,null);
  });
  await t.test("Suppression définitive explicite, lien historique intact, sélection importante paginée",async()=>{
    await j(await post("/api/contacts/trash",{id:1}));
    const late="e".repeat(64);optin(late,"alice@example.invalid");
    await j(await post("/api/contacts/purge",{id:1}));
    assert.equal(row(1),undefined);assert.equal((await htmlPost("/api/contacts/confirm",late)).status,410);
    assert.deepEqual(sql.prepare("SELECT * FROM messages ORDER BY id").all(),history);
    const ids=Array.from({length:151},(_,i)=>100+i);ids.forEach(id=>add(id,id+"@example.invalid"));
    assert.equal((await j(await post("/api/contacts/trash",{ids}))).moved,151);
    const first=await trash(),last=await j(await get("/api/contacts/trash?page=4"));
    assert.equal(first.total,151);assert.equal(first.items.length,50);assert.equal(last.items.length,1);
    assert(row(4));
  });
});

test("Chromium mobile : corbeille des contacts, destinataires exclus, restauration et purge",{skip:process.env.RUN_BROWSER_TESTS!=="1"},async()=>{
  const {chromium}=require("playwright");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1}),site="https://admin.example.invalid";
    const now=Math.floor(Date.now()/1000),alice={id:1,prenom:"Alice",nom:"<test>",email:"alice@example.invalid",telephone:"0600010203",active:1,approval_status:"approved",updated_at:"2026-12-01 09:00:00"},other={id:2,prenom:"Basile",nom:"",email:"basile@example.invalid",telephone:"",active:1,approval_status:"approved"};
    let archived=false,purged=false,restored=false,listCalls=0,purgeCalls=0;const errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
    const data=()=>({ok:true,contacts:archived||purged?[other]:[{...alice,active:restored?0:1},other],messages:[
      {id:1,prenom:"Alice",contact:"alice@example.invalid",contact_id:1,message:"Question",date_creation:"2026-12-01 09:00:00",lu:0,treated:0,contact_trashed:archived?1:0},
      {id:2,prenom:"Basile",contact:"basile@example.invalid",message:"Autre",date_creation:"2026-12-02 09:00:00",lu:0,treated:0,contact_trashed:0},
    ]});
    await page.route("**/*",async r=>{
      const u=new URL(r.request().url()),p=u.pathname,method=r.request().method();
      if(p==="/api/admin")return r.fulfill({json:data()});
      if(p==="/api/contacts/trash"&&method==="GET"){listCalls++;return r.fulfill({json:{ok:true,items:archived?[{...alice,trashed_at:now}]:[],total:archived?1:0,limit:50,page:1,serverTime:now,retention:2592000}});}
      if(p==="/api/contacts/trash"&&method==="POST"){archived=true;return r.fulfill({json:{...data(),moved:1}});}
      if(p==="/api/contacts/restore"){archived=false;restored=true;return r.fulfill({json:data()});}
      if(p==="/api/contacts/purge"){purgeCalls++;archived=false;purged=true;return r.fulfill({json:data()});}
      if(p.startsWith("/api/"))return r.fulfill({json:{ok:true,authenticated:true}});
      const file=p.slice(1);
      if(u.origin===site&&/^[a-z0-9-]+\.(?:html|css|js)$/.test(file)&&fs.existsSync(file)){
        return r.fulfill({contentType:file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript",body:fs.readFileSync(file,"utf8").replaceAll("https://baleti-sauvage.baletisauvage.workers.dev",site)});
      }
      return r.abort();
    });
    const checkWidth=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const move=async()=>{
      const row=page.locator("#list .contact").filter({hasText:"Alice"});
      await row.waitFor();const detail=row.locator("details[data-row]");
      if(await detail.getAttribute("open")===null)await detail.locator(":scope > summary").click();
      await row.locator("[data-del]").click();await page.locator(".ba-confirm [value=yes]").click();
      await page.getByText("Fiche placée à la corbeille. Les messages sont conservés.",{exact:true}).waitFor();
      assert.equal(await page.locator("#list .contact").filter({hasText:"Alice"}).count(),0);
    };
    await page.goto(site+"/admin-contacts.html");
    await page.locator("#list .contact").first().waitFor();assert.equal(listCalls,0);await checkWidth();
    await move();assert.equal(listCalls,0);assert.equal(purgeCalls,0);
    await page.locator("#contactTrashToggle").click();
    await page.locator(".trash-contact summary").click();await checkWidth();
    assert.match(await page.locator(".trash-contact").innerText(),/Alice <test>/);
    assert.equal(await page.locator(".trash-contact test").count(),0);
    // Verify a friend's historic messages remain in the inbox but the archived
    // contact does not enter the composer or selected-recipient list.
    await page.goto(site+"/admin-messages.html");
    await page.locator(".msg").first().waitFor();
    await page.locator('.msg details[data-inbox-id="1"] > summary').click();
    await page.getByText("Contact en corbeille — restaurer dans CONTACTS.",{exact:true}).waitFor();
    assert.equal(await page.locator('.msg details[data-inbox-id="1"] [data-activate]').count(),0);
    await page.locator("#selectAllMessages").check();
    assert(await page.locator("#bulkMail").isHidden());
    await page.locator("#newMessage").click();
    await page.locator("#baletiComposer").waitFor();
    assert.equal(await page.locator("[data-compose-contact]").count(),1);
    assert.equal(await page.locator("[data-compose-contact]").getAttribute("aria-label"),"Basile — basile@example.invalid");
    await page.locator("[data-compose-close]").click();
    await page.goto(site+"/admin-contacts.html");
    await page.locator("#list .contact").first().waitFor();
    assert.equal(await page.locator("#list .contact").filter({hasText:"Alice"}).count(),0);
    await page.locator("#contactTrashToggle").click();await page.locator(".trash-contact summary").click();
    await page.locator("[data-contact-restore]").click();
    await page.getByText("Fiche restaurée sans réabonnement.",{exact:false}).waitFor();
    await page.locator('[data-filter="all"]').click();
    const row=page.locator("#list .contact").filter({hasText:"Alice"});
    await row.waitFor();assert.match(await row.innerText(),/Inactif/);
    await move();await page.locator("#contactTrashToggle").click();await page.locator(".trash-contact summary").click();
    await page.locator("[data-contact-purge]").click();await page.locator(".ba-confirm [value=no]").click();assert.equal(purgeCalls,0);
    await page.locator("[data-contact-purge]").click();await page.locator(".ba-confirm [value=yes]").click();
    await page.getByText("Fiche supprimée définitivement.",{exact:false}).waitFor();
    assert.equal(purgeCalls,1);assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
