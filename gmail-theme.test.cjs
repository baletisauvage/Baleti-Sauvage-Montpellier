const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const vm=require('node:vm');
const base='https://test.invalid', origin='https://baletisauvage.github.io';
const custom='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAMAAwDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAgT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCUAKV//9k=';
function leaves(raw){
  const i=raw.indexOf('\r\n\r\n');assert(i>=0);const h=raw.slice(0,i),b=raw.slice(i+4);
  const boundary=h.match(/boundary="([^"]+)"/)?.[1];
  if(boundary)return b.split('--'+boundary).slice(1,-1).flatMap(part=>leaves(part.replace(/^\r\n/,'').replace(/\r\n$/,'')));
  return [{headers:h,bytes:Buffer.from(b,'base64')}];
}
function part(raw,type){const p=leaves(raw).find(p=>p.headers.includes('Content-Type: '+type));assert(p,`missing ${type}`);return p;}
function assertInline(raw, expected, placement="background") {
  const all=leaves(raw),htmlPart=part(raw,'text/html'),html=htmlPart.bytes.toString();
  const ids=all.filter(p=>p.headers.includes('Content-Type: image/')).map(p=>{
    assert.match(p.headers,/Content-Disposition: inline/);
    assert.doesNotMatch(p.headers,/filename=/);
    const id=p.headers.match(/Content-ID: <([^>]+)>/)?.[1];assert(id);return id;
  });
  assert.equal(ids.length,expected?2:1);
  assert.equal(new Set(ids).size,ids.length);
  const htmlId=htmlPart.headers.match(/Content-ID: <([^>]+)>/)?.[1];assert(htmlId);
  assert(!ids.includes(htmlId));
  assert(raw.includes('type="text/html";\r\n start="<'+htmlId+'>"'));
  assert.match(raw,/Content-Type: multipart\/related/);
  assert.deepEqual(new Set([...html.matchAll(/cid:([a-z0-9@.]+)/g)].map(m=>m[1])),new Set(ids));
  assert(!/\b(?:src|background)="https?:/i.test(html));
  assert(!/url\(\s*['"]?https?:/i.test(html));
  assert(!html.includes('/assets/'));
  const logo=part(raw,'image/png');
  assert.deepEqual(logo.bytes,fs.readFileSync('assets/icon-180.png'));
  assert(html.includes('src="cid:'+ids[0]+'"'));
  if(expected){
    assert.equal(part(raw,'image/jpeg').bytes.toString('base64'),expected);
    if(placement==='banner'){
      assert(html.includes('<img src="cid:'+ids[1]+'"'));
      assert(!html.includes('background="'));
    }else{
      assert(html.includes('background="cid:'+ids[1]+'"'));
      assert(html.includes("background-image:url('cid:"+ids[1]+"')"));
    }
  }else assert(!html.includes('background="'));
}
test('Apparence Gmail : accès privé, MIME HTML et texte, fond global et ponctuel',async t=>{
  const db=new DatabaseSync(':memory:');
  class Q {constructor(q,args=[]){this.q=q;this.args=args;}bind(...args){return new Q(this.q,args);}async first(){return db.prepare(this.q).get(...this.args)||null;}async all(){return {results:db.prepare(this.q).all(...this.args)};}async run(){return {meta:{changes:Number(db.prepare(this.q).run(...this.args).changes)}};}}
  const DB={prepare:q=>new Q(q),async batch(qs){db.exec('BEGIN');try{let rs=[];for(const q of qs)rs.push(await q.run());db.exec('COMMIT');return rs;}catch(e){db.exec('ROLLBACK');throw e;}}};
  const env={DB,ADMIN_PASSWORD:'fake-local',GMAIL_PERSONAL_CLIENT_ID:'fake',GMAIL_PERSONAL_CLIENT_SECRET:'fake',GMAIL_PERSONAL_REFRESH_TOKEN:'fake',GMAIL_PERSONAL_ACCOUNT_SUB:'test-sub'};
  const {default:worker}=await import('./worker.js');const {DEFAULT_BACKGROUND}=await import('./worker/gmail-theme-assets.js');
  const old=global.fetch;let raw='',sent=0,cookie='';
  global.fetch=async (url,opt={})=>{
    if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fake',token_type:'Bearer'});
    if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({email:'baletisauvage@gmail.com',email_verified:true,sub:'test-sub'});
    if(String(url).includes('/messages/send')){raw=await new Response(opt.body).text();sent++;return Response.json({id:'simulated'});}
    throw Error('Unexpected network request '+url);
  };
  const post=(route,body,type)=>worker.fetch(new Request(base+route,{method:'POST',headers:{Origin:origin,Cookie:cookie,...(type?{'Content-Type':type}:{})},body}),env);
  const get=route=>worker.fetch(new Request(base+route,{headers:{Cookie:cookie}}),env);
  const send=(mode,background,attachment,subject)=>{const f=new FormData();f.append('to','recipient@example.invalid');f.append('body','Bonjour <script>alert(1)</script> & é\nMerci');f.append('theme',mode);if(background)f.append('background',new File([background],'theme.jpg',{type:'image/jpeg'}));if(attachment)f.append('attachments',new File(['témoin'],'note.txt'));if(subject!==undefined)f.append('subject',subject);return post('/api/admin/gmail/send',f);};
  try {
    await t.test('aucun accès anonyme ou origine non autorisée',async()=>{
      assert.equal((await get('/api/admin/gmail/theme')).status,401);
      assert.equal((await post('/api/admin/gmail/theme',Buffer.from(custom,'base64'),'image/jpeg')).status,401);
      const denied=new Request(base+'/api/admin/gmail/theme?reset=1',{method:'POST',headers:{Origin:'https://other.invalid'}});
      assert.equal((await worker.fetch(denied,env)).status,403);assert.equal(sent,0);
      const login=await post('/api/login',JSON.stringify({password:'fake-local'}),'application/json');assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
    });
    await t.test('défaut : images intégrées CID, texte échappé et MIME alternatif',async()=>{
      const status=await get('/api/admin/gmail/theme');assert.equal(status.status,200);assert.equal((await status.json()).background,null);
      const r=await send('default',null,true);assert.equal(r.status,200);assert.equal(raw.split('\r\n')[0],'From: =?UTF-8?B?'+Buffer.from('Balèti Sauvage Montpellier').toString('base64')+'?= <baletisauvage@gmail.com>');
      const plain=part(raw,'text/plain').bytes.toString(),rich=part(raw,'text/html').bytes.toString();
      assert.match(plain,/Bonjour <script>alert\(1\)<\/script>/);assert.match(plain,/https:\/\/baletisauvage\.github\.io\/Baleti-Sauvage-Montpellier\//);
      assert.match(rich,/&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; é/);assert(!rich.includes('<script>'));assert.match(rich,/href="https:\/\/baletisauvage\.github\.io\/Baleti-Sauvage-Montpellier\/"/);
      assertInline(raw,DEFAULT_BACKGROUND);assert.match(rich,/rgba\(10,22,16,0\.58\)/);
      assert.match(rich,/width="84%"/);assert.match(rich,/font:17px\/1\.65 Georgia/);assert.match(rich,/width="44" height="44"/);assert.match(rich,/border-radius:50%/);assert.match(rich,/>Balèti Sauvage Montpellier<\/a>/);
      assert.equal(leaves(raw).length,5);
      assert.equal(part(raw,'application/octet-stream').bytes.toString(),'témoin');
      assert.equal((await send('default')).status,200);
      assertInline(raw,DEFAULT_BACKGROUND);assert.equal(leaves(raw).length,4);assert(!raw.includes('Content-Disposition: attachment'));assert(!raw.includes('multipart/mixed'));

    });
    await t.test('fond enregistré globalement, puis ponctuel, sans fuite publique',async()=>{
      const save=await post('/api/admin/gmail/theme',Buffer.from(custom,'base64'),'image/jpeg');assert.equal(save.status,200);assert.equal((await save.json()).background,custom);
      assert.equal((await (await get('/api/admin/gmail/theme')).json()).background,custom);
      const pub=await worker.fetch(new Request(base+'/api/public'),env);assert.equal(pub.status,200);assert(!(await pub.text()).includes(custom));
      assert.equal((await send('default')).status,200);assertInline(raw,custom);
      for(const mode of ['site','banner']){
        assert.equal((await send(mode)).status,200);assert.equal(leaves(raw).length,4);
        assertInline(raw,DEFAULT_BACKGROUND,mode);
      }

      assert.equal((await send('custom',Buffer.from(DEFAULT_BACKGROUND,'base64'))).status,200);assertInline(raw,DEFAULT_BACKGROUND);
      assert.equal((await (await get('/api/admin/gmail/theme')).json()).background,custom);
    });
    await t.test('graphique sobre : texte en premier, logo et photo CID, aucun lien automatique, objet réel',async()=>{
      const subject='Informations du Balèti en janvier';
      const original='Bonjour <script>alert(1)</script> & é\r\nMerci';
      assert.equal((await send('light',null,true,subject)).status,200);
      assert.match(raw,new RegExp('Subject: =\\?UTF-8\\?B\\?'+Buffer.from(subject).toString('base64').replace(/[+]/g,'\\+')+'\\?='));
      assertInline(raw,DEFAULT_BACKGROUND,'banner');
      assert.equal(leaves(raw).length,5);
      assert.equal(part(raw,'text/plain').bytes.toString(),original);
      const html=part(raw,'text/html').bytes.toString();
      assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert(html.indexOf('Bonjour')<html.indexOf('<img'));
      assert.doesNotMatch(html,/<table|<a\s|https?:\/\/|background-image|background="/i);
      assert.equal(part(raw,'application/octet-stream').bytes.toString(),'témoin');
      assert.equal((await send('light')).status,200);
      assertInline(raw,DEFAULT_BACKGROUND,'banner');assert.equal(leaves(raw).length,4);
      assert.equal((await (await get('/api/admin/gmail/theme')).json()).background,custom);
    });
    await t.test('mode texte simple : sans HTML ni lien automatique, même avec un fond enregistré',async()=>{
      const body='Bonjour <script>alert(1)</script> & é\r\nMerci';
      assert.equal((await send('plain')).status,200);
      assert.equal(leaves(raw).length,1);assert.equal(part(raw,'text/plain').bytes.toString(),body);
      assert.doesNotMatch(raw,/multipart\/alternative|text\/html|Content-Type: image\//);
      assert.equal((await send('plain',null,true)).status,200);
      assert.equal(leaves(raw).length,2);assert.equal(part(raw,'text/plain').bytes.toString(),body);
      assert.equal(part(raw,'application/octet-stream').bytes.toString(),'témoin');
      assert.doesNotMatch(raw,/multipart\/alternative|text\/html|Content-Type: image\//);
      assert.equal((await (await get('/api/admin/gmail/theme')).json()).background,custom);
    });
    await t.test('sans fond conserve le favicon et le pied de mail ; rétablissement du défaut',async()=>{
      assert.equal((await send('none')).status,200);assert.equal(leaves(raw).length,3);assertInline(raw,null);
      assert.equal((await post('/api/admin/gmail/theme?reset=1')).status,200);
      assert.equal((await send('default')).status,200);assert.equal(leaves(raw).length,4);assertInline(raw,DEFAULT_BACKGROUND);
    });
    await t.test('refus des fichiers et modes invalides avant émission',async()=>{
      const n=sent;assert.equal((await post('/api/admin/gmail/theme',Buffer.from('x'),'image/jpeg')).status,400);
      assert.equal((await post('/api/admin/gmail/theme',new Uint8Array(256*1024+1),'image/jpeg')).status,413);
      assert.equal((await send('unknown')).status,400);assert.equal((await send('custom',Buffer.from('x'))).status,400);assert.equal((await send('none',Buffer.from(custom,'base64'))).status,400);assert.equal((await send('light',Buffer.from(custom,'base64'))).status,400);assert.equal((await send('light',null,false,'Objet\r\nBcc: other@example.invalid')).status,400);assert.equal((await send('plain',Buffer.from(custom,'base64'))).status,400);assert.equal((await send('banner',Buffer.from(custom,'base64'))).status,400);assert.equal((await send('site',Buffer.from(custom,'base64'))).status,400);assert.equal(sent,n);
    });
  }finally{global.fetch=old;db.close();}
});
test('Un seul clic, double clic simultané bloqué et fond par défaut sans ouvrir l’aperçu',async()=>{
  const src=fs.readFileSync('admin-gmail.js','utf8');let requests=0,release;
  const input={files:[],value:''},area={value:'Bonjour'},status={textContent:''},panel={querySelector(q){return q==='textarea'?area:q==='[data-gmail-status]'?status:q==='[data-gmail-attachments]'?input:null;}};
  const button={dataset:{to:'test@example.invalid'},closest:()=>panel,textContent:'Envoyer Gmail'};
  const window={baletiConfirm:()=>assert.fail('Deuxième clic demandé')};
  const ctx={window,FormData,fetch:async(url,opt)=>{requests++;assert.equal(url,base+'/api/admin/gmail/send');assert.equal(opt.body.get('theme'),'default');await new Promise(r=>release=r);return Response.json({ok:true,sender:'baletisauvage@gmail.com',messageId:'ok'});}};
  vm.runInNewContext(src,ctx);const p=window.baletiSendGmail(button,base);await window.baletiSendGmail(button,base);assert.equal(requests,1);release();await p;assert.match(status.textContent,/Mail envoyé/);
});

test("Aperçu DOM : mise en page, texte et contraste en mode sans fond",async()=>{
  const node=props=>({style:{},...props});
  const details=node({tagName:"DETAILS",open:true}),select=node({value:"default"}),file=node({files:[]}),preview=node({}),message=node({}),footer=node({}),notice=node({}),area=node({value:"Bonjour !",addEventListener(){}}),save=node({}),reset=node({});
  const nodes={"[data-gmail-appearance]":details,"[data-gmail-theme]":select,"[data-gmail-background]":file,"[data-gmail-preview]":preview,"[data-gmail-preview-text]":message,"[data-gmail-preview-link]":footer,"[data-gmail-theme-status]":notice,"textarea":area,"[data-gmail-save-theme]":save,"[data-gmail-reset-theme]":reset};
  const banner=node({hidden:true}),graphics=node({hidden:false}),plain=node({hidden:true}),plainNote=node({hidden:true});nodes["[data-gmail-preview-banner]"]=banner;nodes["[data-gmail-graphics]"]=graphics;nodes["[data-gmail-preview-plain]"]=plain;nodes["[data-gmail-plain-note]"]=plainNote;
  const panel={querySelector:q=>nodes[q]},button={dataset:{channel:"gmail"},closest:()=>panel},root={querySelectorAll:()=>[button]};
  const window={};const ctx={window,fetch:async()=>Response.json({ok:true,background:null})};
  vm.runInNewContext(fs.readFileSync("admin-gmail.js","utf8"),ctx);
  window.baletiWireReplies(base,root);details.ontoggle();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(preview.style.backgroundImage,/site-bg\.jpg/);
  assert.equal(preview.style.backgroundColor,"#34463b");
  assert.equal(message.style.backgroundColor,"rgba(10,22,16,0.58)");
  assert.equal(message.textContent,"Bonjour !");
  assert.equal(footer.style.color,"#fff");
  assert.equal(footer.style.backgroundColor,"rgba(10,22,16,0.65)");
  select.value="banner";select.onchange();
  assert.equal(banner.hidden,false);assert.equal(preview.style.backgroundImage,"none");
  select.value="light";select.onchange();
  assert.equal(banner.hidden,false);assert.equal(footer.hidden,true);assert.equal(preview.style.backgroundImage,"none");assert.equal(preview.style.backgroundColor,"#fff");assert.equal(message.style.order,"-2");
  select.value="site";select.onchange();
  assert.equal(footer.hidden,false);assert.equal(message.style.order,"");
  assert.equal(banner.hidden,true);assert.match(preview.style.backgroundImage,/site-bg\.jpg/);
  select.value="none";select.onchange();
  assert.equal(preview.style.backgroundImage,"none");
  assert.equal(preview.style.backgroundColor,"#e9e2d0");
  assert.equal(message.style.color,"#21392e");
  assert.equal(footer.style.color,"#21392e");
  assert.equal(footer.style.backgroundColor,"transparent");
  select.value="plain";select.onchange();
  assert.equal(graphics.hidden,true);assert.equal(plain.hidden,false);assert.equal(plainNote.hidden,false);assert.equal(plain.textContent,"Bonjour !");assert.equal(file.disabled,true);
  select.value="site";select.onchange();assert.equal(graphics.hidden,false);assert.equal(plain.hidden,true);assert.equal(file.disabled,false);
});

test('Chromium : un clic réel et aperçu facultatif, choix ponctuel et fond habituel', {skip:process.env.RUN_BROWSER_TESTS!== '1'}, async()=>{
  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const page=await browser.newPage({viewport:{width:720,height:960}});
    let sends=[],themeGets=0,saves=0,resets=0,stored=null;
    await page.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.pathname.endsWith('/api/admin/gmail/send')){sends.push(r.request().postDataBuffer().toString('latin1'));return r.fulfill({json:{ok:true,sender:'baletisauvage@gmail.com',messageId:'test'}});}
      if(u.pathname.endsWith('/api/admin/gmail/theme')){
        if(r.request().method()==='POST'){if(u.searchParams.has('reset')){resets++;stored=null;}else{saves++;stored=custom;}}
        else themeGets++;
        return r.fulfill({json:{ok:true,background:stored}});
      }
      if(u.pathname.endsWith('/assets/site-bg.jpg'))return r.fulfill({contentType:'image/jpeg',body:fs.readFileSync('assets/site-bg.jpg')});
      if(u.pathname.endsWith('/assets/icon-180.png'))return r.fulfill({contentType:'image/png',body:fs.readFileSync('assets/icon-180.png')});
      if(u.pathname==='/test-mail')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><main id="root"></main>'});
      return r.abort();
    });
    await page.goto(origin+'/test-mail');
    await page.addStyleTag({content:fs.readFileSync('admin-common.css','utf8')});
    await page.evaluate(()=>{window.baletiEscape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));window.baletiConfirm=()=>{throw Error('Confirmation inattendue');};});
    await page.addScriptTag({content:fs.readFileSync('admin-gmail.js','utf8')});
    await page.evaluate(api=>{document.querySelector('#root').innerHTML=window.baletiReplyBox('Danseuse','test@example.invalid','');window.baletiWireReplies(api);},origin);
    const details=page.locator('[data-gmail-appearance]'),send=page.getByRole('button',{name:'Envoyer Gmail'});
    assert.equal(await details.getAttribute('open'),null);assert.equal(themeGets,0);
    await send.click();await page.getByText('Mail envoyé depuis baletisauvage@gmail.com.',{exact:false}).waitFor();
    assert.equal(sends.length,1);assert.match(sends[0],/name="theme"\r\n\r\nplain/);assert.equal(themeGets,0);
    await details.locator('summary').click();assert.equal(await page.locator('[data-gmail-theme]').inputValue(),'plain');
    assert(await page.locator('[data-gmail-preview-plain]').isVisible());assert(!(await page.locator('[data-gmail-preview]').isVisible()));assert.equal(themeGets,0);
    await page.locator('[data-gmail-theme]').selectOption('default');await page.waitForFunction(()=>document.querySelector('[data-gmail-preview]').style.backgroundImage.includes('site-bg.jpg'));
    assert.equal(await page.locator('[data-gmail-theme]').inputValue(),'default');assert(await page.locator('[data-gmail-preview]').isVisible());assert(!(await page.locator('[data-gmail-preview-plain]').isVisible()));
    if(process.env.GMAIL_PREVIEW_SCREENSHOT)await page.locator('[data-gmail-preview]').screenshot({path:process.env.GMAIL_PREVIEW_SCREENSHOT});
    await page.locator('[data-gmail-background]').setInputFiles({name:'fond.jpg',mimeType:'image/jpeg',buffer:Buffer.from(custom,'base64')});
    await page.getByText('Image prête pour ce mail.').waitFor();
    assert.equal(await page.locator('[data-gmail-theme]').inputValue(),'custom');
    await send.click();await page.waitForFunction(()=>!document.querySelector('[data-channel="gmail"]').disabled);
    assert.equal(sends.length,2);assert.match(sends[1],/name="background"; filename="baleti-fond.jpg"/);assert.match(sends[1],/name="theme"\r\n\r\ncustom/);
    await page.getByRole('button',{name:'Utiliser comme fond habituel'}).click();await page.getByText('Nouveau fond habituel enregistré.').waitFor();assert.equal(saves,1);
    await page.locator('[data-gmail-theme]').selectOption('none');await send.click();await page.waitForFunction(()=>!document.querySelector('[data-channel="gmail"]').disabled);assert.equal(sends.length,3);assert.match(sends[2],/name="theme"\r\n\r\nnone/);
    await page.getByRole('button',{name:'Rétablir le fond du site'}).click();await page.getByText('Fond du site rétabli.').waitFor();assert.equal(resets,1);
    await page.locator('[data-gmail-theme]').selectOption('banner');
    assert(await page.locator('[data-gmail-preview-banner]').isVisible());
    assert.equal(await page.locator('[data-gmail-preview]').evaluate(el=>el.style.backgroundImage),'none');
    await send.click();await page.waitForFunction(()=>!document.querySelector('[data-channel="gmail"]').disabled);
    assert.equal(sends.length,4);assert.match(sends[3],/name="theme"\r\n\r\nbanner/);assert(!sends[3].includes('name="background"'));
    await page.locator('[data-gmail-theme]').selectOption('light');
    assert(await page.locator('[data-gmail-preview-banner]').isVisible());
    assert(!(await page.locator('[data-gmail-preview-link]').isVisible()));
    assert(await page.locator('[data-gmail-preview-text]').evaluate(el=>el.getBoundingClientRect().top < el.parentElement.querySelector('[data-gmail-preview-banner]').getBoundingClientRect().top));
    await page.locator('[data-gmail-subject]').fill('Informations de janvier');
    await send.click();await page.waitForFunction(()=>!document.querySelector('[data-channel="gmail"]').disabled);
    assert.equal(sends.length,5);assert.match(sends[4],/name="theme"\r\n\r\nlight/);assert.match(sends[4],/name="subject"\r\n\r\nInformations de janvier/);
    await page.locator('[data-gmail-subject]').fill('');
    await send.click();assert.equal(sends.length,5);assert(await page.getByText('Indique un objet valide (150 caractères maximum).').isVisible());
    await page.locator('[data-gmail-subject]').fill('Balèti Sauvage Montpellier');
    await page.locator('[data-gmail-theme]').selectOption('site');
    assert(await page.locator('[data-gmail-preview-link]').isVisible());
    assert(!(await page.locator('[data-gmail-preview-banner]').isVisible()));
    assert.match(await page.locator('[data-gmail-preview]').evaluate(el=>el.style.backgroundImage),/site-bg\.jpg/);

  }finally{await browser.close();}
});
