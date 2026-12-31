const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const zlib=require('node:zlib');
const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
const code=fs.readFileSync(path.join(__dirname,'voeux-2027.js'),'utf8');
const loader=html.match(/<script>\s*\/\/ Charger les vœux[\s\S]*?<\/script>/)[0].replace(/^<script>|<\/script>$/g,'');
const start=Date.parse('2027-01-01T00:00:00+01:00'), end=Date.parse('2027-01-08T00:00:00+01:00');
function simulate(now, {seen=false,sessionSeen=false,visible=true,dialog=false}={}) {
  const inserted=[];
  vm.runInNewContext(loader,{Date:{now:()=>now},localStorage:{getItem:()=>seen?'1':null},sessionStorage:{getItem:()=>sessionSeen?'1':null},document:{readyState:'complete',visibilityState:visible?'visible':'hidden',querySelector:()=>dialog?{}:null,addEventListener:()=>{},createElement:()=>({}),head:{append:x=>inserted.push(x)}},setTimeout:f=>f(),clearTimeout:()=>{},window:{addEventListener:()=>{}}});
  return inserted;
}
test('Fenêtre exacte en heure de Montpellier, sans chargement hors dates',()=>{
  assert.deepEqual(simulate(start-1),[]);assert.deepEqual(simulate(end),[]);assert.deepEqual(simulate(end+1),[]);
  assert.equal(simulate(start)[0].src,'voeux-2027.js?v=4');assert.equal(simulate(end-1)[0].src,'voeux-2027.js?v=4');
  assert.equal(simulate(start,{seen:true})[0].src,'voeux-2027.js?v=4');assert.equal(simulate(start,{sessionSeen:true})[0].src,'voeux-2027.js?v=4');
  assert.deepEqual(simulate(start,{dialog:true}),[]);assert.deepEqual(simulate(start,{visible:false}),[]);
});
test('Onglet ouvert en arrière-plan et chargement lent : reprise au premier affichage',()=>{
  const inserted=[], events={}, timers=new Map();let seq=0, visible=false;
  const doc={readyState:'interactive',get visibilityState(){return visible?'visible':'hidden'},querySelector:()=>null,addEventListener:(name,fn)=>{events[name]=fn},createElement:()=>({}),head:{append:x=>inserted.push(x)}};
  vm.runInNewContext(loader,{Date:{now:()=>start},document:doc,window:{addEventListener:(name,fn)=>{events[name]=fn}},setTimeout:(fn,delay)=>{timers.set(++seq,{fn,delay});return seq},clearTimeout:id=>timers.delete(id)});
  const run=delay=>{for(const [id,t] of [...timers])if(t.delay===delay){timers.delete(id);t.fn()}};
  run(2500);assert.deepEqual(inserted,[]);visible=true;events.visibilitychange();run(1200);assert.equal(inserted.length,1);assert.equal(inserted[0].src,'voeux-2027.js?v=4');events.load();events.visibilitychange();run(1200);assert.equal(inserted.length,1);
});
test('Charges minimales : photo WebP de moins de 150 Ko et garde inline légère',()=>{
  const image=fs.readFileSync(path.join(__dirname,'assets/voeux-2027.webp'));
  assert.equal(image.subarray(0,4).toString(),'RIFF');assert.equal(image.subarray(8,12).toString(),'WEBP');assert(image.length<150000);
  assert(zlib.gzipSync(loader).length<650);assert(zlib.gzipSync(code).length<3000);
  assert(!html.includes('assets/voeux-2027.webp'));assert(!html.match(/<script[^>]+src=[^>]+voeux-2027/));
  assert.match(code,/prefers-reduced-motion:reduce/);assert.match(code,/2027, tout est possible !/);assert.doesNotMatch(code,/voeux-credit|Image satirique générée par IA/);assert.doesNotMatch(code+loader,/localStorage|sessionStorage/);
});
test('Navigateur : dates, mobilité, photo entière, mouvement, fermeture, aucun blocage, respect du mouvement réduit', {skip:process.env.RUN_BROWSER_TESTS!=='1',timeout:130000},async()=>{
  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const site='https://baletisauvage.github.io',root='/Baleti-Sauvage-Montpellier/';
  async function run({time,width=390,height=844,reducedMotion='no-preference',badImage=false,seen=false},fn){
    const ctx=await browser.newContext({viewport:{width,height},isMobile:width<600,hasTouch:width<600,deviceScaleFactor:2,reducedMotion,serviceWorkers:'block',timezoneId:'America/New_York'});
    const requests=[],errors=[];
    await ctx.addInitScript(({time,seen})=>{Date.now=()=>time;if(seen){localStorage.setItem('baleti-voeux-2027-v1','1');sessionStorage.setItem('baleti-voeux-2027-v1','1')}},{time,seen});
    await ctx.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin===site&&u.pathname.startsWith(root)){
        const name=u.pathname.slice(root.length)||'index.html';requests.push(name);
        if(name==='assets/voeux-2027.webp'&&badImage)return r.fulfill({status:404,body:''});
        const f=path.resolve(__dirname,name);
        if(f.startsWith(__dirname+path.sep)&&fs.existsSync(f)&&fs.statSync(f).isFile())return r.fulfill({path:f});
        return r.fulfill({status:404,body:''});
      }
      if(u.hostname.includes('workers.dev'))return r.fulfill({json:{ok:true,settings:{mode:'sat',baletiText:'Présentation témoin',links:[]},overrides:[],photos:[],videos:[],papers:[],posts:[],items:[]},headers:{'access-control-allow-origin':site,'access-control-allow-credentials':'true'}});
      return r.abort();
    });
    const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
    const open=()=>page.goto(site+root,{waitUntil:'load'});
    try{await open();await fn({page,requests,open});assert.deepEqual(errors,[]);}finally{await ctx.close();}
  }
  try{
    const layer='#baleti-voeux-2027';
    for(const time of [start-1,end])await run({time},async({page,requests})=>{await page.waitForTimeout(1700);assert(!requests.includes('voeux-2027.js'));assert(!requests.includes('assets/voeux-2027.webp'));assert.equal(await page.locator(layer).count(),0)});
    await run({time:start,seen:true},async({page,requests})=>{await page.locator(layer).waitFor({state:'attached'});assert(requests.includes('voeux-2027.js'));await page.locator(layer+' button').click();await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));await page.locator(layer).waitFor({state:'attached'});});
    for(const width of [320,390,1280])await run({time:start,width,height:width===1280?800:844},async({page,requests,open})=>{
      await page.locator(layer).waitFor({state:'attached'});assert(requests.includes('assets/voeux-2027.webp'));
      const card=page.locator(layer+' figure');assert.equal(await card.evaluate(e=>getComputedStyle(e).animationName),'baleti2027dance');
      // Freeze midway for geometry, verify full image & actual viewable caption.
      await card.evaluate(e=>{const a=e.getAnimations()[0];a.pause();a.currentTime=3800;});
      assert.equal(await page.locator(layer+' figcaption').innerText(),'2027, tout est possible !');
      const box=await card.boundingBox();assert(box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=(width===1280?800:844)+1);
      assert.equal(await card.locator('img').evaluate(i=>i.naturalWidth),1200);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.getElementById('baleti-voeux-2027')).pointerEvents),'none');
      if(width===390){await page.locator('#openMenu').tap();await page.locator('#menuScreen.open').waitFor({state:'attached'});assert.equal(await page.locator(layer).count(),0);}
      else{await page.locator(layer+' button').click();assert.equal(await page.locator(layer).count(),0);}
      const before=requests.filter(n=>n==='voeux-2027.js').length;await open();await page.locator(layer).waitFor({state:'attached'});assert.equal(requests.filter(n=>n==='voeux-2027.js').length,before+1);assert.equal(await page.evaluate(()=>localStorage.getItem('baleti-voeux-2027-v1')),null);
    });
    await run({time:start,reducedMotion:'reduce'},async({page})=>{await page.locator(layer).waitFor({state:'attached'});assert.equal(await page.locator(layer+' figure').evaluate(e=>getComputedStyle(e).animationName),'none');await page.locator(layer).waitFor({state:'detached',timeout:10000});});
    await run({time:end-1000},async({page})=>{await page.locator(layer).waitFor({state:'attached'});await page.locator(layer).waitFor({state:'detached',timeout:3000});});
    await run({time:start,badImage:true},async({page,requests})=>{await page.waitForTimeout(2400);assert(requests.includes('assets/voeux-2027.webp'));assert.equal(await page.locator(layer).count(),0);assert.equal(await page.evaluate(()=>localStorage.getItem('baleti-voeux-2027-v1')),null);});
  }finally{await browser.close()}
});
