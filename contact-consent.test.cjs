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
