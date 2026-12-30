const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

// Exercise the actual inline script of the Messages page, not the historic
// unreferenced attachment-preview.js file. Match a single script explicitly.
const html = fs.readFileSync(path.join(__dirname, 'admin-messages.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
  .map(m => m[1]).filter(s => s.includes('window.previewAttachment = async'));
assert.equal(scripts.length, 1, 'Expected one active attachment preview script');

class Element {
  constructor(tag='div') { this.tag=tag; this.children=[]; this.events={}; this.open=false; this.attributes={}; }
  appendChild(e){this.children.push(e);}
  replaceChildren(){this.children=[];}
  querySelector(tag){return this.children.find(x=>x.tag===tag);}
  addEventListener(n,f){this.events[n]=f;}
  showModal(){this.open=true;}
  close(){this.open=false;this.events.close();}
  pause(){this.paused=true;}
  load(){this.loaded=true;}
  setAttribute(n,v){this.attributes[n]=String(v);}
  removeAttribute(n){delete this.attributes[n];delete this[n];}
}
function fixture(){
  const ids=Object.fromEntries(['attachmentPreview','attachmentPreviewContent','attachmentPreviewStatus','attachmentPreviewTitle','attachmentPreviewDownload','attachmentPreviewClose'].map(k=>[k,new Element()]));
  const dialog=ids.attachmentPreview,content=ids.attachmentPreviewContent,status=ids.attachmentPreviewStatus;
  let data=new Uint8Array([255,216,255,1]).buffer;
  const calls=[],created=[],revoked=[];
  const ctx={window:{},document:{getElementById:id=>ids[id],createElement:t=>new Element(t)},
    URL:{createObjectURL:blob=>{const url='blob:private-'+created.length;created.push({url,blob});return url;},revokeObjectURL:url=>revoked.push(url)},
    Blob,Uint8Array,TextDecoder,AbortController,
    fetch:async(u,o)=>{calls.push({u,o});return {ok:true,arrayBuffer:async()=>data}}
  };
  vm.createContext(ctx);vm.runInContext(scripts[0],ctx);
  const onDownload=()=>{};
  const show=(name,id=1)=>ctx.window.previewAttachment({id,attachment_name:name},onDownload);
  return {ctx,ids,dialog,content,status,calls,created,revoked,show,onDownload,setData(bytes){data=bytes;}};
}

test('Aperçu actif : image privée, session, puis libération du blob',async()=>{
  const f=fixture();
  await f.show('photo.jpg','a & b');
  assert.equal(f.content.children[0].tag,'img');
  assert.match(f.calls[0].u,/\/api\/messages\/attachment\?id=a%20%26%20b$/);
  assert.equal(f.calls[0].o.credentials,'include');
  assert.equal(f.calls[0].o.cache,'no-store');
  assert.equal(f.created[0].blob.type,'image/jpeg');
  assert.equal(f.ids.attachmentPreviewDownload.onclick,f.onDownload);
  f.dialog.close();
  assert.deepEqual(f.revoked,[f.created[0].url]);
  assert.equal(f.content.children.length,0);
  assert.equal(f.ids.attachmentPreviewDownload.onclick,null);
  assert.equal(f.calls[0].o.signal.aborted,true);
});

test('Aperçu actif : PDF reconnu et affichage en iframe sans référent',async()=>{
  const f=fixture();
  f.setData(new TextEncoder().encode('%PDF-1.7\n').buffer);
  await f.show('doc.pdf');
  assert.equal(f.content.children[0].tag,'iframe');
  assert.equal(f.content.children[0].referrerPolicy,'no-referrer');
  assert.equal(f.created[0].blob.type,'application/pdf');
  f.dialog.close(); assert.equal(f.revoked.length,1);
});

test('Aperçu actif : texte brut, jamais injecté en HTML, limite de taille',async()=>{
  const f=fixture();
  const text='<script>bad()</script>';
  f.setData(new TextEncoder().encode(text+'x'.repeat(200001)).buffer);
  await f.show('note.txt');
  assert.equal(f.content.children[0].tag,'pre');
  assert.equal(f.content.children[0].textContent.length,200000);
  assert(f.content.children[0].textContent.startsWith(text));
  assert.equal(f.content.children[0].innerHTML,undefined);
  assert.match(f.status.textContent,/200 premiers ko/);
  assert.equal(f.created.length,0);
  f.dialog.close();
});

test('Aperçu actif : vidéo, contrôles et nettoyage au changement ou à la fermeture',async()=>{
  const f=fixture();
  // Small synthetic byte buffer: test of element wiring, not of codec playback.
  f.setData(new Uint8Array([0,0,0,16,102,116,121,112,105,115,111,109]).buffer);
  await f.show('clip.mp4');
  const video=f.content.children[0];
  assert.equal(video.tag,'video'); assert(video.controls); assert(video.playsInline);
  assert.equal(video.attributes.controlsList,'nodownload');
  assert.equal(f.created[0].blob.type,'video/mp4');
  video.events.loadedmetadata();
  assert.match(f.status.textContent,/Vidéo prête/);
  f.dialog.close();
  assert(video.paused);assert(video.loaded);assert.equal(video.src,undefined);
  assert.equal(f.revoked.length,1);assert.equal(f.content.children.length,0);
});

test('Aperçu actif : extensions non prises en charge refusées sans téléchargement',async()=>{
  const f=fixture();
  await f.show('doc.docx');
  assert.equal(f.calls.length,0);
  assert.match(f.status.textContent,/ne peut pas être affiché/);
  assert.equal(f.ids.attachmentPreviewDownload.onclick,f.onDownload);
});

test('Aperçu actif : signatures PDF et image incohérentes refusées',async()=>{
  const f=fixture();f.setData(new Uint8Array([1,2,3]).buffer);
  await f.show('fake.pdf');assert.match(f.status.textContent,/ne correspond pas à un PDF/);
  assert.equal(f.content.children.length,0);
  await f.show('fake.jpg');assert.match(f.status.textContent,/ne correspond pas à une image/);
  assert.equal(f.created.length,0);
});

test('Aperçu actif : session expirée et réponse inaccessible',async()=>{
  const f=fixture();
  f.ctx.fetch=async()=>({status:401,ok:false});await f.show('photo.jpg');
  assert.match(f.status.textContent,/Session expirée/);
  f.ctx.fetch=async()=>({status:404,ok:false});await f.show('photo.jpg');
  assert.match(f.status.textContent,/Pièce jointe inaccessible/);
  assert.equal(f.created.length,0);
});

test('Aperçu actif : réponse tardive ignorée après fermeture',async()=>{
  const f=fixture();let resolve,signal;
  f.ctx.fetch=(url,o)=>{signal=o.signal;return new Promise(r=>resolve=r)};
  const pending=f.show('photo.jpg');f.dialog.close();
  assert(signal.aborted);
  resolve({ok:true,arrayBuffer:async()=>new Uint8Array([255,216,255]).buffer});
  await pending;assert.equal(f.content.children.length,0);assert.equal(f.created.length,0);
});
