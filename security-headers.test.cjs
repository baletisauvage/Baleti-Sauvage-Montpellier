const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const SITE='https://baletisauvage.github.io';
const ADMIN='https://baleti-admin-secure.baletisauvage.workers.dev';
const API='https://local-test.invalid';
const headerChecks=r=>{
  assert.equal(r.headers.get('X-Content-Type-Options'),'nosniff');
  assert.match(r.headers.get('Strict-Transport-Security'),/^max-age=31536000$/);
  assert.match(r.headers.get('Referrer-Policy'),/^(strict-origin-when-cross-origin|no-referrer)$/);
};

test('En-têtes HTTP : même réponse et même flux, redirections et politiques existantes préservées',async()=>{
  const {secureResponse}=await import('./worker/http.js');
  const bytes=new Uint8Array([0,5,8,1]);
  const stream=new ReadableStream({start(c){c.enqueue(bytes);c.close();}});
  const r=new Response(stream,{status:206,headers:{
    'Content-Type':'video/mp4',
    'Content-Range':'bytes 0-3/8',
    'Accept-Ranges':'bytes',
    'Content-Length':'4',
    'Cache-Control':'private, max-age=60',
    'Access-Control-Allow-Origin':SITE,
    'Referrer-Policy':'no-referrer',
    'Vary':'Origin'
  }});
  const body=r.body;
  const secured=secureResponse(r);
  assert.equal(secured,r);
  assert.equal(secured.body,body);
  assert.equal(secured.bodyUsed,false);
  assert.equal(secured.status,206);
  headerChecks(secured);
  assert.equal(secured.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(secured.headers.get('X-Frame-Options'),null);
  for(const [k,v] of Object.entries({'Content-Range':'bytes 0-3/8','Accept-Ranges':'bytes','Content-Length':'4','Cache-Control':'private, max-age=60','Access-Control-Allow-Origin':SITE,'Vary':'Origin'}))assert.equal(secured.headers.get(k),v);
  assert.deepEqual(new Uint8Array(await secured.arrayBuffer()),bytes);
  const redirect=Response.redirect(API+'/target',302);
  const protectedRedirect=secureResponse(redirect);
  headerChecks(protectedRedirect);
  assert.equal(protectedRedirect.status,302);
  assert.equal(protectedRedirect.headers.get('Location'),API+'/target');
  assert.equal(protectedRedirect.body,null);
  const html=secureResponse(new Response('<p>test</p>',{headers:{
    'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy':'no-referrer','Cache-Control':'no-store',
  }}));
  headerChecks(html);
  assert.equal(html.headers.get('X-Frame-Options'),'DENY');
  assert.equal(html.headers.get('Content-Security-Policy'),"default-src 'none'; frame-ancestors 'none'");
  assert.equal(html.headers.get('Cache-Control'),'no-store');
  assert.equal(html.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(await html.text(),'<p>test</p>');
});

test('Worker réel : JSON, forum, connexion, CORS, documents HTML, PDF et vidéo partielle',async t=>{
  const {default:worker}=await import('./worker.js');
  const {ensureInitialized}=await import('./worker/database.js');
  const db=new DatabaseSync(':memory:');
  class Q{
    constructor(sql,args=[]){this.sql=sql;this.args=args;}
    bind(...args){return new Q(this.sql,args);}
    async first(){return db.prepare(this.sql).get(...this.args)||null;}
    async all(){return {results:db.prepare(this.sql).all(...this.args)};}
    async run(){return {meta:{changes:Number(db.prepare(this.sql).run(...this.args).changes)}};}
  }
  const DB={prepare(sql){return new Q(sql)},async batch(qs){
    db.exec('BEGIN');try{const results=[];for(const q of qs)results.push(await q.run());db.exec('COMMIT');return results;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }};
  await ensureInitialized(DB);
  db.exec(fs.readFileSync(path.join(__dirname,'forum/schema.sql'),'utf8'));
  db.exec('CREATE TABLE staging_gallery_manifests(path TEXT PRIMARY KEY,content TEXT NOT NULL,revision INTEGER NOT NULL); CREATE TABLE b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT)');
  const gallery=[
    ['videos','videos/videos.json','test.mp4','video/mp4','video-1',Buffer.from('video fictive')],
    ['papiers','papiers/papiers.json','test.pdf','application/pdf','pdf-1',Buffer.from('%PDF-1.4 fictif')]
  ];
  for(const [kind,manifest,name,mime,id] of gallery){
    db.prepare('INSERT INTO staging_gallery_manifests VALUES(?,?,1)').run(manifest,JSON.stringify([{fichier:name,titre:'Témoin',visible:true,direct:true}]));
    db.prepare('INSERT INTO b2_file_index VALUES(?,?,?,?)').run('media:'+kind+':'+name,id,'media/'+kind+'/'+name,mime);
  }
  const env={DB,ADMIN_PASSWORD:'password-test',B2_KEY_ID:'simulation',B2_APPLICATION_KEY:'simulation',B2_BUCKET_ID:'simulation'};
  const previous=global.fetch;
  let external=0, b2Calls=0;
  global.fetch=async(url,opt={})=>{
    const u=new URL(String(url));
    if(u.hostname==='api.backblazeb2.com'&&u.pathname.endsWith('/b2_authorize_account')){
      b2Calls++;return Response.json({authorizationToken:'test',apiInfo:{storageApi:{apiUrl:'https://mock.invalid',allowed:{bucketId:'simulation'}}}});
    }
    if(u.hostname==='mock.invalid'&&u.pathname.endsWith('/b2_download_file_by_id')){
      b2Calls++;const item=gallery.find(x=>x[4]===u.searchParams.get('fileId'));
      assert(item);assert.equal(opt.headers.Authorization,'test');
      const bytes=item[5];
      if(opt.headers.Range){
        assert.equal(opt.headers.Range,'bytes=0-3');
        return new Response(bytes.subarray(0,4),{status:206,headers:{'Content-Range':'bytes 0-3/'+bytes.length,'Content-Length':'4'}});
      }
      return new Response(bytes,{headers:{'Content-Length':String(bytes.length)}});
    }
    external++;throw Error('Réseau interdit dans les tests');
  };
  t.after(()=>{global.fetch=previous;db.close();assert.equal(external,0)});
  const req=(url,{method='GET',origin=SITE,headers={},data,config=env}={})=>worker.fetch(new Request(API+url,{method,headers:{Origin:origin,'CF-Connecting-IP':'192.0.2.1',...(data?{'Content-Type':'application/json'}:{}),...headers},body:data?JSON.stringify(data):undefined}),config);
  await t.test('Réponses JSON publiques et refus privés : CORS et cache inchangés',async()=>{
    for(const [url,status] of [['/',200],['/api/public',200],['/api/session',200],['/api/visits/admin',401],['/api/forum',200],['/api/forum/admin',403]]){
      const r=await req(url);assert.equal(r.status,status,url);headerChecks(r);
      assert.match(r.headers.get('Content-Type'),/^application\/json/);
      assert.equal(r.headers.get('Access-Control-Allow-Origin'),SITE);
      assert.match(r.headers.get('Cache-Control'),/no-store/);
      assert.equal(r.headers.get('X-Frame-Options'),null);
      assert.equal(typeof (await r.json()).ok,'boolean');
    }
    const fail=await req('/',{config:{}});headerChecks(fail);assert.equal(fail.status,500);
    assert.equal(b2Calls,0);
  });
  await t.test('Prévols CORS, session et cookies : le contrôle d’accès reste identique',async()=>{
    for(const url of ['/api/public','/api/forum','/api/published/admin/file']){
      const origin=url.endsWith('/file')?ADMIN:SITE;
      const r=await req(url,{method:'OPTIONS',origin,headers:{'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'Range'}});
      assert([200,204].includes(r.status));headerChecks(r);assert.equal(r.headers.get('Access-Control-Allow-Origin'),origin);
      const rejected=await req(url,{method:'OPTIONS',origin:'https://unrelated.invalid'});
      assert.equal(rejected.status,403);headerChecks(rejected);assert.notEqual(rejected.headers.get('Access-Control-Allow-Origin'),'https://unrelated.invalid');
    }
    const login=await req('/api/login',{method:'POST',data:{password:env.ADMIN_PASSWORD}});
    assert.equal(login.status,200);headerChecks(login);
    const cookie=login.headers.get('Set-Cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=None/);
    const r=await req('/api/session',{headers:{Cookie:cookie.split(';')[0]}});headerChecks(r);assert.equal((await r.json()).authenticated,true);
    assert.equal(b2Calls,0);
  });
  await t.test('HTML et jetons : interdiction d’intégration, CSP et confidentialité préservées',async()=>{
    for(const [url,status] of [['/admin-v71',200],['/admin-galerie-b2-v71',200],['/galerie-b2',200],['/galerie-b2-v71',200],['/api/contacts/confirm',400],['/api/contacts/unsubscribe/confirm',400]]){
      const r=await req(url);assert.equal(r.status,status,url);headerChecks(r);
      assert.match(r.headers.get('Content-Type'),/^text\/html/);assert.equal(r.headers.get('X-Frame-Options'),'DENY');
      assert.match(r.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
      assert.match(r.headers.get('Cache-Control'),/no-store/);
      if(url.includes('/confirm'))assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');
    }
    const redirected=await req('/admin-galerie');assert.equal(redirected.status,302);headerChecks(redirected);
    assert.equal(redirected.headers.get('Location'),API+'/admin-galerie-b2-v71');
    const download=await req('/api/gmail/download');assert.equal(download.status,404);headerChecks(download);
    assert.equal(download.headers.get('Referrer-Policy'),'no-referrer');assert.equal(download.headers.get('X-Frame-Options'),'DENY');
    assert.equal(b2Calls,0);
  });
  await t.test('Vidéo MP4 partielle, PDF intégré et téléchargement : mêmes octets, en-têtes et flux',async()=>{
    const video=await req('/api/media/file?kind=videos&file=test.mp4',{headers:{Range:'bytes=0-3'}});
    assert.equal(video.status,206);headerChecks(video);
    assert.equal(video.headers.get('Content-Range'),'bytes 0-3/'+gallery[0][5].length);
    assert.equal(video.headers.get('Content-Type'),'video/mp4');assert.equal(video.headers.get('Accept-Ranges'),'bytes');
    assert.equal(video.headers.get('Content-Length'),'4');
    assert.equal(video.headers.get('X-Frame-Options'),null);
    assert.equal(video.headers.get('Cache-Control'),'private, max-age=60');
    assert.deepEqual(Buffer.from(await video.arrayBuffer()),gallery[0][5].subarray(0,4));
    for(const [suffix,disposition] of [['','inline'],['&download=1','attachment']]){
      const pdf=await req('/api/media/file?kind=papiers&file=test.pdf'+suffix,{origin:ADMIN});
      assert.equal(pdf.status,200);headerChecks(pdf);
      assert.equal(pdf.headers.get('Content-Type'),'application/pdf');assert.equal(pdf.headers.get('X-Frame-Options'),null);
      assert.equal(pdf.headers.get('Content-Disposition'),disposition+'; filename="test.pdf"');
      assert.equal(pdf.headers.get('Access-Control-Allow-Origin'),ADMIN);
      assert.deepEqual(Buffer.from(await pdf.arrayBuffer()),gallery[1][5]);
    }
    assert.equal(b2Calls,6,'Pas de requête supplémentaire');
  });
});
