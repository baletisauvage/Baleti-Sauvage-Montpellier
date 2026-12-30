const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const {createHmac}=require('node:crypto');

const SITE='https://baletisauvage.github.io';
const API='https://local-forum.invalid';
const MIN=60_000,DAY=86_400_000,TTL=3*DAY;
const BASE=Date.UTC(2026,11,30,23,59,30);
const secret='ab'.repeat(32); // fictitious value, never a deployment secret
const schema=fs.readFileSync(path.join(__dirname,'forum/schema.sql'),'utf8');
const gmailSchema=fs.readFileSync(path.join(__dirname,'migrations/0001_gmail_outbox.sql'),'utf8');
const body={nickname:'Sauvage',body:'Message de test'};

async function fixture(t){
  const {default:worker}=await import('./worker.js');
  const {ensureInitialized}=await import('./worker/database.js');
  const d=new DatabaseSync(':memory:');
  d.exec(schema);
  d.exec(gmailSchema);
  const counters={batch:0,requests:0,external:0};
  class Query{
    constructor(sql,args=[]){this.sql=sql;this.args=args;}
    bind(...args){return new Query(this.sql,args);}
    execute(){
      const q=d.prepare(this.sql);
      if(/^\s*(SELECT|PRAGMA)\b/i.test(this.sql))return {success:true,results:q.all(...this.args),meta:{changes:0}};
      return {success:true,results:[],meta:{changes:Number(q.run(...this.args).changes)}};
    }
    async first(){return this.execute().results[0]||null;}
    async all(){return this.execute();}
    async run(){return this.execute();}
  }
  const DB={prepare(sql){return new Query(sql)},async batch(queries){
    counters.batch++;
    // Like D1 batch, run all statements in one ordered transaction.
    // No await inside: concurrent simulated requests cannot interleave.
    d.exec('BEGIN');try{const results=queries.map(q=>q.execute());d.exec('COMMIT');return results;}
    catch(e){d.exec('ROLLBACK');throw e;}
  }};
  await ensureInitialized(DB);
  let now=BASE;
  const oldNow=Date.now,oldFetch=global.fetch;
  Date.now=()=>now;
  global.fetch=async()=>{counters.external++;throw Error('Network forbidden in forum regression tests');};
  t.after(()=>{Date.now=oldNow;global.fetch=oldFetch;d.close();assert.equal(counters.external,0)});
  const env={DB,ADMIN_PASSWORD:'fake-admin-password',FORUM_RATE_SECRET:secret};
  const req=(url,{method='GET',data,raw,ip='192.0.2.1',origin=SITE,cookie,extra={},headers={}}={})=>{
    counters.requests++;
    return worker.fetch(new Request(API+url,{method,headers:{
      ...(origin?{Origin:origin}:{}),...(ip?{'CF-Connecting-IP':ip}:{}),
      ...(cookie?{Cookie:cookie}:{}),...(method==='POST'?{'Content-Type':'text/plain'}:{}),...headers},
      body:method==='POST'?(raw===undefined?JSON.stringify(data):raw):undefined}),{...env,...extra});
  };
  const publish=(data=body,options={})=>req('/api/forum',{method:'POST',data,...options});
  const get=async()=>{const r=await req('/api/forum');assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');return (await r.json()).posts;};
  const login=async()=>{const r=await req('/api/login',{method:'POST',data:{password:env.ADMIN_PASSWORD},headers:{'Content-Type':'application/json'}});assert.equal(r.status,200);return r.headers.get('Set-Cookie').split(';')[0];};
  const posts=()=>d.prepare('SELECT * FROM forum_posts ORDER BY id').all();
  const limits=()=>d.prepare('SELECT * FROM forum_limits ORDER BY fingerprint').all();
  const seed=(id,expiry,hidden=0,parent=null)=>d.prepare('INSERT INTO forum_posts(id,parent_id,nickname,body,created_at,expires_at,hidden) VALUES(?,?,?,?,?,?,?)').run(id,parent,'Fixture','Données fictives',expiry-TTL,expiry,hidden);
  return {worker,d,env,req,publish,get,posts,limits,seed,login,counters,setTime(v){now=v},now:()=>now};
}

test('Forum : inscription publique et limitation atomique, minute glissante',async t=>{
  const f=await fixture(t);
  await t.test('Validation et CORS : refus sans créer de message ni consommer le délai',async()=>{
    assert.equal((await f.publish({...body,nickname:'<bad>'})).status,400);
    assert.equal((await f.publish(body,{raw:'not JSON'})).status,400);
    assert.equal((await f.publish({...body,body:'x'.repeat(801)})).status,400);
    assert.equal((await f.publish(body,{origin:'https://other.invalid'})).status,403);
    assert.equal(f.posts().length,0);assert.equal(f.limits().length,0);
    const pre=await f.req('/api/forum',{method:'OPTIONS'});
    assert.equal(pre.status,204);assert.equal(pre.headers.get('Access-Control-Allow-Origin'),SITE);
  });
  await t.test('Secret absent ou invalide, IP de confiance absente : échec fermé ; lecture disponible',async()=>{
    for(const value of [undefined,'too-short']){
      assert.equal((await f.publish(body,{extra:{FORUM_RATE_SECRET:value}})).status,503);
    }
    const missing=await f.publish(body,{ip:null,headers:{'X-Forwarded-For':'192.0.2.99'}});
    assert.equal(missing.status,503);
    assert.equal((await f.req('/api/forum',{extra:{FORUM_RATE_SECRET:undefined},ip:null})).status,200);
    assert.equal(f.posts().length,0);assert.equal(f.limits().length,0);
  });
  await t.test('Première publication : 201, expiration exacte à 72 h et empreinte HMAC',async()=>{
    const batchBefore=f.counters.batch;
    const r=await f.publish();
    assert.equal(r.status,201);
    const j=await r.json(), row=f.posts()[0], mark=f.limits()[0];
    assert.equal(j.expires_at,BASE+TTL);assert.equal(row.expires_at,j.expires_at);
    assert.equal(row.created_at,BASE);assert.equal(row.parent_id,null);
    assert.equal(f.counters.batch,batchBefore+1,'One D1 round-trip for successful publication');
    const expected=createHmac('sha256',secret).update('baleti-forum-rate:v1:192.0.2.1').digest('hex');
    assert.equal(mark.fingerprint,expected);assert.equal(mark.last_post_at,BASE);
    assert(!JSON.stringify(mark).includes('192.0.2.1'));
    assert(!JSON.stringify(j).includes(secret));
    assert(!JSON.stringify(await f.get()).includes(expected));
  });
  await t.test('Même IP, autre pseudo ou X-Forwarded-For : 429 ; autre IP indépendante',async()=>{
    const r=await f.publish({...body,nickname:'Autre'},{headers:{'X-Forwarded-For':'192.0.2.100'}});
    assert.equal(r.status,429);assert.equal(r.headers.get('Retry-After'),'60');
    assert.equal(r.headers.get('Cache-Control'),'no-store');
    assert.match((await r.json()).error,/une minute/);
    assert.equal(f.posts().length,1);assert.equal(f.limits()[0].last_post_at,BASE);
    assert.equal((await f.publish(body,{ip:'192.0.2.2'})).status,201);
    assert.equal(f.posts().length,2);assert.equal(f.limits().length,2);
  });
  await t.test('Pas de remise à zéro à minuit ; seconde publication à 60 000 ms exactement',async()=>{
    f.setTime(BASE+30_000);
    assert.equal((await f.publish()).status,429);
    f.setTime(BASE+MIN-1);
    assert.equal((await f.publish()).status,429);
    f.setTime(BASE+MIN);
    assert.equal((await f.publish()).status,201);
    assert.equal(f.posts().length,3);assert.equal(f.limits().length,2);
    const stamp=f.limits().find(x=>x.last_post_at===BASE+MIN);
    assert(stamp);
  });
  await t.test('Douze requêtes concurrentes de la même IP : un seul message inséré',async()=>{
    const before=f.posts().length;
    const rs=await Promise.all(Array.from({length:12},(_,i)=>f.publish({...body,nickname:'Test '+i},{ip:'192.0.2.50'})));
    assert.equal(rs.filter(r=>r.status===201).length,1);
    assert.equal(rs.filter(r=>r.status===429).length,11);
    assert.equal(f.posts().length,before+1);
  });
  await t.test('Échec transactionnel : ni message ni délai ; nouvelle tentative possible',async()=>{
    const before=f.posts().length,limitCount=f.limits().length;
    f.d.exec("CREATE TRIGGER simulated_failure BEFORE INSERT ON forum_limits BEGIN SELECT RAISE(ABORT,'simulated failure'); END");
    assert.equal((await f.publish(body,{ip:'192.0.2.80'})).status,500);
    assert.equal(f.posts().length,before);assert.equal(f.limits().length,limitCount);
    f.d.exec('DROP TRIGGER simulated_failure');
    assert.equal((await f.publish(body,{ip:'192.0.2.80'})).status,201);
  });
});

test('Forum : réponses, visibilité et modération',async t=>{
  const f=await fixture(t);
  const first=await f.publish();
  assert.equal(first.status,201);
  const root=await first.json();
  await t.test('Réponses soumises au même délai que les discussions',async()=>{
    assert.equal((await f.publish({...body,parent_id:root.id})).status,429);
    const r=await f.publish({...body,parent_id:root.id},{ip:'192.0.2.2'});
    assert.equal(r.status,201);const child=await r.json();
    assert.equal(child.expires_at,root.expires_at);
    assert.equal(f.posts().find(p=>p.id===child.id).parent_id,root.id);
    assert.equal((await f.publish(body,{ip:'192.0.2.2'})).status,429);
    // Nested replies were never a supported operation.
    assert.equal((await f.publish({...body,parent_id:child.id},{ip:'192.0.2.3'})).status,404);
    assert.equal((await f.publish(body,{ip:'192.0.2.3'})).status,201);
  });
  await t.test('Discussion absente, expirée ou masquée : 404 sans consommer le délai',async()=>{
    const ip='192.0.2.4';
    const old='10000000-0000-4000-8000-000000000001';
    const hidden='10000000-0000-4000-8000-000000000002';
    f.seed(old,BASE);f.seed(hidden,BASE+MIN,1);
    for(const id of [old,hidden,'absent']){
      assert.equal((await f.publish({...body,parent_id:id},{ip})).status,404);
    }
    assert.equal((await f.publish(body,{ip})).status,201);
  });
  await t.test('Réponse tardive à une discussion valide : conserve sa date d’expiration initiale',async()=>{
    f.setTime(root.expires_at-1000);
    const r=await f.publish({...body,parent_id:root.id},{ip:'192.0.2.6'});
    assert.equal(r.status,201);
    const child=await r.json();assert.equal(child.expires_at,root.expires_at);
    const visible=await f.get();assert(visible.some(p=>p.id===child.id));
    f.setTime(root.expires_at);
    assert(!(await f.get()).some(p=>p.id===root.id||p.parent_id===root.id));
    assert.equal((await f.publish({...body,parent_id:root.id},{ip:'192.0.2.7'})).status,404);
  });
  await t.test('Modération : session réelle obligatoire et disparition du fil masqué',async()=>{
    f.setTime(BASE+2000);
    const newRoot=await (await f.publish(body,{ip:'192.0.2.10'})).json();
    const child=await (await f.publish({...body,parent_id:newRoot.id},{ip:'192.0.2.11'})).json();
    assert.equal((await f.req('/api/forum/admin')).status,403);
    assert.equal((await f.req('/api/forum/moderate',{method:'POST',data:{id:newRoot.id}})).status,403);
    const cookie=await f.login();
    assert.equal((await f.req('/api/forum/admin',{cookie})).status,200);
    const r=await f.req('/api/forum/moderate',{method:'POST',data:{id:newRoot.id},cookie});
    assert.equal(r.status,200);
    const visible=await f.get();assert(!visible.some(p=>p.id===newRoot.id||p.id===child.id));
    const admin=await (await f.req('/api/forum/admin',{cookie})).json();
    assert.equal(admin.posts.find(p=>p.id===newRoot.id).hidden,1);
    assert.equal(admin.posts.find(p=>p.id===child.id).hidden,1);
    assert.equal((await f.publish({...body,parent_id:newRoot.id},{ip:'192.0.2.12'})).status,404);
  });
});

test('Forum : purge physique, cron indépendant et conservation des données non expirées',async t=>{
  const f=await fixture(t);
  const {FORUM_PURGE_CRON}=await import('./worker/forum.js');
  const config=JSON.parse(fs.readFileSync(path.join(__dirname,'wrangler.jsonc'),'utf8'));
  assert.deepEqual(config.triggers.crons,['17 * * * *',FORUM_PURGE_CRON]);
  const expired='expired',expiredChild='expired-child',active='active',hidden='hidden-active';
  f.seed(expired,BASE);f.seed(expiredChild,BASE,0,expired);
  f.seed('old-hidden',BASE-MIN,1);f.seed(active,BASE+1);f.seed(hidden,BASE+TTL,1);
  for(const [id,time] of [['old',BASE-DAY-1],['boundary',BASE-DAY],['fresh',BASE-DAY+1]])
    f.d.prepare('INSERT INTO forum_limits VALUES(?,?)').run(id,time);
  f.d.prepare("INSERT INTO gmail_batches(id,owner_hash,state,created_at,expires_at) VALUES('gmail-expired','fake','staging',?,?)").run(BASE-DAY,BASE);
  f.d.prepare("INSERT INTO gmail_batches(id,owner_hash,state,created_at,expires_at) VALUES('gmail-active','fake','staging',?,?)").run(BASE-DAY,BASE+MIN);
  f.d.prepare("INSERT INTO messages(prenom,contact,message) VALUES('Contact fictif','','Ne pas supprimer')").run();
  const gmail=()=>f.d.prepare('SELECT id FROM gmail_batches ORDER BY id').all().map(r=>r.id);
  await t.test('Schéma idempotent : index temporel présent et aucune ligne perdue',()=>{
    const before=f.posts();f.d.exec(schema);
    assert.deepEqual(f.posts(),before);
    assert(f.d.prepare("PRAGMA index_list('forum_limits')").all().some(x=>x.name==='forum_limits_last_post_at'));
  });
  await t.test('Avant purge : expiration filtre le public, même au milliseconde exact',async()=>{
    assert.deepEqual((await f.get()).map(p=>p.id),[active]);
    assert.equal(f.posts().length,5);
  });
  await t.test('Cron inconnu : aucune suppression ; cron Gmail conservé et isolé',async()=>{
    await f.worker.scheduled({cron:'0 * * * *'},f.env);
    assert.equal(f.posts().length,5);assert.equal(f.limits().length,3);assert.equal(gmail().length,2);
    await f.worker.scheduled({cron:'17 * * * *'},f.env);
    assert.equal(f.posts().length,5);assert.equal(f.limits().length,3);
    assert.deepEqual(gmail(),['gmail-active']);
  });
  await t.test('Cron forum : suppression des expirés, y compris les réponses ; aucun autre contenu supprimé',async()=>{
    await f.worker.scheduled({cron:FORUM_PURGE_CRON},f.env);
    assert.deepEqual(f.posts().map(p=>p.id),[active,hidden].sort());
    assert.deepEqual(f.limits().map(p=>p.fingerprint),['fresh']);
    assert.deepEqual(gmail(),['gmail-active']);
    assert.equal(f.d.prepare('SELECT count(*) AS n FROM messages').get().n,1);
    // Rejouer le cron ne supprime rien de plus ; les messages masqués non expirés restent.
    await f.worker.scheduled({cron:FORUM_PURGE_CRON},f.env);
    assert.equal(f.posts().length,2);
    f.setTime(BASE+1);
    await f.worker.scheduled({cron:FORUM_PURGE_CRON},f.env);
    assert.deepEqual(f.posts().map(p=>p.id),[hidden]);assert.equal(f.limits().length,0);
  });
  await t.test('Panne sur la purge des empreintes : rollback intégral, suppression au prochain essai',async()=>{
    f.seed('rollback',f.now());
    f.d.prepare('INSERT INTO forum_limits VALUES(?,?)').run('rollback',f.now()-DAY);
    f.d.exec("CREATE TRIGGER simulated_purge_failure BEFORE DELETE ON forum_limits BEGIN SELECT RAISE(ABORT,'simulated failure'); END");
    await assert.rejects(f.worker.scheduled({cron:FORUM_PURGE_CRON},f.env),/simulated failure/);
    assert(f.posts().some(p=>p.id==='rollback'));assert(f.limits().some(p=>p.fingerprint==='rollback'));
    f.d.exec('DROP TRIGGER simulated_purge_failure');
    await f.worker.scheduled({cron:FORUM_PURGE_CRON},f.env);
    assert(!f.posts().some(p=>p.id==='rollback'));assert(!f.limits().some(p=>p.fingerprint==='rollback'));
  });
});
