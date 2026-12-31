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
test('Apparence Gmail : accès privé, MIME HTML et texte, fond global et ponctuel',async t=>{
  const db=new DatabaseSync(':memory:');
  class Q {constructor(q,args=[]){this.q=q;this.args=args;}bind(...args){return new Q(this.q,args);}async first(){return db.prepare(this.q).get(...this.args)||null;}async all(){return {results:db.prepare(this.q).all(...this.args)};}async run(){return {meta:{changes:Number(db.prepare(this.q).run(...this.args).changes)}};}}
  const DB={prepare:q=>new Q(q),async batch(qs){db.exec('BEGIN');try{let rs=[];for(const q of qs)rs.push(await q.run());db.exec('COMMIT');return rs;}catch(e){db.exec('ROLLBACK');throw e;}}};
  const env={DB,ADMIN_PASSWORD:'fake-local',GMAIL_PERSONAL_CLIENT_ID:'fake',GMAIL_PERSONAL_CLIENT_SECRET:'fake',GMAIL_PERSONAL_REFRESH_TOKEN:'fake',GMAIL_PERSONAL_ACCOUNT_SUB:'test-sub'};
  const {default:worker}=await import('./worker.js');const {DEFAULT_BACKGROUND,FAVICON}=await import('./worker/gmail-theme-assets.js');
  const old=global.fetch;let raw='',sent=0,cookie='';
  global.fetch=async (url,opt={})=>{
    if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fake',token_type:'Bearer'});
    if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({email:'baletisauvage@gmail.com',email_verified:true,sub:'test-sub'});
    if(String(url).includes('/messages/send')){raw=await new Response(opt.body).text();sent++;return Response.json({id:'simulated'});}
    throw Error('Unexpected network request '+url);
  };
  const post=(route,body,type)=>worker.fetch(new Request(base+route,{method:'POST',headers:{Origin:origin,Cookie:cookie,...(type?{'Content-Type':type}:{})},body}),env);
  const get=route=>worker.fetch(new Request(base+route,{headers:{Cookie:cookie}}),env);
  const send=(mode,background,attachment)=>{const f=new FormData();f.append('to','recipient@example.invalid');f.append('body','Bonjour <script>alert(1)</script> & é\nMerci');f.append('theme',mode);if(background)f.append('background',new File([background],'theme.jpg',{type:'image/jpeg'}));if(attachment)f.append('attachments',new File(['témoin'],'note.txt'));return post('/api/admin/gmail/send',f);};
  try {
    await t.test('aucun accès anonyme ou origine non autorisée',async()=>{
      assert.equal((await get('/api/admin/gmail/theme')).status,401);
      assert.equal((await post('/api/admin/gmail/theme',Buffer.from(custom,'base64'),'image/jpeg')).status,401);
      const denied=new Request(base+'/api/admin/gmail/theme?reset=1',{method:'POST',headers:{Origin:'https://other.invalid'}});
      assert.equal((await worker.fetch(denied,env)).status,403);assert.equal(sent,0);
      const login=await post('/api/login',JSON.stringify({password:'fake-local'}),'application/json');assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
    });
    await t.test('défaut : image du site intégrée, favicon, URL, texte échappé et MIME alternatif',async()=>{
      const status=await get('/api/admin/gmail/theme');assert.equal(status.status,200);assert.equal((await status.json()).background,null);
      const r=await send('default',null,true);assert.equal(r.status,200);assert.match(raw,/^From: baletisauvage@gmail.com\r\n/);
      const plain=part(raw,'text/plain').bytes.toString(),rich=part(raw,'text/html').bytes.toString();
      assert.match(plain,/Bonjour <script>alert\(1\)<\/script>/);assert.match(plain,/https:\/\/baletisauvage\.github\.io\/Baleti-Sauvage-Montpellier\//);
      assert.match(rich,/&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; é/);assert(!rich.includes('<script>'));assert.match(rich,/href="https:\/\/baletisauvage\.github\.io\/Baleti-Sauvage-Montpellier\/"/);
      assert.match(rich,/background="cid:/);assert.match(rich,/rgba\(15,27,21,0\.6\)/);
      assert.equal(part(raw,'image/jpeg').bytes.toString('base64'),DEFAULT_BACKGROUND);assert.equal(part(raw,'image/png').bytes.toString('base64'),FAVICON);
      for(const type of ['image/jpeg','image/png']){const cid=part(raw,type).headers.match(/Content-ID: <([^>]+)>/)[1];assert(rich.includes('cid:'+cid));}
      assert.equal(part(raw,'application/octet-stream').bytes.toString(),'témoin');
    });
    await t.test('fond enregistré globalement, puis ponctuel, sans fuite publique',async()=>{
      const save=await post('/api/admin/gmail/theme',Buffer.from(custom,'base64'),'image/jpeg');assert.equal(save.status,200);assert.equal((await save.json()).background,custom);
      assert.equal((await (await get('/api/admin/gmail/theme')).json()).background,custom);
      const pub=await worker.fetch(new Request(base+'/api/public'),env);assert.equal(pub.status,200);assert(!(await pub.text()).includes(custom));
      assert.equal((await send('default')).status,200);assert.equal(part(raw,'image/jpeg').bytes.toString('base64'),custom);
      assert.equal((await send('custom',Buffer.from(DEFAULT_BACKGROUND,'base64'))).status,200);assert.equal(part(raw,'image/jpeg').bytes.toString('base64'),DEFAULT_BACKGROUND);
      assert.equal((await (await get('/api/admin/gmail/theme')).json()).background,custom);
    });
    await t.test('sans fond conserve le favicon et le pied de mail ; rétablissement du défaut',async()=>{
      assert.equal((await send('none')).status,200);assert(!leaves(raw).some(p=>p.headers.includes('image/jpeg')));assert.match(part(raw,'text/html').bytes.toString(),/favicon|cid:/);assert(part(raw,'image/png'));
      assert.equal((await post('/api/admin/gmail/theme?reset=1')).status,200);
      assert.equal((await send('default')).status,200);assert.equal(part(raw,'image/jpeg').bytes.toString('base64'),DEFAULT_BACKGROUND);
    });
    await t.test('refus des fichiers et modes invalides avant émission',async()=>{
      const n=sent;assert.equal((await post('/api/admin/gmail/theme',Buffer.from('x'),'image/jpeg')).status,400);
      assert.equal((await post('/api/admin/gmail/theme',new Uint8Array(256*1024+1),'image/jpeg')).status,413);
      assert.equal((await send('unknown')).status,400);assert.equal((await send('custom',Buffer.from('x'))).status,400);assert.equal((await send('none',Buffer.from(custom,'base64'))).status,400);assert.equal(sent,n);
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
      if(u.pathname.endsWith('/assets/site-bg-light.webp'))return r.fulfill({contentType:'image/webp',body:fs.readFileSync('assets/site-bg-light.webp')});
      if(u.pathname.endsWith('/favicon_baleti_light.png'))return r.fulfill({contentType:'image/png',body:fs.readFileSync('favicon_baleti_light.png')});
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
    assert.equal(sends.length,1);assert.match(sends[0],/name="theme"\r\n\r\ndefault/);assert.equal(themeGets,0);
    await details.locator('summary').click();await page.waitForFunction(()=>document.querySelector('[data-gmail-preview]').style.backgroundImage.includes('site-bg-light.webp'));
    assert.equal(await page.locator('[data-gmail-theme]').inputValue(),'default');
    if(process.env.GMAIL_PREVIEW_SCREENSHOT)await page.locator('[data-gmail-preview]').screenshot({path:process.env.GMAIL_PREVIEW_SCREENSHOT});
    await page.locator('[data-gmail-background]').setInputFiles({name:'fond.jpg',mimeType:'image/jpeg',buffer:Buffer.from(custom,'base64')});
    await page.getByText('Image prête pour ce mail.').waitFor();
    assert.equal(await page.locator('[data-gmail-theme]').inputValue(),'custom');
    await send.click();await page.waitForFunction(()=>!document.querySelector('[data-channel="gmail"]').disabled);
    assert.equal(sends.length,2);assert.match(sends[1],/name="background"; filename="baleti-fond.jpg"/);assert.match(sends[1],/name="theme"\r\n\r\ncustom/);
    await page.getByRole('button',{name:'Utiliser comme fond habituel'}).click();await page.getByText('Nouveau fond habituel enregistré.').waitFor();assert.equal(saves,1);
    await page.locator('[data-gmail-theme]').selectOption('none');await send.click();await page.waitForFunction(()=>!document.querySelector('[data-channel="gmail"]').disabled);assert.equal(sends.length,3);assert.match(sends[2],/name="theme"\r\n\r\nnone/);
    await page.getByRole('button',{name:'Rétablir le fond du site'}).click();await page.getByText('Fond du site rétabli.').waitFor();assert.equal(resets,1);
  }finally{await browser.close();}
});
