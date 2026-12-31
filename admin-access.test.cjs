const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const {readFileSync}=require("node:fs");
const SITE="https://baletisauvage.github.io";
const API="https://test-local.invalid";
const PASS="mot-de-passe-de-test-invente";
const START=Date.UTC(2026,11,30,12,0,0);
const IP="192.0.2.1";

async function setup(t){
  const {default:worker}=await import("./worker.js");
  const {ensureInitialized}=await import("./worker/database.js");
  const db=new DatabaseSync(":memory:");
  let external=0;
  const oldFetch=global.fetch,oldNow=Date.now;
  let clock=START;
  global.fetch=async()=>{external++;throw Error("Appel externe interdit");};
  Date.now=()=>clock;
  class Q{
    constructor(sql,args=[]){this.sql=sql;this.args=args;}
    bind(...args){return new Q(this.sql,args);}
    async first(){
      const value=db.prepare(this.sql).get(...this.args)||null;
      // Model D1 latency after reading the snapshot: simultaneous requests
      // can see the same old row before a subsequent write.
      await new Promise(resolve=>setTimeout(resolve,5));
      return value;
    }
    async all(){return {results:db.prepare(this.sql).all(...this.args)};}
    async run(){return {meta:{changes:Number(db.prepare(this.sql).run(...this.args).changes)}};}
  }
  const DB={prepare:sql=>new Q(sql),async batch(qs){
    db.exec("BEGIN");try{const results=[];for(const q of qs)results.push(await q.run());db.exec("COMMIT");return results;}
    catch(e){db.exec("ROLLBACK");throw e;}
  }};
  await ensureInitialized(DB);
  t.after(()=>{global.fetch=oldFetch;Date.now=oldNow;db.close();assert.equal(external,0);});
  const env={DB,ADMIN_PASSWORD:PASS};
  const req=(url,{method="GET",cookie="",data,raw,ip=IP,origin=SITE}={})=>worker.fetch(new Request(API+url,{method,headers:{...(origin?{Origin:origin}:{}),"CF-Connecting-IP":ip,...(cookie?{Cookie:cookie}:{}),...(method==="POST"?{"Content-Type":"application/json"}:{})},...(method==="POST"?{body:raw===undefined?JSON.stringify(data??{}):raw}:{})}),env);
  const login=(password=PASS,ip=IP)=>req("/api/login",{method:"POST",data:{password},ip});
  return {db,req,login,advance(ms){clock+=ms;},env};
}
test("Administration : protection des routes privées et connexion atomique",async t=>{
  const f=await setup(t);
  const rows=()=>f.db.prepare("SELECT failures,first_failure,last_failure FROM admin_login_rate").all();
  await t.test("65 routes protégées : absence, format invalide, faux cookie, session expirée",async()=>{
    const source=readFileSync(__dirname+"/worker.js","utf8");
    const start=source.indexOf('if (!(await auth(request, env)))\n        return apiError(json, "Non autoris');
    assert(start>=0,"Garde globale non retrouvée");
    const routes=[...source.slice(start).matchAll(/p === "(\/api\/[^"]+)"\s*&&\s*request.method === "(GET|POST)"/g)].map(m=>[m[1],m[2]]);
    routes.push(["/api/published/admin/file","GET"],["/api/media/trash","POST"],["/api/media/restore","POST"],["/api/media/purge","POST"]);
    assert.equal(routes.length,65);
    const expired="a".repeat(64),now=Math.floor(Date.now()/1000);
    f.db.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(createHash("sha256").update(expired).digest("hex"),now-1,now-300);
    let n=0;
    for(const [path,method] of routes){
      for(const cookie of ["","baleti_admin=malforme","baleti_admin="+"b".repeat(64),"baleti_admin="+expired]){
        const r=await f.req(path,{method,cookie});assert.equal(r.status,401,method+" "+path);n++;
      }
    }
    assert.equal(n,260);
  });
  await t.test("Requêtes invalides et origine externe ne consomment pas le quota",async()=>{
    assert.equal((await f.req("/api/login",{method:"POST",raw:"!"})).status,400);
    assert.equal((await f.req("/api/login",{method:"POST",data:{password:"x".repeat(257)}})).status,400);
    assert.equal((await f.req("/api/login",{method:"POST",data:{password:PASS},origin:"https://other.invalid"})).status,403);
    assert.equal(rows().length,0);
  });
  await t.test("8 tentatives simultanées : exactement 5 erreurs et 3 blocages, compteur 5",async()=>{
    const statuses=(await Promise.all(Array.from({length:8},()=>f.login("incorrect")))).map(r=>r.status);
    assert.equal(statuses.filter(x=>x===401).length,5);
    assert.equal(statuses.filter(x=>x===429).length,3);
    assert.equal(rows().length,1);assert.equal(rows()[0].failures,5);
  });
  await t.test("Même IP bloquée y compris avec bon mot de passe ; IP distincte indépendante",async()=>{
    assert.equal((await f.login()).status,429);
    assert.equal((await f.login("incorrect","192.0.2.2")).status,401);
    assert.equal(rows().length,2);
  });
  await t.test("Fenêtre de quinze minutes : bloqué à 899 s, réinitialisé à 900 s",async()=>{
    f.advance(899000);assert.equal((await f.login()).status,429);
    f.advance(1000);assert.equal((await f.login("incorrect")).status,401);
    assert.equal(rows().find(r=>r.first_failure===Math.floor(Date.now()/1000)).failures,1);
  });
  await t.test("Connexion réussie : cookies sécurisés, compteur effacé, session valide et logout effectif",async()=>{
    const r=await f.login();assert.equal(r.status,200);
    const h=r.headers.get("Set-Cookie");assert.match(h,/HttpOnly/);assert.match(h,/Secure/);
    const cookie=h.split(";")[0];assert.equal((await(await f.req("/api/session",{cookie})).json()).authenticated,true);
    assert(!rows().some(r=>r.first_failure===Math.floor(Date.now()/1000)));
    assert.equal((await f.req("/api/logout",{method:"POST",cookie})).status,200);
    assert.equal((await(await f.req("/api/session",{cookie})).json()).authenticated,false);
    assert.equal((await f.req("/api/published/admin/file?id=00000000-0000-4000-8000-000000000001",{cookie})).status,401);
  });
});
