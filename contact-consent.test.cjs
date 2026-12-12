const assert=require('node:assert/strict');
const worker=require('./worker.js').default;
globalThis.fetch=()=>{throw Error('Unexpected external request');};
const contacts=[],messages=[];
const DB={async batch(statements){for(const statement of statements)await statement.run();},prepare(sql){return {async run(){if(/^(CREATE|ALTER) /i.test(sql))return {};throw Error(sql);},async all(){if(sql.startsWith('PRAGMA table_info'))return {results:[]};throw Error(sql);},bind(...args){return {async first(){if(sql.includes('SELECT count'))return {count:1};if(sql.includes('SELECT id,approval_status FROM contacts'))return contacts.find(c=>(c.email&&c.email===args[0])||(c.telephone&&c.telephone===args[1]))||null;throw Error(sql);},async run(){if(sql.includes('INSERT INTO public_request_limits'))return {};if(sql.includes('INSERT INTO contacts(')){assert.match(sql,/VALUES\(\?,\?,\?,1,0,'pending'\)/);contacts.push({prenom:args[0],email:args[1],telephone:args[2],active:0,approval_status:'pending'});return {};}if(sql.includes('INSERT INTO messages(')){messages.push(args);return {};}throw Error(sql);}}}}}};
const env={DB,CONTACT_OPTIN_MODE:'direct'};
async function post(body,path='/api/contacts',extra={}){return worker.fetch(new Request('https://baleti-sauvage.baletisauvage.workers.dev'+path,{method:'POST',headers:{Origin:'https://baletisauvage.github.io','Content-Type':'application/json'},body:JSON.stringify(body)}),{...env,...extra});}
(async()=>{
const b={prenom:'Test',email:'test@example.invalid',consent:true};
const denied=await post({...b,consent:false});if(denied.status!==400)console.log(await denied.text());assert.equal(denied.status,400);
assert.equal((await post({...b,email:'invalid'})).status,400);
assert.equal((await post(b)).status,200);assert.equal(contacts.length,1);assert.equal(contacts[0].active,0);assert.equal(contacts[0].approval_status,'pending');
await post({...b,prenom:'Overwrite'});assert.equal(contacts.length,1);assert.equal(contacts[0].prenom,'Test');
contacts[0].active=0;await post(b);assert.equal(contacts[0].active,0);
assert.equal((await post(b,'/api/contacts',{CONTACT_OPTIN_MODE:undefined})).status,200);assert.equal(contacts.length,1);assert.equal(contacts[0].active,0);
const r=await post({email:b.email},'/api/contacts/unsubscribe');assert.equal(r.status,200);assert.match((await r.json()).message,/encore être traitée/);assert.equal(messages.length,1);assert.equal(contacts[0].active,0);
console.log('OK: consent, validation, insertion, doublons, contacts désinscrits protégés, validation administrative, demande de désinscription en attente.');
})().catch(e=>{console.error(e);process.exitCode=1;});
