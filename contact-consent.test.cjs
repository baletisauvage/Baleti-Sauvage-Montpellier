const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');

const SITE='https://baletisauvage.github.io';
const API='https://local-test.invalid';
const envDefaults={CONTACT_OPTIN_MODE:'direct',ADMIN_PASSWORD:'mot-de-passe-fictif'};
const sample={prenom:'Test',email:'test@example.invalid',consent:true};

// D1-compatible adapter over real SQLite. The production schema/SQL are
// executed, not guessed by a fake SQL matcher. No external provider is used.
function fixture(){
  const d=new DatabaseSync(':memory:');
  class Query{
    constructor(sql,args=[]){this.sql=sql;this.args=args;}
    bind(...args){return new Query(this.sql,args);}
    async first(){return d.prepare(this.sql).get(...this.args)||null;}
    async all(){return {results:d.prepare(this.sql).all(...this.args)};}
    async run(){return {meta:{changes:Number(d.prepare(this.sql).run(...this.args).changes)}};}
  }
  const DB={prepare(sql){return new Query(sql)},async batch(queries){
    d.exec('BEGIN');try{const results=[];for(const q of queries)results.push(await q.run());d.exec('COMMIT');return results;}
    catch(e){d.exec('ROLLBACK');throw e;}
  }};
  return {d,DB,rows(){return d.prepare('SELECT * FROM contacts ORDER BY id').all()},close(){d.close();}};
}

test('Contacts : Worker réel, D1 SQLite, consentement et modération',async t=>{
  const {default:worker}=await import('./worker.js');
  const f=fixture();
  const env={...envDefaults,DB:f.DB};
  const calls=[];
  const oldFetch=global.fetch;
  global.fetch=async(...args)=>{calls.push(args);throw Error('Appel réseau interdit pendant les tests');};
  t.after(()=>{global.fetch=oldFetch;f.close()});
  let ips=0;
  const post=(path,body,{cookie='',headers={},extra={},ip='192.0.2.'+(++ips)}={})=>
    worker.fetch(new Request(API+path,{method:'POST',headers:{Origin:SITE,'Content-Type':'application/json','CF-Connecting-IP':ip,...(cookie?{Cookie:cookie}:{}),...headers},body:JSON.stringify(body)}),{...env,...extra});
  const submit=(b=sample,o)=>post('/api/contacts',b,o);

  await t.test('Inscription sans consentement explicite et coordonnées invalides refusées',async()=>{
    for(const consent of [false,undefined,'true',1])assert.equal((await submit({...sample,consent})).status,400);
    assert.equal((await submit({...sample,email:'invalid'})).status,400);
    assert.equal((await submit({...sample,prenom:''})).status,400);
    assert.equal(f.rows().length,0);
  });

  // First valid subscription also proves a fresh DB initialized by Worker
  // has every column required by the active registration route.
  const r=await submit({...sample,email:' TEST@example.invalid '});
  assert.equal(r.status,200,'Inscription valide sur une base neuve : '+await r.text());
  let row=f.rows()[0];
  const id=row.id;
  assert.equal(f.rows().length,1);
  assert.equal(row.prenom,'Test');assert.equal(row.email,sample.email);
  assert.equal(row.consent,1);assert.equal(row.active,0);assert.equal(row.approval_status,'pending');

  await t.test('Inscription en attente, doublon préservé et mode non configuré sans activation',async()=>{
    const again=await submit({...sample,prenom:'Overwrite'});
    assert.equal(again.status,200);
    assert.match((await again.json()).message,/examinée par l’administration/);
    assert.equal(f.rows().length,1);assert.equal(f.rows()[0].prenom,'Test');assert.equal(f.rows()[0].active,0);
    // Registration is now manually moderated; it no longer needs this
    // old direct opt-in flag. The absence of the flag never approves a contact.
    const noMode=await submit({...sample,email:'new@example.invalid'},{extra:{CONTACT_OPTIN_MODE:undefined}});
    assert.equal(noMode.status,200);assert.equal(f.rows().find(x=>x.email==='new@example.invalid').approval_status,'pending');
    assert.equal(f.rows().find(x=>x.email==='new@example.invalid').active,0);
  });

  await t.test('Téléphone seul normalisé et doublon par téléphone non écrasé',async()=>{
    const phone=await submit({prenom:'Téléphone',telephone:'+33 6 00 00 00 00',consent:true});
    assert.equal(phone.status,200);
    const phoneRow=f.rows().find(x=>x.telephone==='0600000000');
    assert(phoneRow);assert.equal(phoneRow.active,0);
    assert.equal((await submit({prenom:'Doublon',telephone:'06 00 00 00 00',consent:true})).status,200);
    assert.equal(f.rows().filter(x=>x.telephone==='0600000000').length,1);
    assert.equal(f.rows().find(x=>x.id===phoneRow.id).prenom,'Téléphone');
  });

  const login=await post('/api/login',{password:env.ADMIN_PASSWORD});
  assert.equal(login.status,200);
  const cookie=login.headers.get('Set-Cookie').split(';')[0];
  await t.test('Approbation et refus réservés à une vraie session administrative',async()=>{
    for(const route of ['/api/contacts/approve','/api/contacts/reject']){
      assert.equal((await post(route,{id})).status,401);
      assert.equal((await post(route,{id},{cookie:'baleti_admin='+'x'.repeat(64)})).status,401);
    }
    assert.equal(f.rows().find(x=>x.id===id).active,0);
    assert.equal((await post('/api/contacts/approve',{id},{cookie})).status,200);
    assert.equal(f.rows().find(x=>x.id===id).active,1);
    assert.equal(f.rows().find(x=>x.id===id).approval_status,'approved');
    const pending=f.rows().find(x=>x.email==='new@example.invalid');
    assert.equal((await post('/api/contacts/reject',{id:pending.id},{cookie})).status,200);
    assert.equal(f.rows().find(x=>x.id===pending.id).approval_status,'rejected');
    assert.equal((await submit({prenom:'Reactivation',email:pending.email,consent:true})).status,200);
    assert.equal(f.rows().find(x=>x.id===pending.id).active,0);
    assert.equal(f.rows().find(x=>x.id===pending.id).approval_status,'rejected');
  });

  await t.test('Désinscription publique sans fournisseur : demande privée, pas de désactivation automatique',async()=>{
    const res=await post('/api/contacts/unsubscribe',{email:sample.email});
    assert.equal(res.status,200);assert.match((await res.json()).message,/encore être traitée/);
    assert.equal(f.d.prepare('SELECT count(*) AS n FROM messages WHERE contact=?').get(sample.email).n,1);
    assert.equal(f.rows().find(x=>x.id===id).active,1);
    assert.equal((await post('/api/contacts/unsubscribe',{email:sample.email},{extra:{CONTACT_OPTIN_MODE:undefined}})).status,503);
    assert.equal(f.rows().find(x=>x.id===id).active,1);
    assert.equal((await post('/api/contacts/deactivate',{id},{cookie})).status,200);
    assert.equal(f.rows().find(x=>x.id===id).active,0);
    assert.equal((await submit(sample)).status,200);
    assert.equal(f.rows().find(x=>x.id===id).active,0);
  });

  await t.test('Création administrative depuis un message : consentement non inventé',async()=>{
    const result=f.d.prepare("INSERT INTO messages(prenom,contact,message) VALUES(?,?,?)").run('Contact message','message@example.invalid','Message de test');
    const messageId=Number(result.lastInsertRowid);
    assert.equal((await post('/api/messages/activate-contact',{id:messageId})).status,401);
    assert.equal((await post('/api/messages/activate-contact',{id:messageId},{cookie})).status,200);
    const created=f.rows().find(x=>x.email==='message@example.invalid');
    assert(created);assert.equal(created.active,1);assert.equal(created.consent,0);
    assert.equal(created.approval_status,'approved');
    assert.equal((await post('/api/messages/activate-contact',{id:messageId},{cookie})).status,200);
    assert.equal(f.rows().filter(x=>x.email==='message@example.invalid').length,1);
  });

  await t.test('Limitation des inscriptions à six requêtes par adresse de test',async()=>{
    for(let i=0;i<6;i++)assert.equal((await submit({...sample,consent:false},{ip:'192.0.2.240'})).status,400);
    assert.equal((await submit(sample,{ip:'192.0.2.240'})).status,429);
  });
  assert.equal(calls.length,0,'Aucun e-mail ou appel externe réel');
});

test('Migration sur ancienne base : aucun consentement historique inventé',async t=>{
  const {ensureInitialized}=await import('./worker/database.js');
  const f=fixture();t.after(()=>f.close());
  f.d.exec("CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, prenom TEXT, email TEXT, telephone TEXT, active INTEGER, created_at TEXT, updated_at TEXT)");
  f.d.exec("INSERT INTO contacts(prenom,email,telephone,active) VALUES('Ancien','ancien@example.invalid','',1)");
  await ensureInitialized(f.DB);
  const cols=f.d.prepare('PRAGMA table_info(contacts)').all();
  assert(cols.some(x=>x.name==='consent'));
  assert.equal(f.rows()[0].consent,0);
  assert.equal(f.rows()[0].active,1);
  assert.equal(f.rows()[0].prenom,'Ancien');
});

test('Migration sur base déjà dotée du champ consent : préservation des valeurs',async t=>{
  const {ensureInitialized}=await import('./worker/database.js');
  const f=fixture();t.after(()=>f.close());
  f.d.exec("CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, prenom TEXT, email TEXT, telephone TEXT, active INTEGER, created_at TEXT, updated_at TEXT, consent INTEGER NOT NULL DEFAULT 0)");
  f.d.exec("INSERT INTO contacts(prenom,email,telephone,active,consent) VALUES('Ancien','ancien@example.invalid','',0,1)");
  await ensureInitialized(f.DB);
  assert.equal(f.rows()[0].consent,1);
  assert.equal(f.rows()[0].active,0);
});

test('Carnet privé : création, édition, conflits, consentement et historique',async t=>{
  const {default:worker}=await import('./worker.js');
  const f=fixture(),env={...envDefaults,DB:f.DB};t.after(()=>f.close());
  const oldFetch=global.fetch;global.fetch=async()=>{throw Error('Réseau interdit');};t.after(()=>global.fetch=oldFetch);
  const post=(path,b,cookie='',origin=SITE)=>worker.fetch(new Request(API+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(b)}),env);
  const save=(b,cookie,origin)=>post('/api/admin/contacts/save',b,cookie,origin);
  const data={prenom:'Élodie',nom:'Martin',email:'ELODIE@example.invalid',telephone:'+33 6 00 01 02 03'};
  const r=await post('/api/login',{password:env.ADMIN_PASSWORD});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie').split(';')[0];
  const expected=c=>Object.fromEntries(['prenom','nom','email','telephone','updated_at'].map(k=>[k,String(c[k]??'')]));
  assert.equal((await save(data,'')).status,401);
  assert.equal((await save(data,cookie,'https://evil.invalid')).status,403);
  assert.equal((await save({...data,email:'bad'},cookie)).status,400);
  assert.equal((await save({...data,email:'',telephone:''},cookie)).status,400);
  assert.equal((await save({...data,prenom:'X\nY'},cookie)).status,400);
  assert.equal((await save(data,cookie)).status,200);
  let c=f.rows()[0];assert.equal(c.email,'elodie@example.invalid');assert.equal(c.telephone,'0600010203');assert.equal(c.nom,'Martin');assert.equal(c.active,0);assert.equal(c.consent,0);
  assert.equal((await save({...data,email:'duplicate@example.invalid',telephone:'06 00 01 02 03'},cookie)).status,409);
  assert.equal((await save({...data,telephone:'',email:'elodie@example.invalid'},cookie)).status,409);
  assert.equal((await save({prenom:'Autre',nom:'',email:'other@example.invalid',telephone:''},cookie)).status,200);
  f.d.prepare("UPDATE contacts SET active=1,consent=1 WHERE id=?").run(c.id);
  const m=Number(f.d.prepare("INSERT INTO messages(prenom,contact,message) VALUES(?,?,?)").run('Élodie','elodie@example.invalid','Historique original').lastInsertRowid);
  f.d.prepare("INSERT INTO messages(prenom,contact,message) VALUES(?,?,?)").run('Élodie','+33 6 00 01 02 03','Téléphone historique');
  f.d.prepare("INSERT INTO messages(prenom,contact,message) VALUES(?,?,?)").run('Autre','other@example.invalid','Autre historique');
  let update={...data,id:c.id,prenom:'Lodie',nom:'Durand',expected:expected(c)};
  assert.equal((await save(update,cookie)).status,200);c=f.rows()[0];
  assert.equal(c.prenom,'Lodie');assert.equal(c.nom,'Durand');assert.equal(c.active,1);assert.equal(c.consent,1);
  assert.equal((await save(update,cookie)).status,409);
  update={prenom:c.prenom,nom:c.nom,email:'other@example.invalid',telephone:c.telephone,id:c.id,expected:expected(c)};
  assert.equal((await save(update,cookie)).status,409);
  assert.equal(f.d.prepare('SELECT contact_id FROM messages WHERE id=?').get(m).contact_id,null);
  update.email='new-address@example.invalid';
  const changed=await save(update,cookie);assert.equal(changed.status,200);const payload=await changed.json();assert.equal(payload.coordinatesChanged,true);
  c=f.rows()[0];assert.equal(c.email,update.email);assert.equal(c.active,0);assert.equal(c.consent,0);assert.equal(c.id,update.id);
  const history=f.d.prepare('SELECT contact,contact_id,message FROM messages ORDER BY id').all();
  assert.equal(history[0].contact_id,c.id);assert.equal(history[0].contact,'elodie@example.invalid');assert.equal(history[0].message,'Historique original');
  assert.equal(history[1].contact_id,c.id);assert.equal(history[2].contact_id,null);assert.equal(payload.messages.find(x=>x.id===m).contact_id,c.id);
  assert.equal((await save({...update,id:999999,expected:expected(c)},cookie)).status,404);
  assert.equal((await post('/api/contacts',{prenom:c.prenom,email:c.email,telephone:'',consent:true})).status,200);
  assert.equal(f.rows()[0].consent,0,'Coordonnées incomplètes : aucun transfert de consentement');
  assert.equal((await post('/api/contacts',{prenom:c.prenom,email:c.email,telephone:c.telephone,consent:true})).status,200);
  c=f.rows()[0];assert.equal(c.consent,1);assert.equal(c.active,0);assert.equal(c.approval_status,'pending');

  assert.equal((await post('/api/contacts/delete',{id:c.id},cookie)).status,200);
  assert.equal(f.d.prepare('SELECT message FROM messages WHERE id=?').get(m).message,'Historique original');
});

test('Carnet : regroupement des messages historiques et nouvelle adresse seule proposée',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const src=fs.readFileSync('admin-contacts.html','utf8');
  const start=src.indexOf('      function emailKey('),end=src.indexOf('      const fullName=',start);
  assert(start>=0&&end>start);
  const c={id:4,prenom:'Lodie',nom:'Durand',email:'new@example.invalid',telephone:'0600010203',active:0};
  const context={contacts:[c],messages:[{id:1,prenom:'Élodie',contact:'old@example.invalid',contact_id:4},{id:2,prenom:'Autre',contact:'other@example.invalid'}],people:[],draw:()=>{}};
  vm.createContext(context);vm.runInContext(src.slice(start,end)+'\nrebuild();',context);
  assert.equal(context.people.length,2);
  const person=context.people.find(p=>p.c?.id===4);
  assert.equal(person.nom,'Durand');assert.equal(person.prenom,'Lodie');assert.deepEqual(Array.from(person.emails),['new@example.invalid']);assert.equal(person.ms.length,1);
  assert.equal(context.people.find(p=>!p.c).emails[0],'other@example.invalid');
  assert.match(src,/id="contactEditor"/);assert.match(src,/id="contactSort"/);assert.match(src,/data-edit-contact/);
});

test('Envoi express : une seule coordonnée valide et active, dans les deux parcours',async t=>{
  const {default:worker}=await import('./worker.js');
  const {ensureInitialized}=await import('./worker/database.js');
  const f=fixture();
  const env={...envDefaults,DB:f.DB,B2_KEY_ID:'simulation',B2_APPLICATION_KEY:'simulation',B2_BUCKET_ID:'simulation'};
  const previous=global.fetch;
  let uploads=0,networkCalls=0,ip=0;
  global.fetch=async(url,opt={})=>{
    networkCalls++;
    url=String(url);
    if(url.endsWith('/b2_authorize_account'))return Response.json({authorizationToken:'test',apiInfo:{storageApi:{apiUrl:'https://fake.invalid',allowed:{bucketId:'simulation'}}}});
    if(url==='https://fake.invalid/b2api/v3/b2_get_upload_url')return Response.json({uploadUrl:'https://fake.invalid/upload',authorizationToken:'test'});
    if(url==='https://fake.invalid/upload'){
      uploads++;
      assert.equal(new TextDecoder().decode(opt.body),'Fichier de test');
      return Response.json({fileId:'fake-'+uploads,fileName:decodeURIComponent(opt.headers['X-Bz-File-Name'])});
    }
    throw Error('Appel réseau interdit');
  };
  t.after(()=>{global.fetch=previous;f.close()});
  await ensureInitialized(f.DB);
  f.d.exec('CREATE TABLE IF NOT EXISTS b2_file_index(logical_key TEXT PRIMARY KEY,b2_file_id TEXT,b2_file_name TEXT,mime_type TEXT)');
  const add=f.d.prepare('INSERT INTO contacts(prenom,email,telephone,active) VALUES(?,?,?,?)');
  add.run('Email','  MAIL@example.invalid  ','',1);
  add.run('Telephone','','+33 6 00 01 02 03',1);
  add.run('Chiffres','0600010203@example.invalid','',1);
  add.run('Inactif','inactive@example.invalid','0600010204',0);
  add.run('Doublon A','duplicate@example.invalid','0600010205',1);
  add.run('Doublon B','duplicate@example.invalid','0033 6 00 01 02 05',1);
  const post=(path,b)=>worker.fetch(new Request(API+path,{method:'POST',headers:{Origin:SITE,'CF-Connecting-IP':'192.0.2.'+(++ip),...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)}),env);
  const identify=contact=>post('/api/express/identify',{contact});
  const express=contact=>{
    const form=new FormData();
    form.set('express','1');
    form.set('prenom','Ne pas utiliser');
    if(contact!==undefined)form.set('contact',contact);
    form.set('attachment',new Blob(['Fichier de test'],{type:'text/plain'}),'test.txt');
    return post('/api/messages',form);
  };
  for(const contact of [undefined,'','  ','unknown@example.invalid','not-an-email','hello0600010203','0600010203@unknown.invalid','123','0600010204','inactive@example.invalid','duplicate@example.invalid','0600010205','+33 6 00 01 02 05','mail@example.invalid\n','x'.repeat(255)]){
    const r=await identify(contact);
    assert.equal(r.status,404,String(contact));
    assert.equal((await r.json()).prenom,undefined);
    assert.equal((await express(contact)).status,403,String(contact));
  }
  for(const contact of [null,{},[],600010203]){
    assert.equal((await identify(contact)).status,404);
    assert.equal((await post('/api/messages',{express:'1',contact})).status,403);
  }
  assert.equal(f.d.prepare('SELECT count(*) AS n FROM messages').get().n,0);
  assert.equal(networkCalls,0);
  for(const [contact,prenom] of [
    [' MAIL@EXAMPLE.INVALID ','Email'],['0600010203@example.invalid','Chiffres'],
    ['06 00 01 02 03','Telephone'],['+33 (6) 00 01 02 03','Telephone'],
    ['0033 6 00 01 02 03','Telephone'],['33 6 00 01 02 03','Telephone']
  ]){
    const r=await identify(contact);
    assert.equal(r.status,200,contact);
    assert.equal((await r.json()).prenom,prenom);
    const sent=await express(contact);
    assert.equal(sent.status,200,await sent.text());
    assert.equal(f.d.prepare('SELECT prenom FROM messages ORDER BY id DESC LIMIT 1').get().prenom,prenom);
  }
  assert.equal(uploads,6);
  assert.equal(networkCalls,18);
  const classic=await post('/api/messages',{prenom:'Visiteur',contact:'unknown@example.invalid',message:'Message classique'});
  assert.equal(classic.status,200);
  assert.equal(f.d.prepare('SELECT count(*) AS n FROM messages').get().n,7);
});
