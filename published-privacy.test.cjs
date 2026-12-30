const {test} = require("node:test");
const assert = require("node:assert/strict");
const {DatabaseSync} = require("node:sqlite");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");

const SITE = "https://baletisauvage.github.io";
const ADMIN = "https://baleti-admin-secure.baletisauvage.workers.dev";
const API = "https://baleti-test.invalid";
const publicFile = id => "/api/published/file?id=" + id;
const adminFile = id => "/api/published/admin/file?id=" + id;
const id = n => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const types = [["photo","image/jpeg","jpg"],["video","video/mp4","mp4"],["document","application/pdf","pdf"]];
const items = types.flatMap(([kind,mime,ext],i) =>
  [1,0].map((visible,j) => ({
    id:id(i*2+j+1), kind,mime,visible, name:kind+"."+ext,
    title:kind+(visible?" visible":" masqué"), bytes:Buffer.from("données fictives "+kind+" "+visible)
  }))
);
const hidden = items.filter(x=>!x.visible), visible = items.filter(x=>x.visible);
const neverStored = id(99), unknown = id(100);
const noCache = r => {
  assert.match(r.headers.get("Cache-Control"), /no-store/);
  assert.equal(r.headers.get("CDN-Cache-Control"), "no-store");
  assert.equal(r.headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
};
test("Confidentialité : Worker réel, D1 SQLite, B2 fictif sans accès réseau", async t => {
  const d = new DatabaseSync(":memory:");
  class Q {
    constructor(q,args=[]){this.q=q;this.args=args;}
    bind(...args){return new Q(this.q,args);}
    async first(){return d.prepare(this.q).get(...this.args)||null;}
    async all(){return {results:d.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(d.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB = {prepare:q=>new Q(q),async batch(qs){d.exec("BEGIN");try{const rs=[];for(const q of qs)rs.push(await q.run());d.exec("COMMIT");return rs;}catch(e){d.exec("ROLLBACK");throw e;}}};
  const {default:worker}=await import("./worker.js");
  const {ensureInitialized}=await import("./worker/database.js");
  await ensureInitialized(DB);
  d.exec("CREATE TABLE b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT)");
  const insert=d.prepare("INSERT INTO published_attachments(id,original_name,media_type,title,kind,date_media,visible) VALUES(?,?,?,?,?,?,?)");
  for(const item of items){
    insert.run(item.id,item.name,item.mime,item.title,item.kind,"2025-02-20",item.visible);
    d.prepare("INSERT INTO b2_file_index VALUES(?,?,?,?)").run("published/"+item.id,item.id,"published/"+item.id,item.mime);
  }
  const env = {DB, ADMIN_PASSWORD:"mot-de-passe-fictif", B2_KEY_ID:"simulation",B2_APPLICATION_KEY:"simulation",B2_BUCKET_ID:"simulation"};
  const previous = global.fetch;
  let calls=0;
  global.fetch=async (url,opt={})=>{
    calls++;
    const u=new URL(String(url));
    if(u.hostname==="api.backblazeb2.com"&&u.pathname.endsWith("/b2_authorize_account"))
      return Response.json({authorizationToken:"simulation",apiInfo:{storageApi:{apiUrl:"https://fake.invalid",allowed:{bucketId:"simulation"}}}});
    if(u.hostname==="fake.invalid"&&u.pathname.endsWith("/b2_download_file_by_id")){
      assert.equal(opt.headers.Authorization,"simulation");
      const item=items.find(x=>x.id===u.searchParams.get("fileId"));
      if(item)return new Response(item.bytes);
    }
    throw Error("Appel externe interdit: "+url);
  };
  const req=(url,{cookie="",origin=SITE,method="GET",body,headers={}}={})=>worker.fetch(new Request(API+url,{method,headers:{...(origin?{Origin:origin}:{}),...(cookie?{Cookie:cookie}:{}),...(body?{"Content-Type":"application/json"}:{}),...headers},body:body?JSON.stringify(body):undefined}),env);
  try{
    const login=await req("/api/login",{method:"POST",body:{password:env.ADMIN_PASSWORD}});
    assert.equal(login.status,200);
    const cookie=login.headers.get("Set-Cookie").split(";")[0];
    const expired="e".repeat(64), now=Math.floor(Date.now()/1000);
    d.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(createHash("sha256").update(expired).digest("hex"),now-1,now-300);
    await t.test("Les deux listes publiques excluent les trois médias masqués",async()=>{
      const r=await req("/api/published"); assert.equal(r.status,200);noCache(r);
      assert.deepEqual((await r.json()).items.map(x=>x.id).sort(),visible.map(x=>x.id).sort());
      const p=await req("/api/public");assert.equal(p.status,200);noCache(p);
      const data=await p.json();
      const publicItems=[...data.photos,...data.videos,...data.papers];
      assert.deepEqual(publicItems.map(x=>x.titre).sort(),visible.map(x=>x.title).sort());
    });
    await t.test("Liste privée : session obligatoire, les six publications sont conservées",async()=>{
      assert.equal((await req("/api/published/admin")).status,401);
      const r=await req("/api/published/admin",{cookie}); assert.equal(r.status,200);noCache(r);
      assert.deepEqual((await r.json()).items.map(x=>x.id).sort(),items.map(x=>x.id).sort());
    });
    await t.test("Ancien lien public : masqué ou inconnu, 404 identique sans appel B2",async()=>{
      const before=calls;
      const absent=await req(publicFile(unknown));assert.equal(absent.status,404);
      const body=await absent.text();noCache(absent);
      for(const item of hidden){
        for(const c of ["",cookie]){
          const r=await req(publicFile(item.id),{cookie:c});assert.equal(r.status,404);noCache(r);assert.equal(await r.text(),body);
        }
      }
      assert.equal(calls,before);
    });
    await t.test("Route administrative : session absente, falsifiée, expirée, ou identifiant invalide",async()=>{
      const before=calls;
      for(const c of ["","baleti_admin="+"a".repeat(64),"baleti_admin="+expired]){
        for(const item of [...items,{id:unknown},{id:"invalide"}]){
          const r=await req(adminFile(item.id),{cookie:c});assert.equal(r.status,401);noCache(r);
        }
      }
      assert.equal((await req(adminFile("invalide"),{cookie})).status,400);
      assert.equal(calls,before);
    });
    await t.test("Téléchargements publics visibles : octets et types MIME inchangés",async()=>{
      for(const item of visible){
        const r=await req(publicFile(item.id),{origin:""});assert.equal(r.status,200);
        assert.equal(r.headers.get("Content-Type"),item.mime);
        assert.equal(r.headers.get("X-Content-Type-Options"),"nosniff");
        assert.match(r.headers.get("Content-Security-Policy"),/sandbox/);
        noCache(r); assert.deepEqual(Buffer.from(await r.arrayBuffer()),item.bytes);
      }
    });
    await t.test("Aperçu et téléchargement privé : tous types, visibles et masqués",async()=>{
      for(const item of items){
        const r=await req(adminFile(item.id),{cookie});assert.equal(r.status,200);noCache(r);
        assert.equal(r.headers.get("Content-Type"),item.mime);
        assert.equal(r.headers.get("Content-Disposition"),'inline; filename="'+item.name+'"');
        assert.equal(r.headers.get("Access-Control-Allow-Credentials"),"true");
        assert.match(r.headers.get("Vary"),/Cookie/);
        assert.deepEqual(Buffer.from(await r.arrayBuffer()),item.bytes);
      }
    });
    await t.test("Fichier absent de B2 : jamais de succès vide",async()=>{
      insert.run(neverStored,"absent.pdf","application/pdf","Absent","document","2025-02-20",1);
      const before=calls;
      for(const [url,c] of [[publicFile(neverStored),""],[adminFile(neverStored),cookie]]){
        const r=await req(url,{cookie:c});assert.equal(r.status,404);noCache(r);
      }
      assert.equal(calls,before);
      d.prepare("DELETE FROM published_attachments WHERE id=?").run(neverStored);
    });
    await t.test("CORS : origines autorisées uniquement, session toujours requise",async()=>{
      for(const origin of [SITE,ADMIN]){
        const r=await req(adminFile(hidden[0].id),{origin,method:"OPTIONS",headers:{"Access-Control-Request-Method":"GET","Access-Control-Request-Headers":"Range"}});
        assert.equal(r.status,204);assert.equal(r.headers.get("Access-Control-Allow-Origin"),origin);noCache(r);
        const file=await req(adminFile(hidden[0].id),{cookie,origin});
        assert.equal(file.status,200);assert.equal(file.headers.get("Access-Control-Allow-Origin"),origin);
        assert.equal((await req(adminFile(hidden[0].id),{origin})).status,401);
      }
      const origin="https://tiers.invalid";
      assert.equal((await req(adminFile(hidden[0].id),{origin,method:"OPTIONS"})).status,403);
      const r=await req(adminFile(hidden[0].id),{cookie,origin});assert.notEqual(r.headers.get("Access-Control-Allow-Origin"),origin);
    });
    await t.test("Masquage puis réaffichage : effet sur l'ancien lien et les listes sans suppression",async()=>{
      for(const item of visible){
        const data={id:item.id,title:item.title,date_media:"2025-02-20",visible:false};
        assert.equal((await req("/api/published/update",{method:"POST",body:data})).status,401);
        assert.equal((await req("/api/published/update",{cookie,method:"POST",body:data})).status,200);
        const before=calls;
        assert.equal((await req(publicFile(item.id))).status,404);
        assert.equal(calls,before);
        assert(!(await (await req("/api/published")).json()).items.some(x=>x.id===item.id));
        const p=await (await req("/api/public")).json();
        assert(![...p.photos,...p.videos,...p.papers].some(x=>x.titre===item.title));
        assert.equal((await req(adminFile(item.id),{cookie})).status,200);
        assert.equal((await req("/api/published/update",{cookie,method:"POST",body:{...data,visible:true}})).status,200);
        assert.equal((await req(publicFile(item.id))).status,200);
      }
    });
    await t.test("Déconnexion : le lien privé est révoqué même avec l'ancien cookie",async()=>{
      assert.equal((await req("/api/logout",{cookie,method:"POST",body:{}})).status,200);
      const before=calls;
      assert.equal((await req(adminFile(hidden[0].id),{cookie})).status,401);
      assert.equal(calls,before);
    });
  } finally {global.fetch=previous;d.close();}
});

test("Les trois interfaces administratives utilisent le lien privé et transmettent la session",()=>{
  const common=readFileSync(__dirname+"/admin-common.js","utf8");
  assert(!common.includes("/api/published/file?id="));
  assert.equal(common.split("/api/published/admin/file?id=").length-1,1);
  assert(common.includes('fetch(url, { credentials: "include", cache: "no-store" })'));
  for(const name of ["admin-photos.html","admin-videos.html","admin-papiers.html"]){
    const src=readFileSync(__dirname+"/"+name,"utf8");
    assert(!src.includes("/api/published/file?id="),name);
    assert.equal(src.split("/api/published/admin/file?id=").length-1,1,name);
    assert(src.includes("window.baletiDownloadPublished(api, item,"),name);
    assert(src.includes('src="admin-common.js?v=phase6-4"'),name);
    for(const script of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
      if(!/\bsrc\s*=|type\s*=\s*["']module/i.test(script[1])) new vm.Script(script[2],{filename:name});
    }
    if(name==="admin-photos.html")assert.equal(src.split('crossorigin="use-credentials"').length-1,2);
    if(name==="admin-videos.html")assert(src.includes('video.crossOrigin = "use-credentials"'));
    if(name==="admin-papiers.html"){
      assert(src.includes("getDocument({ url, withCredentials })"));
      assert.match(src,/item\.media_type,\s*true,\s*\);/);
    }
  }
});
