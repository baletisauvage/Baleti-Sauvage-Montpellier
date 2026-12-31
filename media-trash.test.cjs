const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const SITE="https://baletisauvage.github.io",API="https://test-local.invalid";
const pubVideo="11111111-1111-1111-1111-111111111111",pubDoc="22222222-2222-2222-2222-222222222222",pubPhoto="33333333-3333-3333-3333-333333333333";
const mp4="v71-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.mp4",yt="ABCDEFGHIJK";
const video={fichier:mp4,direct:true,titre:"MP4 témoin",dateVideo:"2026-01-02",evenement:"Bal fictif",visible:true,principale:true,ajouteLe:"2026-01-02"};
const link={youtubeId:yt,titre:"Lien témoin",dateVideo:"2025-01-01",visible:false,principale:false,evenement:"Archive"};
const doc={fichier:"papier.pdf",titre:"Document témoin",nomOriginal:"Original.pdf",datePapier:"2026-01-01",visible:false,taille:100,ajouteLe:"2026-01-02"};
test("Worker réel : corbeille vidéo et document, D1 et B2 simulés",async t=>{
  const sql=new DatabaseSync(":memory:");
  class Q{
    constructor(q,args=[]){this.q=q;this.args=args;}
    bind(...args){return new Q(this.q,args);}
    async first(){return sql.prepare(this.q).get(...this.args)||null;}
    async all(){return {results:sql.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(sql.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB={prepare:q=>new Q(q),async batch(qs){sql.exec("BEGIN");try{const r=qs.map(q=>({meta:{changes:Number(sql.prepare(q.q).run(...q.args).changes)}}));sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}};
  const {default:worker}=await import("./worker.js"),{ensureInitialized}=await import("./worker/database.js"),{RETENTION,purgeExpiredMedia}=await import("./worker/media-trash.js");
  const originalFetch=global.fetch,originalNow=Date.now;
  let clock=Date.UTC(2026,11,30)/1000,failB2=false,unexpected=0;
  Date.now=()=>clock*1000;
  const objects=new Map(),deleted=[],requests=[];
  const vids=[video,link,{...link,youtubeId:"DUPLICATE00",titre:"Doublon 1"},{...link,youtubeId:"DUPLICATE00",titre:"Doublon 2"},{...video,fichier:"retry.mp4",titre:"Reprise"},{...video,fichier:"changed.mp4",titre:"Version changée"}];
  global.fetch=async (url,opt={})=>{
    const u=new URL(String(url));requests.push(u.pathname);
    if(u.hostname==="api.github.com"&&u.pathname.endsWith("/contents/videos/videos.json")&&(!opt.method||opt.method==="GET"))
      return Response.json({sha:"github-original",content:Buffer.from(JSON.stringify(vids)).toString("base64")});
    if(u.pathname.endsWith("/b2_authorize_account"))return Response.json({authorizationToken:"fake",apiInfo:{storageApi:{apiUrl:"https://fake-b2.invalid",allowed:{bucketId:"fake"}}}});
    if(u.pathname.endsWith("/b2_download_file_by_id")){
      const obj=objects.get(u.searchParams.get("fileId"));return obj?new Response(obj.bytes):Response.json({code:"file_not_present"},{status:404});
    }
    if(u.pathname.endsWith("/b2_delete_file_version")){
      const {fileId,fileName}=JSON.parse(opt.body),obj=objects.get(fileId);
      if(failB2)return Response.json({code:"unavailable"},{status:503});
      if(!obj)return Response.json({code:"file_not_present"},{status:400});
      assert.equal(fileName,obj.name);objects.delete(fileId);deleted.push(fileId);return Response.json({});
    }
    unexpected++;throw Error("Appel externe interdit "+url);
  };
  t.after(()=>{global.fetch=originalFetch;Date.now=originalNow;sql.close();assert.equal(unexpected,0);});
  await ensureInitialized(DB);
  sql.exec("CREATE TABLE staging_gallery_manifests(path TEXT PRIMARY KEY,content TEXT NOT NULL,revision INTEGER NOT NULL); CREATE TABLE b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT); CREATE TABLE gmail_files(id TEXT,batch_id TEXT,b2_id TEXT); CREATE TABLE gmail_batches(id TEXT,expires_at INTEGER)");
  sql.prepare("INSERT INTO staging_gallery_manifests VALUES(?,?,1)").run("photos/photos.json","[]");
  sql.prepare("INSERT INTO staging_gallery_manifests VALUES(?,?,1)").run("papiers/papiers.json",JSON.stringify([doc,{...doc,fichier:"legacy.txt",titre:"Ancien GitHub",visible:true}]));
  function obj(key,id,name,mime){objects.set(id,{name,bytes:Buffer.from("fake "+id)});sql.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run(key,id,name,mime);}
  obj("media:videos:"+mp4,"v-exact","media/videos/"+mp4,"video/mp4");
  obj("media:videos:retry.mp4","v-retry","media/videos/retry.mp4","video/mp4");
  obj("media:videos:changed.mp4","v-changed","media/videos/changed.mp4","video/mp4");
  obj("media:papiers:papier.pdf","doc-exact","media/papiers/papier.pdf","application/pdf");
  sql.prepare("INSERT INTO messages(id,prenom,contact,message,attachment_file_id,attachment_name,attachment_type,attachment_size) VALUES(1,'Test','fake@example.invalid','Original','original-v','original.mp4','video/mp4',20),(2,'Test','fake@example.invalid','Original','original-d','original.pdf','application/pdf',20)").run();
  obj("original-v","original-video","messages/original-v","video/mp4");obj("original-d","original-doc","messages/original-d","application/pdf");
  const insertPub=sql.prepare("INSERT INTO published_attachments(id,source_message_id,original_name,media_type,title,kind,published_at,date_media,credit,visible,principale) VALUES(?,?,?,?,?,?,'2026-01-01','2026-01-01','Crédit',?,1)");
  insertPub.run(pubVideo,1,"original.mp4","video/mp4","Publication vidéo","video",1);
  insertPub.run(pubDoc,2,"original.pdf","application/pdf","Publication document","document",1);
  insertPub.run(pubPhoto,null,"photo.jpg","image/jpeg","Photo","photo",1);
  obj("published/"+pubVideo,"pub-v","published/"+pubVideo,"video/mp4");obj("published/"+pubDoc,"pub-d","published/"+pubDoc,"application/pdf");
  const env={DB,GITHUB_TOKEN:"fake",B2_KEY_ID:"fake",B2_APPLICATION_KEY:"fake",B2_BUCKET_ID:"fake"};
  const token="a".repeat(64),cookie="baleti_admin="+token;
  sql.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(createHash("sha256").update(token).digest("hex"),clock+RETENTION*5,clock);
  const post=(path,b,c=cookie,origin=SITE)=>worker.fetch(new Request(API+path,{method:"POST",headers:{Origin:origin,Cookie:c,"Content-Type":"application/json"},body:JSON.stringify(b)}),env);
  const get=(path,c=cookie)=>worker.fetch(new Request(API+path,{headers:{Cookie:c,Origin:SITE}}),env);
  const json=async r=>{assert.equal(r.status,200,await r.clone().text());return r.json();};
  const ref=(kind,source,key)=>({kind,source,key}),move=(kind,source,key)=>post("/api/media/trash",ref(kind,source,key)),restore=(kind,source,key)=>post("/api/media/restore",ref(kind,source,key)),purge=(kind,source,key)=>post("/api/media/purge",ref(kind,source,key));
  const active=path=>JSON.parse(sql.prepare("SELECT content FROM staging_gallery_manifests WHERE path=?").get(path).content);
  const row=(kind,source,key)=>sql.prepare("SELECT * FROM media_trash WHERE kind=? AND source=? AND media_key=?").get(kind,source,key);
  const listing=async kind=>json(await get("/api/media/trash?kind="+kind));
  await t.test("Authentification, origine, types et pagination",async()=>{
    assert.equal((await get("/api/media/trash?kind=video","")).status,401);
    assert.equal((await get("/api/media/trash?kind=photo")).status,400);
    assert.equal((await get("/api/media/trash?kind=video&page=0")).status,400);
    for(const action of ["trash","restore","purge"]){
      assert.equal((await post("/api/media/"+action,ref("video","gallery",mp4),"")).status,401);
      assert.equal((await post("/api/media/"+action,ref("video","gallery",mp4),cookie,"https://other.invalid")).status,403);
      assert.equal((await post("/api/media/"+action,ref("document","youtube",yt))).status,400);
      assert.equal((await post("/api/media/"+action,ref("video","gallery","../bad"))).status,400);
    }
    assert.equal((await move("video","published",pubPhoto)).status,409);
    assert.equal((await purge("video","gallery",mp4)).status,409);
  });
  await t.test("MP4 : ancienne route V7.1, retrait atomique et restauration sans écraser la principale",async()=>{
    assert.equal((await get("/api/media/file?kind=videos&file="+mp4,"")).status,200);
    await json(await post("/api/admin/gallery-v71/delete",{kind:"videos",file:mp4}));
    assert.equal(deleted.length,0);assert(objects.has("v-exact"));assert(row("video","gallery",mp4));
    assert(!active("videos/videos.json").some(x=>x.fichier===mp4));
    assert.equal((await get("/api/media/file?kind=videos&file="+mp4,"")).status,404);
    const pub=await json(await get("/api/public",""));assert(!pub.videos.some(x=>x.fichier===mp4));
    assert.equal((await listing("video")).items[0].title,video.titre);
    await json(await restore("video","gallery",mp4));
    assert.deepEqual(active("videos/videos.json").find(x=>x.fichier===mp4),{...video,principale:false});
    assert.equal((await get("/api/media/file?kind=videos&file="+mp4,"")).status,200);
  });
  await t.test("YouTube : lien masqué, ajout bloqué pendant archivage, aucun contact externe, doublon refusé",async()=>{
    const before=requests.length;
    await json(await post("/api/videos/delete",{youtubeId:yt}));
    assert.equal(requests.length,before);
    assert.equal((await post("/api/videos/add",{url:"https://youtu.be/"+yt,titre:"Duplicata"})).status,409);
    assert.equal((await move("video","youtube","DUPLICATE00")).status,409);
    await json(await restore("video","youtube",yt));assert.deepEqual(active("videos/videos.json").find(x=>x.youtubeId===yt),link);
    await json(await move("video","youtube",yt));await json(await purge("video","youtube",yt));
    assert.equal(requests.length,before);
  });
  await t.test("Document masqué et original ancien : métadonnées exactes, pas de suppression GitHub",async()=>{
    await json(await post("/api/papers/delete",{fichier:doc.fichier}));
    assert.equal(deleted.length,0);assert(objects.has("doc-exact"));assert(row("document","gallery",doc.fichier));
    assert.equal((await listing("document")).total,1);
    assert.equal((await listing("video")).total,0);
    await json(await restore("document","gallery",doc.fichier));
    assert.deepEqual(active("papiers/papiers.json").find(x=>x.fichier===doc.fichier),doc);
    await json(await move("document","gallery","legacy.txt"));
    await json(await purge("document","gallery","legacy.txt"));
    assert.equal(deleted.length,0);
  });
  await t.test("Copies publiées : retrait public, message original intact, republication interdite, restauration",async()=>{
    await json(await post("/api/published/delete",{id:pubVideo}));
    await json(await move("document","published",pubDoc));
    for(const id of [pubVideo,pubDoc])assert.equal((await get("/api/published/file?id="+id,"")).status,404);
    assert(objects.has("original-video")&&objects.has("original-doc"));
    assert(objects.has("pub-v")&&objects.has("pub-d"));assert.equal(deleted.length,0);
    const d=await json(await get("/api/admin?fields=messages"));
    assert(d.messages.every(m=>m.published_media_trash_count===1&&m.published_count===0));
    assert.equal((await post("/api/messages/publish",{id:1,title:"Again",confirmRights:true})).status,409);
    assert.equal((await post("/api/messages/publish",{id:2,title:"Again",confirmRights:true})).status,409);
    await json(await restore("video","published",pubVideo));
    assert.equal((await get("/api/published/file?id="+pubVideo,"")).status,200);
    const restored=sql.prepare("SELECT * FROM published_attachments WHERE id=?").get(pubVideo);
    assert.equal(restored.credit,"Crédit");assert.equal(restored.source_message_id,1);assert.equal(restored.principale,0);
    await json(await purge("document","published",pubDoc));
    assert.deepEqual(deleted,["pub-d"]);assert(objects.has("original-doc"));
  });
  await t.test("Purge : contrôle de version exacte, panne et reprise après 30 jours",async()=>{
    await json(await move("video","gallery","retry.mp4"));
    await json(await move("video","gallery","changed.mp4"));
    sql.prepare("UPDATE b2_file_index SET b2_file_id=? WHERE logical_key=?").run("new-version","media:videos:changed.mp4");
    assert.equal((await restore("video","gallery","changed.mp4")).status,409);
    assert.equal((await purge("video","gallery","changed.mp4")).status,503);assert(objects.has("v-changed"));
    clock+=RETENTION-1;await purgeExpiredMedia(env);assert(objects.has("v-retry"));
    clock+=2;failB2=true;await purgeExpiredMedia(env);assert(row("video","gallery","retry.mp4")?.purge_started);
    assert.equal((await restore("video","gallery","retry.mp4")).status,409);
    clock+=3600;failB2=false;await purgeExpiredMedia(env);assert(!row("video","gallery","retry.mp4"));assert(!objects.has("v-retry"));
    assert(objects.has("v-changed"));assert(!deleted.includes("new-version"));
  });
  await t.test("Course restauration/purge : aucune suppression d'un fichier actif",async()=>{
    await json(await move("video","gallery",mp4));
    const r=await Promise.all([restore("video","gallery",mp4),purge("video","gallery",mp4)]);
    assert.equal(r.filter(x=>x.status===200).length,1);
    if(r[0].status===200){assert(objects.has("v-exact"));assert(active("videos/videos.json").some(x=>x.fichier===mp4));}
    else{assert(!objects.has("v-exact"));assert(!active("videos/videos.json").some(x=>x.fichier===mp4));}
  });
});

test("Chromium mobile : corbeilles de vidéos et documents, chargement à la demande et actions",{skip:process.env.RUN_BROWSER_TESTS!=="1"},async()=>{
  const {chromium}=require("playwright");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1}),site="https://admin.example.invalid";
    const year=String(new Date().getFullYear()),now=Math.floor(Date.now()/1000);
    const v={...video,dateVideo:year+"-01-01",url:site+"/api/media/file?kind=videos&file="+mp4};
    const y={...link,dateVideo:year+"-01-01",url:"https://www.youtube.com/watch?v="+yt,visible:true};
    const d={...doc,datePapier:year+"-01-01",url:site+"/api/media/file?kind=papiers&file="+doc.fichier};
    const pv={id:pubVideo,kind:"video",title:"Vidéo publiée",original_name:"v.mp4",date_media:year+"-01-01",visible:1,principale:0};
    const pd={id:pubDoc,kind:"document",title:"Document publié",original_name:"d.pdf",date_media:year+"-01-01",visible:1,principale:0};
    let videos=[v,y],papers=[d],published=[pv,pd],trash=[],listCalls=0,purgeCalls=0;const originals=[v,y,d,pv,pd],errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
    const refOf=(kind,source,key,obj)=>({kind,source,key,title:obj.titre||obj.title,date:obj.dateVideo||obj.datePapier||obj.date_media,trashed_at:now,purge_started:null,missing:false});
    await page.route("**/*",async r=>{
      const u=new URL(r.request().url()),p=u.pathname,method=r.request().method();
      if(p==="/api/admin")return r.fulfill({json:{ok:true,videos,papers}});
      if(p==="/api/published/admin")return r.fulfill({json:{ok:true,items:published}});
      if(p==="/api/media/trash"&&method==="GET"){listCalls++;const kind=u.searchParams.get("kind"),items=trash.filter(x=>x.kind===kind);return r.fulfill({json:{ok:true,kind,items,total:items.length,limit:50,page:1,serverTime:now,retention:2592000}});}
      if(p==="/api/videos/delete"){const b=r.request().postDataJSON(),obj=videos.find(x=>b.fichier?x.fichier===b.fichier:x.youtubeId===b.youtubeId);trash.push(refOf("video",b.fichier?"gallery":"youtube",b.fichier||b.youtubeId,obj));videos=videos.filter(x=>x!==obj);return r.fulfill({json:{ok:true,videos}});}
      if(p==="/api/papers/delete"){const b=r.request().postDataJSON(),obj=papers.find(x=>x.fichier===b.fichier);trash.push(refOf("document","gallery",b.fichier,obj));papers=papers.filter(x=>x!==obj);return r.fulfill({json:{ok:true,papers}});}
      if(p==="/api/published/delete"){const {id}=r.request().postDataJSON(),obj=published.find(x=>x.id===id);trash.push(refOf(obj.kind,"published",id,obj));published=published.filter(x=>x!==obj);return r.fulfill({json:{ok:true}});}
      if(p==="/api/media/restore"||p==="/api/media/purge"){const {kind,source,key}=r.request().postDataJSON();trash=trash.filter(x=>!(x.kind===kind&&x.source===source&&x.key===key));if(p.endsWith("/purge"))purgeCalls++;else{const obj=originals.find(x=>x.id===key||x.fichier===key||x.youtubeId===key);if(source==="published")published.push(obj);else if(kind==="video")videos.push(obj);else papers.push(obj);}return r.fulfill({json:{ok:true}});}
      if(p.startsWith("/api/media/file")||p==="/api/published/admin/file")return r.fulfill({status:200,body:"fake"});
      if(p.startsWith("/api/"))return r.fulfill({json:{ok:true,authenticated:true}});
      const file=p.slice(1);
      if(u.origin===site&&/^[a-z0-9-]+\.(?:html|css|js)$/.test(file)&&fs.existsSync(file))return r.fulfill({contentType:file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript",body:fs.readFileSync(file,"utf8").replaceAll("https://baleti-sauvage.baletisauvage.workers.dev",site)});
      return r.abort();
    });
    const checkWidth=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const confirm=()=>page.locator(".ba-confirm [value=yes]").click();
    const card=name=>page.locator(".media-trash-item").filter({hasText:name});
    await page.goto(site+"/admin-videos.html#archives");
    await page.locator("#list details").filter({hasText:"MP4 témoin"}).waitFor();assert.equal(listCalls,0);
    const vCard=page.locator("#list details").filter({hasText:"MP4 témoin"});
    await vCard.locator("summary").click();await vCard.locator("[data-del]").click();await confirm();
    await page.getByText("Vidéo retirée de la galerie et placée à la corbeille.").waitFor();
    const yCard=page.locator("#list details").filter({hasText:"Lien témoin"});
    await yCard.locator("summary").click();await yCard.locator("[data-del]").click();await confirm();
    await yCard.waitFor({state:"detached"});
    const pvCard=page.locator("#list .published-media-card").filter({hasText:"Vidéo publiée"});
    await pvCard.locator("summary").click();await pvCard.locator(".delete").click();await confirm();await pvCard.waitFor({state:"detached"});
    await page.locator('[data-view="trash"]').click();await card("MP4 témoin").waitFor();
    assert.equal(await page.locator(".media-trash-item").count(),3);assert.equal(listCalls,1);await checkWidth();
    await card("MP4 témoin").locator("summary").click();await card("MP4 témoin").locator("[data-media-restore]").click();
    await page.getByText("Vidéo restaurée.",{exact:false}).waitFor();assert(videos.includes(v));
    await card("Lien témoin").locator("summary").click();await card("Lien témoin").locator("[data-media-purge]").click();await page.locator(".ba-confirm [value=no]").click();assert.equal(purgeCalls,0);
    await card("Lien témoin").locator("[data-media-purge]").click();await confirm();await page.getByText("Média supprimé définitivement de la corbeille.",{exact:false}).waitFor();assert.equal(purgeCalls,1);
    await page.locator('[data-view="gallery"]').click();await page.locator("#list details").filter({hasText:"MP4 témoin"}).waitFor();
    const before=listCalls;
    await page.goto(site+"/admin-papiers.html?view=gallery");
    const docCard=page.locator("#list details").filter({hasText:"Document témoin"});
    await docCard.waitFor();assert.equal(listCalls,before);
    await docCard.locator("summary").click();await docCard.locator("[data-delete]").click();await confirm();await page.getByText("Papier placé à la corbeille.").waitFor();
    const pdCard=page.locator("#list .published-media-card").filter({hasText:"Document publié"});
    await pdCard.locator("summary").click();await pdCard.locator(".delete").click();await confirm();await pdCard.waitFor({state:"detached"});
    await page.locator('[data-view="trash"]').click();await card("Document témoin").waitFor();
    assert.equal(await page.locator(".media-trash-item").count(),2);await checkWidth();
    await card("Document publié").locator("summary").click();await card("Document publié").locator("[data-media-restore]").click();await page.getByText("Document restauré.",{exact:false}).waitFor();assert(published.includes(pd));
    await page.locator('[data-view="gallery"]').click();await page.locator("#list .published-media-card").filter({hasText:"Document publié"}).waitFor();
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
