const fs=require('node:fs');const path=require('node:path');const {chromium}=require('playwright');
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const site='https://baletisauvage.github.io',root='/Baleti-Sauvage-Montpellier/';
const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,reducedMotion:'no-preference',serviceWorkers:'block'});
await context.addInitScript(()=>{Date.now=()=>Date.parse('2027-01-01T10:00:00+01:00')});
await context.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin===site&&u.pathname.startsWith(root)){const name=u.pathname.slice(root.length)||'index.html';if(name==='voeux-2027.js')return r.fulfill({contentType:'text/javascript',body:fs.readFileSync('voeux-2027.js','utf8').replace('Math.min(8000, end - Date.now())','Math.min(120000, end - Date.now())')});const f=path.resolve(__dirname,name);if(f.startsWith(__dirname+path.sep)&&fs.existsSync(f)&&fs.statSync(f).isFile())return r.fulfill({path:f});return r.fulfill({status:404,body:''});}if(u.hostname.includes('workers.dev'))return r.fulfill({json:{ok:true,settings:{mode:'sat',baletiText:'Présentation',links:[]},overrides:[],photos:[],videos:[],papers:[],posts:[],items:[]},headers:{'access-control-allow-origin':site,'access-control-allow-credentials':'true'}});return r.abort()});
const page=await context.newPage();await page.goto(site+root,{waitUntil:'load'});fs.mkdirSync('preview-frames',{recursive:true});
// Capture the real DOM and real CSS animation at evenly spaced instants.
await page.screenshot({path:'preview-frames/000.png'});
await page.locator('#baleti-voeux-2027 figure').waitFor({state:'attached'});
const card=page.locator('#baleti-voeux-2027 figure');
await card.evaluate(e=>{const a=e.getAnimations()[0];a.pause();a.currentTime=0;});
for(let f=1;f<=81;f++){
  const t=(f-1)*100;
  if(await card.count())await card.evaluate((e,t)=>{const a=e.getAnimations()[0];a.pause();a.currentTime=t},t);
  await page.screenshot({path:`preview-frames/${String(f).padStart(3,'0')}.png`,timeout:10000});
  if(f===41)await page.screenshot({path:'apercu-voeux-2027.png'});
}
await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
