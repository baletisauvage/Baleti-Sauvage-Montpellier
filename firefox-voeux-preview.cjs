const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');const {firefox}=require('playwright');
(async()=>{
const browser=await firefox.launch({headless:true});console.log('Firefox',browser.version());
const site='https://baletisauvage.github.io',root='/Baleti-Sauvage-Montpellier/';
try{for(const opts of [{width:1366,height:768,reducedMotion:'no-preference'},{width:1920,height:1080,reducedMotion:'no-preference'},{width:1280,height:720,reducedMotion:'reduce'}]){
  const context=await browser.newContext({viewport:{width:opts.width,height:opts.height},reducedMotion:opts.reducedMotion,timezoneId:'Europe/Paris',serviceWorkers:'block'});
  const resources=[],errors=[];
  await context.addInitScript(hidden=>{Date.now=()=>Date.parse('2027-01-01T10:00:00+01:00');localStorage.setItem('baleti-voeux-2027-v1','1');sessionStorage.setItem('baleti-voeux-2027-v1','1');if(hidden){window.testVoeuxVisible=false;Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.testVoeuxVisible?'visible':'hidden'});}},opts.width===1366);
  await context.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin===site&&u.pathname.startsWith(root)){const name=u.pathname.slice(root.length)||'index.html';resources.push(name);const f=path.resolve(__dirname,name);if(f.startsWith(__dirname+path.sep)&&fs.existsSync(f)&&fs.statSync(f).isFile())return r.fulfill({path:f});return r.fulfill({status:404,body:''});}if(u.hostname.includes('workers.dev'))return r.fulfill({json:{ok:true,settings:{mode:'sat',baletiText:'Présentation témoin',links:[]},overrides:[],photos:[],videos:[],papers:[],posts:[],items:[]},headers:{'access-control-allow-origin':site,'access-control-allow-credentials':'true'}});return r.abort()});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));const url=site+root;
  for(let visit=0;visit<3;visit++){
    await page.goto(url,{waitUntil:'load'});if(opts.width===1366){await page.waitForTimeout(1700);assert.equal(await page.locator('#baleti-voeux-2027').count(),0);await page.evaluate(()=>{window.testVoeuxVisible=true;document.dispatchEvent(new Event('visibilitychange'));});}await page.locator('#baleti-voeux-2027 figure').waitFor({state:'attached',timeout:15000});
    const card=page.locator('#baleti-voeux-2027 figure');
    await page.waitForFunction(()=>{const e=document.querySelector('#baleti-voeux-2027 figure');if(!e)return false;const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&Number(getComputedStyle(e).opacity)>.9;},{},{timeout:8000});
    const state=await card.evaluate(e=>{const r=e.getBoundingClientRect();return {position:[r.x,r.y,r.width,r.height],animation:getComputedStyle(e).animationName,opacity:getComputedStyle(e).opacity,image:e.querySelector('img').naturalWidth,message:e.querySelector('figcaption').textContent}});
    assert.equal(state.image,1200);assert.equal(state.message,'2027, tout est possible !');assert.equal(state.animation,opts.reducedMotion==='reduce'?'none':'baleti2027dance');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),opts.width);
    console.log(JSON.stringify({size:[opts.width,opts.height],visit:visit+1,reducedMotion:opts.reducedMotion,...state}));await page.locator('#baleti-voeux-2027 button').click();assert.equal(await page.locator('#baleti-voeux-2027').count(),0);
  }
  console.log('Resources',resources.filter(s=>s.includes('voeux-2027')),'Errors',errors);assert.deepEqual(errors,[]);await context.close();
}}
finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
