const {test} = require("node:test");
const assert = require("node:assert/strict");
const {DatabaseSync} = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");

const site = "https://baletisauvage.github.io";
const api = "https://baleti-sauvage.baletisauvage.workers.dev";
const current = Number(new Intl.DateTimeFormat("fr-FR", {timeZone:"Europe/Paris",year:"numeric"}).format(new Date()));
const year = n => String(current - n);
const date = (n, day = "10") => year(n) + "-06-" + day;
const id = "b".repeat(8) + "-bbbb-bbbb-bbbb-" + "b".repeat(12);
const old = "v71-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.mp4";
const direct = (filename, titre, dt, visible = true) => ({fichier:filename,direct:true,titre,dateVideo:dt,visible,principale:false,url:api+"/api/media/file?kind=videos&file="+filename,ajouteLe:date(0)});
const youtube = (youtubeId,titre,dt,visible=true) => ({youtubeId,titre,dateVideo:dt,visible,principale:false,ajouteLe:date(0),url:"https://www.youtube.com/watch?v="+youtubeId});
const bytes = Buffer.concat([Buffer.from([0,0,0,20]),Buffer.from("ftypisom"),Buffer.alloc(8)]);
const fixture = [
  youtube("AAAAAAAAAAA","YouTube actuelle",date(0)),
  direct(old,"MP4 ancien",date(1,"15")),
  youtube("BBBBBBBBBBB","YouTube ancien",date(1,"05")),
  direct("legacy.mp4","MP4 sans date",""),
  youtube("CCCCCCCCCCC","Date invalide",year(3)+"-02-30"),
  youtube("DDDDDDDDDDD","Vidéo masquée",date(2),false),
];
async function setup() {
  const d = new DatabaseSync(":memory:");
  class Q {
    constructor(q,args=[]){this.q=q;this.args=args;}
    bind(...args){return new Q(this.q,args);}
    async first(){return d.prepare(this.q).get(...this.args)||null;}
    async all(){return {results:d.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(d.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB = {prepare:q=>new Q(q),async batch(qs){d.exec("BEGIN");try {const rs=[];for(const q of qs)rs.push(await q.run());d.exec("COMMIT");return rs;}catch(e){d.exec("ROLLBACK");throw e;}}};
  const {default:worker} = await import("./worker.js");
  const {ensureInitialized} = await import("./worker/database.js");
  await ensureInitialized(DB);
  d.exec("CREATE TABLE staging_gallery_manifests(path TEXT PRIMARY KEY,content TEXT NOT NULL,revision INTEGER NOT NULL); CREATE TABLE b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT)");
  for (const [file,items] of [["videos/videos.json",fixture],["photos/photos.json",[{fichier:"photo.jpg",titre:"Photo témoin",datePhoto:date(1),visible:true}]],["papiers/papiers.json",[]]]) {
    d.prepare("INSERT INTO staging_gallery_manifests VALUES(?,?,1)").run(file,JSON.stringify(items));
  }
  d.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run("media:videos:"+old,"old-b2","media/videos/"+old,"video/mp4");
  d.prepare("INSERT INTO published_attachments(id,original_name,media_type,title,kind,date_media,visible) VALUES(?,?,?,?,?,?,?)").run(id,"publication.mp4","video/mp4","Publication message","video",date(1,"20"),1);
  const env = {DB, ADMIN_PASSWORD:"mot-de-passe-de-test", GITHUB_TOKEN:"simulation",B2_KEY_ID:"simulation",B2_APPLICATION_KEY:"simulation",B2_BUCKET_ID:"simulation"};
  const previous = global.fetch;
  let storageCalls = 0;
  global.fetch = async (url,opt={})=>{
    storageCalls++;
    url=String(url);
    if(url.endsWith("b2_authorize_account")) return Response.json({authorizationToken:"simulation",apiInfo:{storageApi:{apiUrl:"https://fake.invalid",allowed:{bucketId:"simulation"}}}});
    if(url.endsWith("b2_get_upload_url")) return Response.json({uploadUrl:"https://fake.invalid/upload",authorizationToken:"simulation"});
    if(url==="https://fake.invalid/upload") {
      const digest=createHash("sha1").update(opt.body).digest("hex");
      assert.equal(opt.headers["X-Bz-Content-Sha1"],digest);
      return Response.json({fileId:"simulated-file",fileName:decodeURIComponent(opt.headers["X-Bz-File-Name"])});
    }
    if(url.endsWith("b2_delete_file_version")) return Response.json({});
    throw Error("Appel externe interdit dans le test: "+url);
  };
  const cookie = (await worker.fetch(new Request(api+"/api/login",{method:"POST",headers:{Origin:site,"Content-Type":"application/json"},body:JSON.stringify({password:env.ADMIN_PASSWORD})}),env)).headers.get("Set-Cookie").split(";")[0];
  const req = (url,method="GET",body,headers={},auth=true) => worker.fetch(new Request(new URL(url,api),{method,headers:{Origin:site,...(auth?{Cookie:cookie}:{}),...headers},body}),env);
  const post = (url,body,auth=true)=>req(url,"POST",JSON.stringify(body),{"Content-Type":"application/json"},auth);
  const upload = (dt,event="")=>req("/api/admin/gallery-v71/upload?kind=videos&title=MP4+nouveau&dateVideo="+encodeURIComponent(dt)+"&evenement="+encodeURIComponent(event),"POST",bytes,{"Content-Type":"video/mp4","Content-Length":String(bytes.length)});
  const videos = ()=>JSON.parse(d.prepare("SELECT content FROM staging_gallery_manifests WHERE path='videos/videos.json'").get().content);
  return {d,req,post,upload,videos,get storageCalls(){return storageCalls;},close(){global.fetch=previous;d.close();}};
}

test("Worker réel, base SQLite et stockage B2 simulé : dates MP4/YouTube",async t=>{
  const f=await setup();
  try {
    await t.test("le public conserve les trois sources, mais exclut les vidéos masquées",async()=>{
      const r=await f.req("/api/public","GET",undefined,{},false);
      assert.equal(r.status,200);
      const j=await r.json();
      assert.equal(j.videos.length,6);
      assert.equal(j.videos.find(v=>v.fichier==="publication-"+id).dateVideo,date(1,"20"));
      assert(!j.videos.some(v=>v.titre==="Vidéo masquée"));
    });
    await t.test("écriture réservée à l'administrateur",async()=>{
      assert.equal((await f.post("/api/videos/update",{fichier:old,dateVideo:date(2)},false)).status,401);
    });
    await t.test("MP4 ancien : sauvegarder date et événement, préserver fichier et autres vidéos",async()=>{
      const r=await f.post("/api/videos/update",{fichier:old,titre:"MP4 ancien",dateVideo:date(2),evenement:"Bal fictif",visible:true,principale:true});
      assert.equal(r.status,200);
      const updated=f.videos().find(v=>v.fichier===old);
      assert.equal(updated.dateVideo,date(2));
      assert.equal(updated.evenement,"Bal fictif");
      assert(updated.principale && updated.direct && updated.visible);
      assert.equal(f.videos().length,fixture.length);
      assert.equal(f.videos().find(v=>v.youtubeId==="AAAAAAAAAAA").dateVideo,date(0));
    });
    await t.test("compatibilité : ancien client sans date ne l'efface pas",async()=>{
      assert.equal((await f.post("/api/videos/update",{fichier:old,titre:"Renommée",visible:true})).status,200);
      assert.equal(f.videos().find(v=>v.fichier===old).dateVideo,date(2));
    });
    await t.test("rechangement et effacement volontaire de date",async()=>{
      assert.equal((await f.post("/api/videos/update",{fichier:old,dateVideo:"",visible:true})).status,200);
      assert.equal(f.videos().find(v=>v.fichier===old).dateVideo,"");
    });
    await t.test("invalides : échec avant écriture ou stockage",async()=>{
      const before=f.videos(), calls=f.storageCalls;
      for(const dt of ["2025-02-29","2024-13-01","0999-01-01","2026","2026-01-01<script>"]){
        assert.equal((await f.post("/api/videos/update",{fichier:old,dateVideo:dt})).status,400);
        assert.equal((await f.post("/api/videos/update",{youtubeId:"AAAAAAAAAAA",dateVideo:dt})).status,400);
        assert.equal((await f.upload(dt)).status,400);
      }
      assert.equal(f.storageCalls,calls);
      assert.deepEqual(f.videos(),before);
    });
    await t.test("MP4 nouveau daté : conservation dès le dépôt B2",async()=>{
      const r=await f.upload("2024-02-29","Bal fictif");
      assert.equal(r.status,200);
      const j=await r.json(), v=f.videos().find(x=>x.fichier===j.file);
      assert.equal(v.dateVideo,"2024-02-29");
      assert.equal(v.evenement,"Bal fictif");
      assert(v.direct&&v.visible);
    });
    await t.test("MP4 nouveau non daté : aucune date d'ajout substituée",async()=>{
      const r=await f.upload("");assert.equal(r.status,200);
      const j=await r.json();assert.equal(f.videos().find(x=>x.fichier===j.file).dateVideo,"");
    });
    await t.test("YouTube : ajout et modification datés toujours fonctionnels",async()=>{
      const r=await f.post("/api/videos/add",{url:"https://youtu.be/EEEEEEEEEEE",titre:"Nouvelle vidéo",dateVideo:date(2)});
      assert.equal(r.status,200);
      assert.equal((await f.post("/api/videos/update",{youtubeId:"EEEEEEEEEEE",titre:"Nouvelle vidéo",dateVideo:date(1),visible:true})).status,200);
      assert.equal(f.videos().find(v=>v.youtubeId==="EEEEEEEEEEE").dateVideo,date(1));
    });
  } finally {f.close();}
});

test("Chromium : galeries publiques et administratives, années, lecture et modification", {skip: process.env.RUN_BROWSER_TESTS !== "1" && "Exécuter avec RUN_BROWSER_TESTS=1 et Playwright/Chromium installé"}, async t=>{
  const {chromium}=require("playwright");
  const f=await setup();
  let browser;
  try {
    browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
    const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:"block"});
    const errors=[], mediaRequests=[];
    await context.route("**/*",async route=>{
      const r=route.request(), u=new URL(r.url());
      if(u.origin===site) {
        const file=path.resolve(__dirname,"."+u.pathname);
        if(file.startsWith(__dirname+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()) return route.fulfill({path:file});
        return route.fulfill({status:404,body:""});
      }
      if(u.origin===api) {
        if(u.pathname==="/api/media/file"||u.pathname==="/api/published/file"||u.pathname==="/api/published/admin/file"){
          mediaRequests.push(u.href);return route.fulfill({status:200,contentType:"video/mp4",body:bytes});
        }
        if(/^\/api\/(public$|admin$|published\/admin$|published\/update$|videos\/(update|delete|add)$|admin\/gallery-v71\/(upload|delete)$)/.test(u.pathname)){
          if(r.method()==="OPTIONS") return route.fulfill({status:204,headers:{"access-control-allow-origin":site,"access-control-allow-credentials":"true","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"content-type"}});
          const body=r.postDataBuffer()||undefined;
          const headers={"Content-Type":r.headers()["content-type"]||"application/json",...(body?{"Content-Length":String(body.length)}:{})};
          const res=await f.req(u.href,r.method(),body,headers);
          return route.fulfill({status:res.status,headers:{...Object.fromEntries(res.headers),"access-control-allow-origin":site,"access-control-allow-credentials":"true"},body:Buffer.from(await res.arrayBuffer())});
        }
        return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({ok:true,posts:[],items:[]}),headers:{"access-control-allow-origin":site,"access-control-allow-credentials":"true"}});
      }
      if(u.hostname==="i.ytimg.com"||u.hostname==="www.youtube-nocookie.com") mediaRequests.push(u.href);
      return route.fulfill({status:200,body:""}); // aucun accès internet/média réel
    });
    const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
    const pick=async (y,admin=false)=>{await page.locator("#videoYears [data-year='"+y+"']").click();await page.waitForFunction(y=>document.querySelector("#videoYears [aria-pressed=true]")?.dataset.year===y,y);};
    const labels=()=>page.locator("#videoYears button").allTextContents();
    const publicTitles=()=>page.locator("#videoGallery .card p").allTextContents();
    const adminTitles=()=>page.locator("#list details summary strong").allTextContents();
    const waitTitles=async (selector,expected)=>page.waitForFunction(({selector,expected})=>JSON.stringify([...document.querySelectorAll(selector)].map(e=>e.textContent))===JSON.stringify(expected),{selector,expected});
    await t.test("public mobile : année courante, archives, non datées et photos inchangées",async()=>{
      await page.goto(site+"/index.html");
      await page.waitForFunction(()=>VIDEOS.length===6);
      await page.evaluate(()=>open("videos"));
      assert.deepEqual(await labels(),[year(0),year(1),"Non datées"]);
      assert.deepEqual(await publicTitles(),["YouTube actuelle"]);
      assert(!mediaRequests.some(u=>u.includes(old)||u.includes(id)||u.includes("BBBBBBBBBBB")));
      await pick(year(1));
      assert.deepEqual(await publicTitles(),["Publication message","MP4 ancien","YouTube ancien"]);
      await page.locator("#videoGallery .card").filter({hasText:"MP4 ancien"}).click();
      assert.match(await page.locator("#videoPlayer video").getAttribute("src"),new RegExp(old));
      await page.locator("#videoGallery .card").filter({hasText:"YouTube ancien"}).click();
      assert.match(await page.locator("#videoPlayer iframe").getAttribute("src"),/BBBBBBBBBBB/);
      await pick("undated");
      assert.equal(await page.locator("#videoPlayer").innerHTML(),"");
      assert.deepEqual((await publicTitles()).sort(),["Date invalide","MP4 sans date"].sort());
      await page.locator("#videos .close").click();
      await page.evaluate(()=>open("videos"));
      assert.deepEqual(await publicTitles(),["YouTube actuelle"]);
      await page.locator("#videos .close").click();
      await page.evaluate(()=>open("photos"));
      assert.deepEqual(await page.locator("#photoYears button").allTextContents(),[year(0),year(1)]);
      await page.locator("#photoYears [data-year='"+year(1)+"']").click();
      assert.equal(await page.locator("#photoGallery .photo-card p").textContent(),"Photo témoin");
    });
    await t.test("admin mobile : trois sources triées, vidéo masquée, date et bonne cible",async()=>{
      await page.goto(site+"/admin-videos.html#archives");
      await page.waitForFunction(y=>document.querySelector("#videoYears [data-year=undated]")&&document.querySelector("#videoYears [data-year='"+y+"']"),year(2));
      await waitTitles("#list details summary strong",["YouTube actuelle"]);
      assert.deepEqual(await labels(),[year(0),year(1),year(2),"Non datées"]);
      await pick(year(1),true);
      await waitTitles("#list details summary strong",["Publication message","MP4 ancien","YouTube ancien"]);
      assert.equal(await page.locator("#list .published-media-card video").getAttribute("src"),null);
      const mp4=page.locator("#list details").filter({hasText:"MP4 ancien"});
      const nav=page.locator(".ba-bottom");
      assert(await nav.isVisible(),"La navigation reste disponible hors édition");
      await mp4.locator("summary").click();
      // Trace du pointeur et du focus pour distinguer un clic perdu d'un
      // rejet serveur. Le cas forcé place Enregistrer dans la zone basse.
      await page.evaluate(()=>{
        window.__videoInputTrace=[];
        for(const type of ["pointerdown","pointerup","click","focusin","focusout"]){
          document.addEventListener(type,e=>{
            if(window.__videoInputTrace.length>=40)return;
            const target=e.target;
            window.__videoInputTrace.push({type,tag:target.tagName,save:target.hasAttribute?.("data-save"),nav:!!target.closest?.(".ba-bottom"),navVisible:getComputedStyle(document.querySelector(".ba-bottom")).display!=="none"});
          },true);
        }
      });
      const editingNavHidden=!(await nav.isVisible());
      await mp4.locator("[data-k=dateVideo]").fill(date(2,"16"));
      await mp4.locator("[data-k=titre]").fill("MP4 déplacé");
      const save=mp4.locator("[data-save]");
      await save.evaluate(b=>b.scrollIntoView({block:"end",behavior:"instant"}));
      const position=await save.boundingBox();
      assert(position.y+position.height/2>844-64,"Le bouton se trouve dans la zone basse de l'écran");
      await save.click();
      try{
        await page.waitForFunction(()=>document.querySelector("#msg")?.textContent==="Vidéo enregistrée.",null,{timeout:5000});
      }catch(error){
        console.log("Diagnostic clic mobile",JSON.stringify({position,editingNavHidden,trace:await page.evaluate(()=>window.__videoInputTrace),message:await page.locator("#msg").textContent()}));
        throw error;
      }
      assert(editingNavHidden,"La navigation ne doit pas recouvrir les actions pendant l'édition");
      await waitTitles("#list details summary strong",["MP4 déplacé","Vidéo masquée"]);
      assert(await nav.isVisible(),"La navigation revient après l'enregistrement");
      assert.equal(f.videos().find(v=>v.fichier===old).dateVideo,date(2,"16"));
      assert.equal(f.videos().find(v=>v.youtubeId==="BBBBBBBBBBB").titre,"YouTube ancien");
      await pick(year(1),true);
      await waitTitles("#list details summary strong",["Publication message","YouTube ancien"]);
      const published=page.locator("#list .published-media-card");
      await published.locator("summary").tap();
      assert(!(await nav.isVisible()),"La navigation ne recouvre pas non plus une publication");
      await published.locator("input[type=date]").fill(date(3));
      const publishedSave=published.locator("button[type=submit]");
      await publishedSave.evaluate(b=>b.scrollIntoView({block:"end",behavior:"instant"}));
      await publishedSave.tap();
      await waitTitles("#list details summary strong",["Publication message"]);
      assert(await nav.isVisible(),"Navigation rétablie après la publication");
      assert.equal(f.d.prepare("SELECT date_media FROM published_attachments WHERE id=?").get(id).date_media,date(3));
      await pick(year(1),true);
      await waitTitles("#list details summary strong",["YouTube ancien"]);
      const yt=page.locator("#list details").filter({hasText:"YouTube ancien"});
      await yt.locator("summary").tap();
      assert(!(await nav.isVisible()));
      await yt.locator("summary").tap();
      assert(await nav.isVisible(),"Fermer la fiche rétablit la navigation sans enregistrer");
      await yt.locator("summary").tap();
      await yt.locator("[data-del]").tap();
      await page.locator("dialog [value=yes]").click();
      await page.waitForFunction(()=>document.querySelector("#msg").textContent.includes("retirée"));
      assert(!f.videos().some(v=>v.youtubeId==="BBBBBBBBBBB"));
      assert(f.videos().some(v=>v.fichier===old));
      await pick("undated",true);
      assert.deepEqual((await adminTitles()).sort(),["Date invalide","MP4 sans date"].sort());
    });
    await t.test("admin : date MP4 visible dès l'ajout, 50 Mo conservés, aucun débordement horizontal",async()=>{
      await page.locator('[data-view="add"]').click();
      await page.locator('input[name="video-source"][value="file"]').check();
      assert(await page.locator("#date").isVisible());
      assert(await page.locator("#event").isVisible());
      assert.match(await page.locator("#file-fields").textContent(),/50 Mo/);
      await page.locator("#title").fill("MP4 ajouté par navigateur");
      await page.locator("#date").fill(date(4));
      await page.locator("#video-file").setInputFiles({name:"fictif.mp4",mimeType:"video/mp4",buffer:bytes});
      await page.locator("#add").click();
      await page.waitForFunction(()=>document.querySelector("#msg").textContent==="Vidéo MP4 ajoutée à la galerie.");
      assert.equal(f.videos().find(v=>v.titre==="MP4 ajouté par navigateur").dateVideo,date(4));
      await page.locator('[data-view="gallery"]').click();
      await waitTitles("#list details summary strong",["MP4 ajouté par navigateur"]);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1));
      assert.deepEqual(errors,[]);
    });
  } finally {if(browser)await browser.close();f.close();}
});

// DOM minimal pour exécuter les véritables fonctions inline sans navigateur ni réseau.
const vm=require("node:vm");
const camel=s=>s.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
const unescapeHTML=s=>s.replace(/&(?:amp|lt|gt|quot|#39);/g,m=>({"&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&#39;":"'"}[m]));
class Node {
  constructor(tag="div",attrs={}){
    this.tag=tag;this.attrs=attrs;this.dataset={};this.children=[];this.parentElement=null;
    this.className=attrs.class||"";this.type=attrs.type||"";this.value=attrs.value||"";this.checked="checked" in attrs;
    this.classList={toggle:()=>{},add:()=>{},remove:()=>{},contains:()=>false};
    for(const [k,v] of Object.entries(attrs))if(k.startsWith("data-"))this.dataset[camel(k.slice(5))]=v;
  }
  append(...nodes){for(const node of nodes){node.remove();node.parentElement=this;this.children.push(node);}}
  remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(n=>n!==this);this.parentElement=null;}
  replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];this.append(...nodes);}
  matches(selector){
    if(selector.startsWith("."))return this.className.split(" ").includes(selector.slice(1));
    const a=selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if(a){const v=a[1].startsWith("data-")?this.dataset[camel(a[1].slice(5))]:this.attrs[a[1]];return v!==undefined&&(a[2]===undefined||v===a[2]);}
    return this.tag===selector;
  }
  querySelectorAll(selector){return this.children.flatMap(n=>[...(n.matches(selector)?[n]:[]),...n.querySelectorAll(selector)]);}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
  closest(selector){for(let n=this;n;n=n.parentElement)if(n.matches(selector))return n;return null;}
  focus(){this.focused=true;}
  pause(){this.paused=true;}
  set textContent(s){this._text=String(s);this.replaceChildren();}
  get textContent(){return (this._text||"")+this.children.map(n=>n.textContent).join("");}
  set innerHTML(html){
    this._html=html;this._text="";this.replaceChildren();
    const stack=[this], voids=new Set(["input","img","br","source"]);
    for(const m of html.matchAll(/<\/(\w+)\s*>|<(\w+)([^>]*)>|([^<]+)/g)){
      const parent=stack.at(-1);
      if(m[1]){if(stack.length>1)stack.pop();}
      else if(m[2]){
        const attrs={};
        for(const a of m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g))attrs[a[1]]=unescapeHTML(a[2]||"");
        const n=new Node(m[2],attrs);parent.append(n);
        if(!voids.has(m[2]))stack.push(n);
      }else parent._text=(parent._text||"")+unescapeHTML(m[4]);
    }
  }
  get innerHTML(){return this._html||"";}
}
function between(src,first,last){const a=src.indexOf(first);const b=src.indexOf(last,a);assert(a>=0&&b>a);return src.slice(a,b);}
function inlineCode(html){
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter(m=>!m[1].includes("application/ld+json")&&!m[1].includes("src=")).map(m=>m[2]);
}
const esc = s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const nodes = ids=>Object.fromEntries(ids.map(id=>[id,new Node("div",{id})]));
const pressYear=(box,y)=>box.querySelector('[data-year="'+y+'"]').onclick();
const titles=(list)=>list.querySelectorAll("strong").map(n=>n.textContent);
test("Interface réelle : syntaxe de tous les scripts inline",()=>{
  for (const f of ["index.html","admin-videos.html"])for(const s of inlineCode(fs.readFileSync(f,"utf8")))new vm.Script(s);
});
test("Interface publique en DOM simulé : années, les deux lecteurs et photos",async t=>{
  const html=fs.readFileSync("index.html","utf8");
  const dom=nodes(["photoYears","photoGallery","videoYears","videoGallery","videoPlayer"]);
  const visible=fixture.filter(v=>v.visible).concat([{fichier:"publication-"+id,titre:"Publication message",dateVideo:date(1,"20"),url:api+"/api/published/file?id="+id}]);
  visible.sort((a,b)=>String(b.dateVideo||b.ajouteLe).localeCompare(String(a.dateVideo||a.ajouteLe)));
  const ctx=vm.createContext({$:s=>dom[s.slice(1)],PHOTOS:[{titre:"Photo témoin",datePhoto:date(1),url:"photo.jpg"}],VIDEOS:visible,esc});
  vm.runInContext(between(html,"      let photoYear = null,","      function render(j)"),ctx);
  const selected=()=>dom.videoYears.querySelectorAll("button").find(b=>b.attrs["aria-pressed"]==="true").dataset.year;
  const videoTitles=()=>dom.videoGallery.querySelectorAll("p").map(n=>n.textContent);
  await t.test("année actuelle, seuls ses médias sont injectés",()=>{
    ctx.resetVideoYear();ctx.renderVideoGallery();
    assert.deepEqual(dom.videoYears.querySelectorAll("button").map(n=>n.textContent),[year(0),year(1),"Non datées"]);
    assert.equal(selected(),year(0));
    assert.deepEqual(videoTitles(),["YouTube actuelle"]);
    assert(!dom.videoGallery.innerHTML.includes(old));
    assert(!dom.videoGallery.innerHTML.includes(id));
  });
  await t.test("archives : ordre et lecture MP4, publication et YouTube corrects",()=>{
    pressYear(dom.videoYears,year(1));
    assert.deepEqual(videoTitles(),["Publication message","MP4 ancien","YouTube ancien"]);
    const btns=dom.videoGallery.querySelectorAll("[data-video-direct]");
    btns[0].onclick();assert(dom.videoPlayer.innerHTML.includes(id));
    btns[1].onclick();assert(dom.videoPlayer.innerHTML.includes(old));assert(dom.videoPlayer.innerHTML.includes("MP4 ancien"));
    dom.videoGallery.querySelector("[data-video]").onclick();
    assert(dom.videoPlayer.innerHTML.includes("embed/BBBBBBBBBBB"));assert(dom.videoPlayer.innerHTML.includes("YouTube ancien"));
    assert(dom.videoYears.querySelector('[data-year="'+year(1)+'"]').focused);
  });
  await t.test("sans date et date invalide, arrêt du lecteur et retour à l'année courante",()=>{
    pressYear(dom.videoYears,"undated");
    assert.equal(dom.videoPlayer.innerHTML,"");
    assert.deepEqual(videoTitles().sort(),["Date invalide","MP4 sans date"].sort());
    ctx.renderVideoGallery();assert.equal(selected(),"undated");
    ctx.resetVideoYear();ctx.renderVideoGallery();assert.equal(selected(),year(0));
  });
  await t.test("année courante vide, accès à l'année précédente",()=>{
    ctx.VIDEOS=ctx.VIDEOS.filter(v=>v.dateVideo!==date(0));
    ctx.resetVideoYear();ctx.renderVideoGallery();
    assert.equal(selected(),year(0));assert.match(dom.videoGallery.innerHTML,/Aucune vidéo pour cette année/);
    pressYear(dom.videoYears,year(1));assert.equal(videoTitles().length,3);
  });
  await t.test("photos inchangées : mêmes années et même contenu",()=>{
    ctx.resetPhotoYear();ctx.renderPhotoGallery();
    assert.deepEqual(dom.photoYears.querySelectorAll("button").map(n=>n.textContent),[year(0),year(1)]);
    pressYear(dom.photoYears,year(1));assert.match(dom.photoGallery.innerHTML,/Photo témoin/);
  });
});
test("Administration en DOM simulé : classement, sauvegarde et suppression correctes",async t=>{
  const html=fs.readFileSync("admin-videos.html","utf8");
  const dom=nodes(["videoYears","list","msg"]);
  const root=new Node();root.append(...Object.values(dom));
  let persisted=structuredClone(fixture), lastCall=null;
  const ctx=vm.createContext({document:{getElementById:id=>dom[id],querySelectorAll:s=>root.querySelectorAll(s)},window:{},queueMicrotask,baletiConfirm:async()=>true,console,
    baletiApi:async()=>{}});
  vm.runInContext(fs.readFileSync("admin-common.js","utf8"),ctx);
  ctx.window.baletiApi=async (url,opt)=>{
    const b=JSON.parse(opt.body);lastCall={url,b};
    if(url.endsWith("/update")) persisted=persisted.map(v=>v.fichier? v.fichier===b.fichier?{...v,...b}:v :v.youtubeId===b.youtubeId?{...v,...b}:v);
    if(url.endsWith("/delete")) persisted=persisted.filter(v=>v.fichier?v.fichier!==b.fichier:v.youtubeId!==b.youtubeId);
    return {ok:true,videos:structuredClone(persisted)};
  };
  vm.runInContext(between(html,"      const API = ","      async function load()"),ctx);
  const publication={id,kind:"video",date_media:date(1,"20"),title:"Publication message"};
  const card=new Node("details",{class:"item published-media-card"});const summary=new Node("summary"), strong=new Node("strong");strong.textContent=publication.title;summary.append(strong);card.append(summary);
  ctx.initial=structuredClone(fixture);ctx.published=[publication];ctx.cards=[{node:card,item:publication}];
  vm.runInContext("videos=chronoAdmin(initial,'dateVideo');publishedVideos=published;let publishedCards=cards;",ctx);
  vm.runInContext(between(html,"        window.__mergePublishedGallery = () => {","        async function refresh()"),ctx);
  const refresh=async()=>{ctx.render();await Promise.resolve();};
  const choose=async y=>{pressYear(dom.videoYears,y);await Promise.resolve();};
  await t.test("années réunies, vidéos masquées conservées en administration",async()=>{
    await refresh();
    assert.deepEqual(dom.videoYears.querySelectorAll("button").map(n=>n.textContent),[year(0),year(1),year(2),"Non datées"]);
    assert.deepEqual(titles(dom.list),["YouTube actuelle"]);
    await choose(year(1));assert.deepEqual(titles(dom.list),["Publication message","MP4 ancien","YouTube ancien"]);
    await choose(year(2));assert.deepEqual(titles(dom.list),["Vidéo masquée"]);
    await choose("undated");assert.deepEqual(titles(dom.list).sort(),["Date invalide","MP4 sans date"].sort());
  });
  await t.test("date MP4 modifiée : déplacement et index réel, pas index du sous-ensemble",async()=>{
    await choose(year(1));
    const mp4=dom.list.querySelectorAll("[data-video-index]").find(n=>n.textContent.includes("MP4 ancien"));
    assert(mp4);
    mp4.querySelector('[data-k="dateVideo"]').value=date(2,"16");
    mp4.querySelector('[data-k="titre"]').value="MP4 déplacé";
    await mp4.querySelector("[data-save]").onclick();await Promise.resolve();
    assert.equal(lastCall.b.fichier,old);
    assert.equal(lastCall.b.dateVideo,date(2,"16"));
    assert.deepEqual(titles(dom.list),["MP4 déplacé","Vidéo masquée"]);
    assert.equal(persisted.find(v=>v.youtubeId==="BBBBBBBBBBB").titre,"YouTube ancien");
  });
  await t.test("suppression de la bonne vidéo YouTube dans une année filtrée",async()=>{
    await choose(year(1));
    const yt=dom.list.querySelectorAll("[data-video-index]").find(n=>n.textContent.includes("YouTube ancien"));
    await yt.querySelector("[data-del]").onclick();await Promise.resolve();
    assert.equal(lastCall.b.youtubeId,"BBBBBBBBBBB");
    assert(persisted.some(v=>v.fichier===old));
    assert.deepEqual(titles(dom.list),["Publication message"]);
  });
  await t.test("publication seule dans une année : elle reste visible, pas de message vide",async()=>{
    publication.date_media=date(3);
    await refresh();
    await choose(year(3));
    assert.deepEqual(titles(dom.list),["Publication message"]);
    assert(!dom.list.querySelector("p"));
  });
});
