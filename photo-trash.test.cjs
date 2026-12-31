const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const fs=require("node:fs");
const SITE="https://baletisauvage.github.io",API="https://test.invalid";
const sha=x=>createHash("sha256").update(x).digest("hex");
const pub1="11111111-1111-4111-8111-111111111111",pub2="22222222-2222-4222-8222-222222222222",video="33333333-3333-4333-8333-333333333333";
const mainYear="2026";
test("Corbeille photos : Worker réel, D1 transactionnel, versions B2 et confidentialité",async t=>{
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
  const {RETENTION,purgeExpiredPhotos}=await import("./worker/photo-trash.js");
  const oldFetch=global.fetch,oldNow=Date.now;
  let clock=Date.UTC(2026,11,30)/1000,failB2=false,networkUnexpected=0,ghReads=0,b2Reads=0,b2Deletes=0;
  Date.now=()=>clock*1000;
  const gallery=[
    {fichier:"one.jpg",titre:"Légende <test>",datePhoto:"2025-12-01",credit:"Alice",lien:"https://example.invalid",texteLien:"Lien",visible:true,principale:true,ajouteLe:"2025-12-01"},
    {fichier:"hidden.jpg",titre:"Cachée",datePhoto:"2025-12-02",visible:false,principale:false},
    {fichier:"other.jpg",titre:"Autre",datePhoto:"2026-01-01",visible:true,principale:false},
    {fichier:"legacy.jpg",titre:"GitHub seulement",datePhoto:"2026-01-01",visible:true},
    {fichier:"fail.jpg",titre:"Panne",visible:true},
    {fichier:"changed.jpg",titre:"Version changée",visible:true},
    {fichier:"race.jpg",titre:"Concurrence",visible:true},
  ];
  const objects=new Map();
  const deleted=[];
  global.fetch=async (url,opt={})=>{
    const u=new URL(String(url));
    if(u.hostname==="api.github.com"&&u.pathname.endsWith("/contents/photos/photos.json")&&(!opt.method||opt.method==="GET")){
      ghReads++;
      return Response.json({sha:"github-original",content:Buffer.from(JSON.stringify(gallery)).toString("base64")});
    }
    if(u.pathname.endsWith("/b2_authorize_account"))return Response.json({authorizationToken:"fake",apiInfo:{storageApi:{apiUrl:"https://fake-b2.invalid",allowed:{bucketId:"fake"}}}});
    if(u.pathname.endsWith("/b2_download_file_by_id")){
      b2Reads++;const obj=objects.get(u.searchParams.get("fileId"));
      return obj?new Response(obj.bytes,{headers:{"Content-Length":String(obj.bytes.length)}}):Response.json({code:"file_not_present"},{status:404});
    }
    if(u.pathname.endsWith("/b2_delete_file_version")){
      b2Deletes++;const {fileId,fileName}=JSON.parse(opt.body),obj=objects.get(fileId);
      if(failB2)return Response.json({code:"service_unavailable"},{status:503});
      if(!obj)return Response.json({code:"file_not_present"},{status:400});
      assert.equal(fileName,obj.name);objects.delete(fileId);deleted.push(fileId);return Response.json({});
    }
    networkUnexpected++;throw Error("Appel externe interdit "+url);
  };
  t.after(()=>{global.fetch=oldFetch;Date.now=oldNow;sql.close();assert.equal(networkUnexpected,0);});
  await ensureInitialized(DB);
  sql.exec("CREATE TABLE staging_gallery_manifests(path TEXT PRIMARY KEY,content TEXT NOT NULL,revision INTEGER NOT NULL); CREATE TABLE b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT); CREATE TABLE gmail_files(id TEXT,batch_id TEXT,b2_id TEXT); CREATE TABLE gmail_batches(id TEXT,expires_at INTEGER)");
  // First archive materializes the existing GitHub manifest in D1.
  sql.prepare("INSERT INTO staging_gallery_manifests VALUES(?,?,1)").run("videos/videos.json",JSON.stringify([{youtubeId:"123456789ab",titre:"Vidéo",visible:true}]));
  sql.prepare("INSERT INTO staging_gallery_manifests VALUES(?,?,1)").run("papiers/papiers.json","[]");
  const addObject=(key,id,name,mime="image/jpeg")=>{
    objects.set(id,{name,bytes:Buffer.from("fake "+id)});
    sql.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run(key,id,name,mime);
  };
  for(const p of gallery.filter(x=>x.fichier!=="legacy.jpg"))
    addObject("media:photos:"+p.fichier,p.fichier,"media/photos/"+p.fichier);
  sql.prepare("INSERT INTO messages(id,prenom,contact,message,attachment_file_id,attachment_name,attachment_type,attachment_size) VALUES(1,'Photographe','fake@example.invalid','Original','original-message','original.jpg','image/jpeg',30)").run();
  addObject("original-message","message-original","messages/original-message");
  const addPub=(id,kind,source,visible,title,original,media)=>sql.prepare("INSERT INTO published_attachments(id,source_message_id,original_name,media_type,title,kind,published_at,date_media,credit,visible,principale) VALUES(?,?,?,?,?,?,'2026-01-01','2026-01-01','Crédit',?,1)").run(id,source,original,media,title,kind,visible);
  addPub(pub1,"photo",1,1,"Publication","original.jpg","image/jpeg");
  addPub(pub2,"photo",null,0,"Publication masquée","hidden.png","image/png");
  addPub(video,"video",null,1,"Vidéo indépendante","video.mp4","video/mp4");
  addObject("published/"+pub1,"published-photo-1","published/"+pub1);
  addObject("published/"+pub2,"published-photo-2","published/"+pub2,"image/png");
  addObject("published/"+video,"published-video","published/"+video,"video/mp4");
  const env={DB,GITHUB_TOKEN:"fake",B2_KEY_ID:"fake",B2_APPLICATION_KEY:"fake",B2_BUCKET_ID:"fake"};
  const token="a".repeat(64),cookie="baleti_admin="+token;
  sql.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(sha(token),clock+RETENTION*3,clock);
  const post=(path,data,c=cookie,origin=SITE)=>worker.fetch(new Request(API+path,{method:"POST",headers:{Origin:origin,Cookie:c,"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.1"},body:JSON.stringify(data)}),env);
  const get=(path,c=cookie,origin=SITE)=>worker.fetch(new Request(API+path,{headers:{Cookie:c,Origin:origin}}),env);
  const j=async r=>{assert.equal(r.status,200);return r.json();};
  const media=key=>"/api/media/file?kind=photos&file="+encodeURIComponent(key);
  const published=id=>"/api/published/file?id="+id;
  const preview=(source,key)=>"/api/photos/trash/file?source="+source+"&key="+encodeURIComponent(key);
  const trash=async()=>j(await get("/api/photos/trash"));
  const archived=(source,key)=>sql.prepare("SELECT * FROM photo_trash WHERE source=? AND photo_key=?").get(source,key);
  const active=()=>JSON.parse(sql.prepare("SELECT content FROM staging_gallery_manifests WHERE path='photos/photos.json'").get().content);
  const apiPublic=async()=>j(await get("/api/public",""));
  const ref=(source,key)=>({source,key});
  const move=async(source,key)=>j(await post("/api/photos/trash",ref(source,key)));
  const restore=async(source,key)=>j(await post("/api/photos/restore",ref(source,key)));
  const purge=async(source,key)=>j(await post("/api/photos/purge",ref(source,key)));
  await t.test("Session, origine et références validées ; aucune mutation sur entrées actives",async()=>{
    assert.equal((await get("/api/photos/trash","")).status,401);
    assert.equal((await get(preview("gallery","one.jpg"),"")).status,401);
    for(const route of ["/api/photos/trash","/api/photos/restore","/api/photos/purge"]){
      assert.equal((await post(route,ref("gallery","one.jpg"),"")).status,401);
      assert.equal((await post(route,ref("gallery","one.jpg"),cookie,"https://other.invalid")).status,403);
      for(const b of [{source:"video",key:"one.jpg"},{source:"gallery",key:"../one.jpg"},{source:"published",key:"bad"}])
        assert.equal((await post(route,b)).status,400);
    }
    assert.equal((await get("/api/photos/trash?page=0")).status,400);
    assert.equal((await post("/api/photos/purge",ref("published",video))).status,409);
    assert.equal((await post("/api/photos/trash",ref("published",video))).status,409);
    assert.equal(b2Deletes,0);
  });
  await t.test("Galerie GitHub : archivage atomique, aucune suppression B2, disparition publique et aperçu privé",async()=>{
    const before=await apiPublic();
    assert(before.photos.some(p=>p.fichier==="one.jpg"));
    assert.equal((await get(media("one.jpg"),"")).status,200);
    const reads=b2Reads,deletes=b2Deletes;
    await move("gallery","one.jpg");
    assert.equal(b2Reads,reads);assert.equal(b2Deletes,deletes);assert(objects.has("one.jpg"));
    assert(ghReads>=2);
    assert.deepEqual(JSON.parse(archived("gallery","one.jpg").metadata),gallery[0]);
    assert(!active().some(x=>x.fichier==="one.jpg"));
    const after=await apiPublic();
    assert.deepEqual(after.photos,before.photos.filter(p=>p.fichier!=="one.jpg"));
    assert.deepEqual(after.videos,before.videos);assert.deepEqual(after.papers,before.papers);
    assert.equal((await get(media("one.jpg"),"")).status,404);assert.equal(b2Reads,reads);
    const list=await j(await get("/api/media",""));
    assert(!list.files.some(x=>x.file==="one.jpg"));assert(!JSON.stringify(list).includes("photo_trash"));
    const admin=await j(await get("/api/admin?fields=photos"));assert(!admin.photos.some(p=>p.fichier==="one.jpg"));
    const health=await j(await get("/api/admin/gallery-v71/health"));
    assert.equal(health.report.find(r=>r.kind==="photos").orphaned,0);
    const img=await get(preview("gallery","one.jpg"),cookie,"https://baleti-admin-secure.baletisauvage.workers.dev");
    assert.equal(img.status,200);assert.equal(img.headers.get("Cache-Control"),"private, no-store, max-age=0");
    assert.equal(img.headers.get("Access-Control-Allow-Origin"),"https://baleti-admin-secure.baletisauvage.workers.dev");
    assert.equal(await img.text(),"fake one.jpg");assert.equal(b2Reads,reads+1);
    const t=await trash();assert.equal(t.total,1);assert.equal(t.items[0].title,gallery[0].titre);
    assert(!JSON.stringify(t).includes("b2_file_id"));assert(!JSON.stringify(t).includes("metadata"));
    assert.equal((await post("/api/photos/trash",ref("gallery","one.jpg"))).status,409);
  });
  await t.test("Restauration fidèle sauf photo principale, autres mises à jour préservées",async()=>{
    await j(await post("/api/photos/update",{fichier:"other.jpg",titre:"Nouvelle principale",visible:true,principale:true}));
    await restore("gallery","one.jpg");
    const r=active().find(x=>x.fichier==="one.jpg");
    assert.deepEqual(r,{...gallery[0],principale:false});
    assert.equal(active().find(x=>x.fichier==="other.jpg").principale,true);
    assert.equal((await post("/api/photos/purge",ref("gallery","one.jpg"))).status,409);
    assert.equal((await get(media("one.jpg"),"")).status,200);
    // Hidden before archive -> remains hidden, even after restore.
    await move("gallery","hidden.jpg");await restore("gallery","hidden.jpg");
    assert.equal(active().find(x=>x.fichier==="hidden.jpg").visible,false);
    assert.equal((await get(media("hidden.jpg"),"")).status,404);
  });
  await t.test("Photo issue d'un message : original indépendant, URL publique bloquée, restauration sans doublon",async()=>{
    const before=sql.prepare("SELECT * FROM published_attachments WHERE id=?").get(pub1);
    const reads=b2Reads;
    await move("published",pub1);
    assert.equal(b2Reads,reads);assert(objects.has("message-original"));assert(objects.has("published-photo-1"));
    assert.equal((await get(published(pub1),"")).status,404);
    assert.equal((await get("/api/published/admin/file?id="+pub1)).status,404);
    assert.equal(b2Reads,reads);
    const messages=(await j(await get("/api/admin?fields=messages"))).messages;
    assert.equal(messages[0].published_count,0);assert.equal(messages[0].published_photo_trash_count,1);
    assert.equal((await post("/api/messages/publish",{id:1,confirmRights:true,title:"Nouvelle"})).status,409);
    assert.equal((await post("/api/published/update",{id:pub1,title:"Mutée"})).status,404);
    assert.equal((await get(preview("published",pub1))).status,200);
    await restore("published",pub1);
    assert.deepEqual({...sql.prepare("SELECT * FROM published_attachments WHERE id=?").get(pub1)},{...before,principale:0});
    assert.equal((await get(published(pub1),"")).status,200);
    assert.equal((await post("/api/published/delete",{id:pub1})).status,409);
    assert(sql.prepare("SELECT * FROM published_attachments WHERE id=?").get(video));
    assert(objects.has("message-original"));
  });
  await t.test("Ancienne route et purge définitive : copie B2 exacte uniquement, pas de suppression sur GitHub",async()=>{
    await j(await post("/api/photos/delete",{fichier:"one.jpg"}));
    assert(archived("gallery","one.jpg"));assert(objects.has("one.jpg"));
    await purge("gallery","one.jpg");
    assert(!objects.has("one.jpg"));assert(!archived("gallery","one.jpg"));
    assert(active().some(x=>x.fichier==="other.jpg"));assert(objects.has("other.jpg"));
    // A GitHub-only entry has no B2 object to delete.
    const n=b2Deletes;await move("gallery","legacy.jpg");await purge("gallery","legacy.jpg");
    assert.equal(b2Deletes,n);assert(!active().some(x=>x.fichier==="legacy.jpg"));
    await move("published",pub1);await purge("published",pub1);
    assert(!objects.has("published-photo-1"));assert(objects.has("message-original"));
    assert(sql.prepare("SELECT * FROM messages WHERE id=1").get());assert(objects.has("published-video"));
  });
  await t.test("Échéance, échec B2 et reprise planifiée, métadonnées conservées tant que la purge échoue",async()=>{
    await move("gallery","fail.jpg");await move("published",pub2);
    const before=b2Deletes;
    clock+=RETENTION-1;await purgeExpiredPhotos(env);
    assert.equal(b2Deletes,before);assert(archived("gallery","fail.jpg"));
    clock++;assert.equal((await post("/api/photos/restore",ref("gallery","fail.jpg"))).status,409);
    failB2=true;
    await worker.scheduled({cron:"17 * * * *"},env);
    assert(archived("gallery","fail.jpg").purge_started);assert(archived("published",pub2).purge_started);
    assert(objects.has("fail.jpg"));assert(objects.has("published-photo-2"));
    assert.equal((await get(preview("gallery","fail.jpg"))).status,404);
    assert.equal((await post("/api/photos/purge",ref("gallery","fail.jpg"))).status,409);
    failB2=false;clock+=901;await purgeExpiredPhotos(env);
    assert(!archived("gallery","fail.jpg"));assert(!archived("published",pub2));
    assert(!objects.has("fail.jpg"));assert(!objects.has("published-photo-2"));
    assert(objects.has("other.jpg"));assert(objects.has("message-original"));
  });
  await t.test("Version remplacée : ne jamais republier ou effacer un autre objet B2",async()=>{
    await move("gallery","changed.jpg");
    sql.prepare("UPDATE b2_file_index SET b2_file_id='new-id' WHERE logical_key='media:photos:changed.jpg'").run();
    objects.set("new-id",{name:"media/photos/changed.jpg",bytes:Buffer.from("new")});
    assert.equal((await post("/api/photos/restore",ref("gallery","changed.jpg"))).status,409);
    assert.equal((await get(preview("gallery","changed.jpg"))).status,404);
    const before=b2Deletes;
    assert.equal((await post("/api/photos/purge",ref("gallery","changed.jpg"))).status,503);
    assert.equal(b2Deletes,before);
    assert(archived("gallery","changed.jpg"));assert(objects.has("changed.jpg"));assert(objects.has("new-id"));
  });
  await t.test("La restauration ne crée pas de lien vers un message supprimé entre-temps",async()=>{
    const photo="44444444-4444-4444-8444-444444444444";
    sql.prepare("INSERT INTO messages(id,prenom,contact,message) VALUES(2,'Test','fake@example.invalid','Message effacé')").run();
    addPub(photo,"photo",2,1,"Indépendante","photo.jpg","image/jpeg");
    addObject("published/"+photo,"published-photo-4","published/"+photo);
    await move("published",photo);await j(await post("/api/messages/delete",{id:2}));
    await restore("published",photo);
    assert.equal(sql.prepare("SELECT source_message_id FROM published_attachments WHERE id=?").get(photo).source_message_id,null);
    assert(objects.has("published-photo-4"));
  });
  await t.test("Restauration et purge concurrentes : un seul résultat possible",async()=>{
    await move("gallery","race.jpg");
    const statuses=(await Promise.all([post("/api/photos/restore",ref("gallery","race.jpg")),post("/api/photos/purge",ref("gallery","race.jpg"))])).map(r=>r.status).sort();
    assert.deepEqual(statuses,[200,409]);
    if(active().some(x=>x.fichier==="race.jpg"))assert(objects.has("race.jpg"));
    else assert(!objects.has("race.jpg"));
  });
});

test("Chromium mobile : les deux sources, aperçu à la demande, restauration et purge",{skip:process.env.RUN_BROWSER_TESTS!=="1"},async()=>{
  const {chromium}=require("playwright");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1}),site="https://admin.example.invalid";
    const now=Math.floor(Date.now()/1000),year=String(new Date().getFullYear());
    const ordinary={fichier:"one.jpg",titre:"Photo galerie",datePhoto:year+"-01-01",credit:"Crédit",lien:"",texteLien:"",visible:true,principale:true,url:site+"/api/media/file?kind=photos&file=one.jpg"};
    const publication={id:pub1,original_name:"original.jpg",title:"Photo message",date_media:year+"-01-01",visible:1,principale:0,kind:"photo",credit:""};
    const states=new Map([["gallery",true],["published",true]]),trash=new Map();
    let listCalls=0,previewCalls=0,purgeCalls=0;const errors=[];
    page.on("pageerror",e=>errors.push(String(e)));
    const refData=source=>source==="gallery"?ordinary:publication;
    await page.route("**/*",async r=>{
      const u=new URL(r.request().url()),p=u.pathname,method=r.request().method();
      if(p==="/api/admin")return r.fulfill({json:{ok:true,photos:states.get("gallery")?[ordinary]:[]}});
      if(p==="/api/published/admin")return r.fulfill({json:{ok:true,items:states.get("published")?[publication]:[]}});
      if(p==="/api/photos/trash"&&method==="GET"){listCalls++;return r.fulfill({json:{ok:true,items:[...trash.values()],total:trash.size,limit:50,page:1,serverTime:now,retention:2592000}});}
      if(p==="/api/photos/trash"&&method==="POST"){
        const {source,key}=r.request().postDataJSON();states.set(source,false);const obj=refData(source);
        trash.set(source,{source,key,title:obj.titre||obj.title,date:obj.datePhoto||obj.date_media,trashed_at:now,purge_started:null,preview:true});
        return r.fulfill({json:{ok:true}});
      }
      if(p==="/api/photos/restore"){const {source}=r.request().postDataJSON();trash.delete(source);states.set(source,true);return r.fulfill({json:{ok:true}});}
      if(p==="/api/photos/purge"){const {source}=r.request().postDataJSON();trash.delete(source);purgeCalls++;return r.fulfill({json:{ok:true}});}
      if(p==="/api/photos/trash/file"){previewCalls++;return r.fulfill({contentType:"image/gif",body:Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64")});}
      if(p==="/api/media/file"||p==="/api/published/admin/file")return r.fulfill({contentType:"image/gif",body:Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64")});
      if(p.startsWith("/api/"))return r.fulfill({json:{ok:true,authenticated:true}});
      const file=p.slice(1);
      if(u.origin===site&&/^[a-z0-9-]+\.(?:html|css|js)$/.test(file)&&fs.existsSync(file)){
        return r.fulfill({contentType:file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript",body:fs.readFileSync(file,"utf8").replaceAll("https://baleti-sauvage.baletisauvage.workers.dev",site)});
      }
      return r.abort();
    });
    const checkWidth=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.goto(site+"/admin-photos.html?view=gallery");
    await page.getByRole("button",{name:"Modifier Photo galerie",exact:true}).waitFor();
    assert.equal(listCalls,0);await checkWidth();
    await page.getByRole("button",{name:"Modifier Photo galerie",exact:true}).click();
    await page.locator("#deletePhoto").click();await page.locator(".ba-confirm [value=yes]").click();
    await page.getByText("Photo placée à la corbeille.",{exact:true}).waitFor();
    await page.locator('[data-published-media]').filter({hasText:"Photo message"}).click();
    await page.locator("#published-edit-form .delete").click();await page.locator(".ba-confirm [value=yes]").click();
    await page.waitForFunction(()=>!document.querySelector("[data-published-media]"));
    await page.locator('[data-view="trash"]').click();
    await page.locator(".trash-photo").first().waitFor();
    assert.equal(await page.locator(".trash-photo").count(),2);assert.equal(previewCalls,0);await checkWidth();
    const gallery=page.locator(".trash-photo").filter({hasText:"Photo galerie"});
    await gallery.locator("summary").click();await gallery.locator("[data-photo-preview]").click();
    await gallery.locator("img").waitFor();await page.waitForFunction(()=>document.querySelector(".trash-photo img")?.complete);
    assert.equal(previewCalls,1);await checkWidth();
    await gallery.locator("[data-photo-restore]").click();
    await page.getByText("Photo restaurée.",{exact:false}).waitFor();
    const pub=page.locator(".trash-photo").filter({hasText:"Photo message"});
    await pub.locator("summary").click();await pub.locator("[data-photo-purge]").click();
    await page.locator(".ba-confirm [value=no]").click();assert.equal(purgeCalls,0);
    await pub.locator("[data-photo-purge]").click();await page.locator(".ba-confirm [value=yes]").click();
    await page.getByText("Photo supprimée définitivement.",{exact:false}).waitFor();
    assert.equal(purgeCalls,1);
    await page.locator('[data-view="gallery"]').click();
    await page.getByRole("button",{name:"Modifier Photo galerie",exact:true}).waitFor();
    assert.equal(await page.locator("[data-published-media]").count(),0);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
