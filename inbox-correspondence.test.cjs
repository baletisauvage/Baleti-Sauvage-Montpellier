const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite");
const {webcrypto}=require("node:crypto");
const base="https://local.invalid",origin="https://baletisauvage.github.io";
function ui(fetch=async()=>{throw Error("Appel inattendu");}){
  const window={baletiEscape:s=>String(s??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;")};
  vm.runInNewContext(fs.readFileSync("admin-gmail.js","utf8"),{window,fetch,FormData,crypto:webcrypto});
  return window;
}
const clone=x=>JSON.parse(JSON.stringify(x));
test("Boîte de réception : priorités, 6 tris, filtre, recherche, auteurs non confondus",()=>{
  const w=ui(),m=[
    {id:1,prenom:"Élodie",contact:"elodie@example.invalid",date_creation:"2026-12-01 09:00:00",lu:0,treated:0,message:"Un message"},
    {id:2,prenom:"Martin",contact:"martin@example.invalid",date_creation:"2026-12-03 09:00:00",lu:1,treated:1,message:"Traité"},
    {id:3,prenom:"Martin",contact:"other@example.invalid",date_creation:"2026-12-02 09:00:00",lu:1,treated:0,message:"À traiter"},
    {id:4,prenom:"Élodie",contact:"ELODIE@example.invalid",date_creation:"2026-12-04 09:00:00",lu:0,treated:0,message:"Nouveau"},
  ];
  const ids=(mode,filter="all",q="")=>clone(w.baletiInboxGroups(m,mode,filter,q).flatMap(g=>g.rows.map(r=>r.id)));
  assert.deepEqual(ids("priority"),[4,1,3,2]);assert.deepEqual(ids("recent"),[4,2,3,1]);assert.deepEqual(ids("oldest"),[1,3,2,4]);
  assert.deepEqual(ids("name-asc"),[4,1,2,3]);assert.deepEqual(ids("name-desc"),[2,3,4,1]);
  const authors=w.baletiInboxGroups(m,"author");assert.equal(authors.length,3);assert.deepEqual(clone(authors.find(g=>g.key.includes("elodie")).rows.map(r=>r.id)),[4,1]);
  assert.deepEqual(ids("priority","new"),[4,1]);assert.deepEqual(ids("priority","pending"),[4,1,3]);assert.deepEqual(ids("priority","done"),[2]);
  assert.deepEqual(ids("recent","all","elodie"),[4,1]);assert.deepEqual(m.map(x=>x.id),[1,2,3,4]);
});
test("Composition : destinataires uniques, objet, personnalisation, départ individuel et arrêt si incertain",async()=>{
  const sent=[];
  const w=ui(async(url,opt)=>{
    assert.equal(url,base+"/api/admin/gmail/send");const f=opt.body;
    assert.equal(f.getAll("to").length,1);assert(!f.has("cc")&&!f.has("bcc")&&!f.has("from"));assert.match(f.get("attempt"),/^[a-f0-9-]{36}$/);
    sent.push({to:f.get("to"),body:f.get("body"),subject:f.get("subject"),files:f.getAll("attachments").length});
    return sent.length===2?Response.json({ok:false,uncertain:true,error:"Envoi incertain"},{status:502}):Response.json({ok:true,sender:"baletisauvage@gmail.com",messageId:"fake"});
  });
  assert.deepEqual(clone(w.baletiRecipientList("a@example.invalid; A@example.invalid, b@example.invalid\nc@example.invalid")),["a@example.invalid","b@example.invalid","c@example.invalid"]);
  assert.throws(()=>w.baletiRecipientList("bad@bad"),/Adresse invalide/);
  assert.throws(()=>w.baletiRecipientList(Array.from({length:26},(_,i)=>i+"@example.invalid").join(",")),/25 destinataires/);
  const out=await w.baletiSendGroup(base,{body:"Bonjour {prénom},\nRendez-vous",subject:"Balèti",files:[new File(["x"],"test.txt")],total:1,theme:"default"},["a@example.invalid","b@example.invalid","c@example.invalid"],new Map([["a@example.invalid","Alice"]]),()=>{});
  assert.equal(out.length,2);assert.equal(out[1].uncertain,true);assert.equal(sent[0].body,"Bonjour Alice,\nRendez-vous");assert.equal(sent[1].body,"Bonjour,\nRendez-vous");assert.equal(sent[0].subject,"Balèti");assert.equal(sent[0].files,1);
});
test("Destinataires : une adresse par ligne, prénoms modifiables et doublons sûrs",()=>{
  const w=ui(),rows=[{email:"ALICE@example.invalid",name:"Alice"},{email:"bob@example.invalid",name:""},{email:"alice@example.invalid",name:"Alice"},{}];
  const r=w.baletiRecipientRows(rows);
  assert.deepEqual(clone(r.list),["alice@example.invalid","bob@example.invalid"]);
  assert.equal(r.names.get("alice@example.invalid"),"Alice");
  assert.equal(r.names.get("bob@example.invalid"),"");
  assert.equal(r.duplicates,1);
  assert.equal(w.baletiPersonalBody("Bonjour {prénom},",""),"Bonjour,");
  assert.throws(()=>w.baletiRecipientRows([...rows,{email:"alice@example.invalid",name:"Autre"}]),/Deux prénoms/);
  assert.throws(()=>w.baletiRecipientRows([{name:"Alice"}]),/Renseigne/);
  assert.throws(()=>w.baletiRecipientRows([{email:"a@example.invalid,b@example.invalid"}]),/Une seule adresse/);
  assert.throws(()=>w.baletiRecipientRows([{email:"a@example.invalid,a@example.invalid"}]),/Une seule adresse/);
  assert.throws(()=>w.baletiRecipientRows([{email:"invalide"}]),/Adresse invalide/);
  assert.throws(()=>w.baletiRecipientRows([{}]),/au moins une adresse/);
  assert.throws(()=>w.baletiRecipientRows(Array.from({length:26},(_,i)=>({email:i+"@example.invalid"}))),/25 destinataires/);
});
test("Contacts : rapprochement par email, recherche sans accent et collage multiple",()=>{
  const w=ui(),d=w.baletiRecipientDirectory([{email:"ELODIE@example.invalid",name:"Élodie"}],[{email:"elodie@example.invalid",name:"Autre"},{email:"second@example.invalid",name:"Élodie"},{email:"bad",name:"Invalide"}]);
  assert.equal(d.size,2);assert.equal(d.get("elodie@example.invalid"),"Élodie");
  assert.equal(w.baletiFindRecipients(d,"elodie").length,2);
  assert.equal(w.baletiFindRecipients(d,"second@")[0].email,"second@example.invalid");
  assert.equal(w.baletiFindRecipients(d,"elodie",new Set(["elodie@example.invalid"]))[0].email,"second@example.invalid");
  assert.deepEqual(clone(w.baletiPastedRecipients("ELODIE@example.invalid; new@example.invalid, new@example.invalid",[{email:"elodie@example.invalid"}])),["new@example.invalid"]);
  assert.throws(()=>w.baletiPastedRecipients("new@example.invalid;bad",[]),/Adresse invalide/);
  assert.throws(()=>w.baletiPastedRecipients("new@example.invalid",Array.from({length:25},(_,i)=>({email:i+"@example.invalid"}))),/25 destinataires/);
});
test("Liste à cocher : ordre alphabétique, recherche, sélection persistante et limite sans ajout partiel",()=>{
  const w=ui(),d=w.baletiRecipientDirectory([],[
    {email:"zoe@example.invalid",name:"Zoé"},{email:"elodie@example.invalid",name:"Élodie"},
    {email:"alice@example.invalid",name:"Alice"},{email:"ELODIE@example.invalid",name:"Autre"},
    {email:"bad",name:"Invalide"}]);
  const all=clone(w.baletiChecklistContacts(d));
  assert.deepEqual(all.map(p=>p.name),["Alice","Élodie","Zoé"]);
  assert.deepEqual(clone(w.baletiChecklistContacts(d,"elodie")),[{email:"elodie@example.invalid",name:"Élodie"}]);
  assert.equal(w.baletiChecklistContacts(d,"zoe@").length,1);
  let rows=[{email:"elodie@example.invalid",name:"Lodie",preserveName:true},{email:"new@example.invalid",name:"Nouvelle"},{email:"",name:""}];
  rows=w.baletiChangeContactSelection(rows,["alice@example.invalid","elodie@example.invalid"],true,d);
  assert.deepEqual(clone(rows),[{email:"elodie@example.invalid",name:"Lodie",preserveName:true},{email:"new@example.invalid",name:"Nouvelle"},{email:"alice@example.invalid",name:"Alice"}]);
  const visible=w.baletiChecklistContacts(d,"zoe").map(p=>p.email);
  rows=w.baletiChangeContactSelection(rows,visible,true,d);
  assert.equal(rows.length,4);assert.equal(w.baletiRecipientRows(rows).names.get("elodie@example.invalid"),"Lodie");
  rows=w.baletiChangeContactSelection(rows,visible,false,d);assert.equal(rows.length,3);
  assert.equal(w.baletiChangeContactSelection(rows,["not-a-contact@example.invalid"],true,d).length,3);
  const large=new Map(Array.from({length:26},(_,i)=>[i+"@example.invalid","Personne "+i]));
  const full=w.baletiChangeContactSelection([],Array.from(large.keys()).slice(0,25),true,large);
  assert.equal(full.length,25);
  assert.throws(()=>w.baletiChangeContactSelection(full,[...large.keys()],true,large),/25 destinataires maximum/);
  assert.equal(full.length,25);
  assert.throws(()=>w.baletiChangeContactSelection([],Array.from(large.keys()),true,large),/25 destinataires maximum/);
  assert.equal(w.baletiChangeContactSelection(full,[...large.keys()].slice(0,2),false,large).length,23);
});
test("Historique D1 privé, objet RFC 2047, refus doublons et contacts sans consentement",async()=>{
  const sql=new DatabaseSync(":memory:");class Q{
    constructor(q,args=[]){this.q=q;this.args=args;}bind(...a){return new Q(this.q,a);}
    async first(){return sql.prepare(this.q).get(...this.args)||null;}async all(){return {results:sql.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(sql.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB={prepare:q=>new Q(q),async batch(qs){sql.exec("BEGIN");try{const r=[];for(const q of qs)r.push(await q.run());sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}};
  const env={DB,ADMIN_PASSWORD:"fake-local",GMAIL_PERSONAL_CLIENT_ID:"fake",GMAIL_PERSONAL_CLIENT_SECRET:"fake",GMAIL_PERSONAL_REFRESH_TOKEN:"fake",GMAIL_PERSONAL_ACCOUNT_SUB:"fake-sub"};
  const {default:worker}=await import("./worker.js");let cookie="",sends=0,raw="",mode="ok";
  const old=global.fetch;
  global.fetch=async(url,opt={})=>{
    if(url==="https://oauth2.googleapis.com/token")return Response.json({access_token:"fake",token_type:"Bearer"});
    if(url==="https://openidconnect.googleapis.com/v1/userinfo")return Response.json({email:"baletisauvage@gmail.com",email_verified:true,sub:"fake-sub"});
    if(String(url).includes("/messages/send")){sends++;raw=await new Response(opt.body).text();if(mode==="unknown")throw Error("network");return Response.json({id:"mock-"+sends});}
    throw Error("Appel inattendu "+url);
  };
  const get=path=>worker.fetch(new Request(base+path,{headers:{Cookie:cookie}}),env);
  const post=(path,b,type)=>worker.fetch(new Request(base+path,{method:"POST",headers:{Origin:origin,Cookie:cookie,...(type?{"Content-Type":type}:{})},body:b}),env);
  const send=(attempt,to,subject)=>{const f=new FormData();f.append("attempt",attempt);f.append("to",to);f.append("subject",subject);f.append("body","Texte privé");return post("/api/admin/gmail/send",f);};
  try{
    assert.equal((await get("/api/admin/gmail/history")).status,401);
    assert.equal((await post("/api/admin/gmail/contact",JSON.stringify({email:"new@example.invalid"}),"application/json")).status,401);
    const login=await post("/api/login",JSON.stringify({password:"fake-local"}),"application/json");assert.equal(login.status,200);cookie=login.headers.get("set-cookie").split(";")[0];
    const id=webcrypto.randomUUID();
    assert.equal((await send(id,"one@example.invalid","Événement Balèti")).status,200);
    assert.equal(raw.split("\r\n")[0],"From: =?UTF-8?B?"+Buffer.from("Balèti Sauvage Montpellier").toString("base64")+"?= <baletisauvage@gmail.com>");assert.equal(raw.split("\r\n")[1],"To: one@example.invalid");assert.match(raw,/Subject: =\?UTF-8\?B\?/);assert(!/\r\n(?:Cc|Bcc):/.test(raw));
    assert.equal((await send(id,"one@example.invalid","Événement Balèti")).status,409);assert.equal(sends,1);
    assert.equal((await send(webcrypto.randomUUID(),"two@example.invalid","Injection\r\nBcc: other@example.invalid")).status,400);assert.equal(sends,1);
    mode="unknown";assert.equal((await send(webcrypto.randomUUID(),"two@example.invalid","Sujet")).status,502);assert.equal(sends,2);
    const r=await get("/api/admin/gmail/history");assert.equal(r.status,200);const j=await r.json();assert.equal(j.entries.length,2);assert.deepEqual(j.entries.map(x=>x.state),["uncertain","sent"]);assert(!JSON.stringify(j).includes("gmail_id"));
    const detail=await (await get("/api/admin/gmail/history?id="+j.entries[1].id)).json();assert.equal(detail.entry.body,"Texte privé");
    assert.equal((await (await get("/api/admin/gmail/history?q=one%40example.invalid")).json()).entries.length,1);
    assert.equal((await (await get("/api/admin?fields=messages,contacts")).json()).messages.length,0);
    const contact=()=>post("/api/admin/gmail/contact",JSON.stringify({email:"new@example.invalid",prenom:"Nouvelle"}),"application/json");
    assert.equal((await contact()).status,200);assert.equal((await contact()).status,200);
    const rows=sql.prepare("SELECT email,active,consent FROM contacts").all();assert.equal(rows.length,1);assert.equal(rows[0].active,0);assert.equal(rows[0].consent,0);
    const bad=await worker.fetch(new Request(base+"/api/admin/gmail/contact",{method:"POST",headers:{Origin:"https://other.invalid",Cookie:cookie,"Content-Type":"application/json"},body:'{"email":"other@example.invalid"}'}),env);assert.equal(bad.status,403);
    const pub=await worker.fetch(new Request(base+"/api/public"),env);assert.equal(pub.status,200);assert(!(await pub.text()).includes("Texte privé"));
  }finally{global.fetch=old;sql.close();}
});
test("Les pages d’administration compilent et les commandes principales sont présentes",()=>{
  for(const name of ["admin-messages.html","admin-contacts.html"]){
    const src=fs.readFileSync(name,"utf8");for(const m of src.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script\s*>/g))assert.doesNotThrow(()=>new Function(m[1]));
    assert.match(src,/admin-gmail\.js\?v=mail-plain-20270102/);
    assert.match(src,/baletiOpenComposer/);
  }
  const src=fs.readFileSync("admin-messages.html","utf8");assert.match(src,/id="inboxSort"/);assert.match(src,/data-inbox="new"/);assert.match(src,/id="sentView"/);assert.match(src,/id="bulkMail"/);assert.match(src,/localStorage\.setItem\("baleti-inbox-sort"/);
});
test("Chromium : liste compacte, tri mémorisé, nouveau message, envoi groupé et onglet Envoyés",{skip:process.env.RUN_BROWSER_TESTS!=="1"},async()=>{
  const {chromium}=require("playwright");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    const page=await browser.newPage({viewport:{width:720,height:920}}),site="https://admin.example.invalid",sent=[];
    const messages=[
      {id:1,prenom:"Élodie",contact:"elodie@example.invalid",message:"Question",date_creation:"2026-12-01 09:00:00",lu:0,treated:0},
      {id:2,prenom:"Camille",contact:"camille@example.invalid",message:"Bonjour",date_creation:"2026-12-03 09:00:00",lu:0,treated:0},
      {id:3,prenom:"Martin",contact:"martin@example.invalid",message:"Traité",date_creation:"2026-12-02 09:00:00",lu:1,treated:1}
    ];
    await page.route("**/*",async r=>{
      const u=new URL(r.request().url()),p=u.pathname;
      if(p==="/api/admin/gmail/send"){
        const raw=r.request().postDataBuffer().toString("utf8");sent.push(raw);
        return r.fulfill({json:{ok:true,sender:"baletisauvage@gmail.com",messageId:"fake"}});
      }
      if(p==="/api/admin/gmail/history"){
        if(u.searchParams.has("id"))return r.fulfill({json:{ok:true,entry:{body:"Message test"}}});
        return r.fulfill({json:{ok:true,entries:[{id:1,recipient:"camille@example.invalid",subject:"Balèti",preview:"Message",state:"sent",created_at:Date.now(),attachments:0}],next:null}});
      }
      if(p==="/api/admin")return r.fulfill({json:{ok:true,messages,contacts:[]}});
      if(p==="/api/admin/gmail/theme")return r.fulfill({json:{ok:true,background:null}});
      if(p.startsWith("/api/"))return r.fulfill({json:{ok:true,authenticated:true}});
      const file=p.slice(1);
      if(u.origin===site&&/^[a-z0-9-]+\.(?:html|css|js)$/.test(file)&&fs.existsSync(file)){
        const content=fs.readFileSync(file,"utf8").replaceAll("https://baleti-sauvage.baletisauvage.workers.dev",site);
        return r.fulfill({contentType:file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript",body:content});
      }
      return r.abort();
    });
    await page.goto(site+"/admin-messages.html");
    await page.getByText("Nouveaux messages (2)",{exact:true}).waitFor();
    assert.equal(await page.locator('[data-inbox-group="priority:done"]').getAttribute("open"),null);
    await page.locator("#inboxSort").selectOption("recent");
    assert.equal(await page.locator(".msg .inbox-name").first().innerText(),"● Camille");
    await page.reload();await page.locator(".msg").first().waitFor();assert.equal(await page.locator("#inboxSort").inputValue(),"recent");
    await page.locator("#newMessage").click();
    await page.locator("#baletiComposer").waitFor();
    assert.equal(await page.locator("[data-compose-contact]").count(),3);
    const elodie=page.getByRole("checkbox",{name:"Élodie — elodie@example.invalid"});
    const camilleCheck=page.getByRole("checkbox",{name:"Camille — camille@example.invalid"});
    await elodie.check();await page.locator("[data-contact-search]").fill("camille");await camilleCheck.check();
    await page.locator("[data-contact-search]").fill("");assert(await elodie.isChecked());assert(await camilleCheck.isChecked());
    await page.getByRole("checkbox",{name:"Martin — martin@example.invalid"}).check();
    await page.locator("[data-contact-search]").fill("martin");await page.locator("[data-contact-uncheck-visible]").click();await page.locator("[data-contact-search]").fill("");
    assert(!(await page.getByRole("checkbox",{name:"Martin — martin@example.invalid"}).isChecked()));
    assert.equal(await page.locator("[data-recipient-email]").count(),2);
    await page.locator("[data-recipient-summary]").click();
    const names=await page.locator("[data-recipient-name]").evaluateAll(inputs=>inputs.map(i=>i.value));
    await page.locator("[data-recipient-name]").nth(names.indexOf("Élodie")).fill("Lodie");
    await page.locator("[data-recipient-add]").click();
    await page.locator("[data-recipient-email]").last().fill("new@example.invalid");
    assert.equal(await page.locator("[data-recipient-email]").count(),3);
    await page.locator("[data-recipient-remove]").last().click();
    assert(await elodie.isChecked());assert(await camilleCheck.isChecked());
    await page.locator("#baletiComposer textarea[aria-label='Message']").fill("Bonjour {prénom}, test");
    await page.locator("#baletiComposer [data-channel='gmail']").click();
    await page.getByText("2 sur 2 envoi(s) confirmé(s).",{exact:true}).waitFor();assert.equal(sent.length,2);
    const e=sent.find(s=>s.includes("elodie@example.invalid")),c=sent.find(s=>s.includes("camille@example.invalid"));
    assert(e&&c);assert.match(e,/name="theme"\r\n\r\nplain/);assert.match(c,/name="theme"\r\n\r\nplain/);assert(!e.includes("camille@example.invalid"));assert(!c.includes("elodie@example.invalid"));assert(e.includes("Bonjour Lodie, test"));assert(c.includes("Bonjour Camille, test"));
    assert(!(await elodie.isChecked()));assert(!(await camilleCheck.isChecked()));
    await page.locator("[data-compose-close]").click();await page.locator('[data-mail-view="sent"]').click();
    await page.locator(".sent-row").first().click();await page.getByText("Message test",{exact:true}).waitFor();
  }finally{await browser.close();}
});
