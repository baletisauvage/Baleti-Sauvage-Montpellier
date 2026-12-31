const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const zlib=require('node:zlib');
const source=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
const range=(start,end)=>{
  const a=source.indexOf(start), b=source.indexOf(end,a);
  assert(a>=0&&b>a);
  return source.slice(a,b);
};

test('Accessibilité publique : dialogues nommés, formulaires et statuts',()=>{
  const dialogs=['menuScreen','contact','baleti','forum','photos','videos','presentation','map','links','messages','papers','photoLightbox'];
  for(const id of dialogs){
    const tag=source.match(new RegExp('<div[^>]*id="'+id+'"[^>]*>'))?.[0];
    assert.match(tag,/role="dialog"/);assert.match(tag,/aria-modal="true"/);
    const labelledby=tag.match(/aria-labelledby="([^"]+)"/)?.[1];
    if(labelledby)assert.match(source,new RegExp('<h2 id="'+labelledby+'"'));
    else assert.match(tag,/aria-label="[^"]+"/);
  }
  for(const id of ['contactName','contactEmail','contactPhone','forumNickname','forumBody','expressContact','expressFile','expressText','name','messageContact','text','expressProgress']){
    const tag=source.match(new RegExp('<(?:input|textarea|progress)[^>]*id="'+id+'"[^>]*>'))?.[0];
    assert.match(tag,/aria-label="[^"]+"/,id);
  }
  for(const id of ['contactHelp','contactStatus','status','paperStatus'])assert.match(source,new RegExp('id="'+id+'" role="status"'));
  assert.match(source,/class="player" src="https:\/\/www\.youtube-nocookie\.com\/embed\//);
  assert.match(source,/title="' \+ esc\(v\.titre \|\| "Vidéo YouTube"\)/);
});

test('Gestion du focus sans navigateur : menu, contact, lightbox, retour et clavier',()=>{
  const doc={activeElement:null};
  function el(id,parent,shown=true){
    const classes=new Set(shown?['open']:[]);
    const obj={id,parent,isConnected:true,inert:false,tabIndex:0,disabled:false,
      classList:{contains:c=>classes.has(c),add:c=>classes.add(c),remove:c=>classes.delete(c)},
      contains(n){for(let q=n;q;q=q.parent)if(q===this)return true;return false},
      closest(){for(let q=this;q;q=q.parent)if(q.inert||q.hidden)return q;return null},
      getClientRects(){return this.parent?this.parent.getClientRects():this===home||this.classList.contains('open')?[1]:[]},
      matches(){return this.disabled},
      focus(){if(this.getClientRects().length&&!this.closest())doc.activeElement=this},
      querySelector(){return this.children?.[0]||null},
      querySelectorAll(){return this.children||[]}
    };return obj;
  }
  const home=el('home',null), menu=el('menuScreen',null,false), contact=el('contact',null,false), photo=el('photos',null,false), lightbox=el('photoLightbox',null,false);
  const menuOpen=el('openMenu',home), back=el('menuBack',menu), contactOpen=el('openContact',menu), close=el('close',contact), submit=el('submit',contact), photoClose=el('photosClose',photo), photoBtn=el('photo',photo), lightClose=el('lightClose',lightbox), lightNext=el('lightNext',lightbox);
  menu.children=[back,contactOpen];contact.children=[close,submit];photo.children=[photoClose,photoBtn];lightbox.children=[lightClose,lightNext];
  const layers=[menu,contact,photo,lightbox], nodes={'#photoLightbox.open':lightbox,'#modal':contact,'#menuScreen.open':menu,'#openMenu':menuOpen};
  const get=s=>s==='.modal.open'?[contact,photo].find(x=>x.classList.contains('open'))||null:s.endsWith('.open')?(nodes[s].classList.contains('open')?nodes[s]:null):nodes[s];
  let handler;
  doc.querySelectorAll=()=>layers;doc.querySelector=()=>home;doc.addEventListener=(type,fn)=>{if(type==='keydown')handler=fn;};
  const context=vm.createContext({document:doc,$:get,getComputedStyle:()=>({visibility:'visible'}),menuScreen:menu,photoIndex:0,
    closeMenu:()=>{menu.classList.remove('open');context.syncDialogFocus(menuOpen)},
    closeToMenu:dialog=>{dialog.classList.remove('open');context.syncDialogFocus(contactOpen)},
    closePhoto:()=>{lightbox.classList.remove('open');context.syncDialogFocus(photoBtn)},showPhoto:()=>{}});
  vm.runInContext(range('      const dialogLayers =','      function open(id, opener'),context);
  vm.runInContext(range('      document.addEventListener("keydown", (e) => {','      function downloadPaper'),context);
  const keyboard=(key,shiftKey=false)=>{let prevented=false;handler({key,shiftKey,preventDefault(){prevented=true}});return prevented};
  menuOpen.focus();context.showDialog(menu,menuOpen);
  assert.equal(doc.activeElement,back);assert.equal(home.inert,true);
  assert(keyboard('Tab',true));assert.equal(doc.activeElement,contactOpen);
  context.showDialog(contact,contactOpen);
  assert.equal(menu.inert,true);assert.equal(doc.activeElement,close);
  assert(keyboard('Tab',true));assert.equal(doc.activeElement,submit);
  assert(keyboard('Tab'));assert.equal(doc.activeElement,close);
  assert(keyboard('Escape'));assert.equal(doc.activeElement,contactOpen);assert.equal(menu.inert,false);
  assert(keyboard('Escape'));assert.equal(doc.activeElement,menuOpen);assert.equal(home.inert,false);
  context.showDialog(photo,menuOpen);photoBtn.focus();context.showDialog(lightbox,photoBtn);
  assert.equal(photo.inert,true);assert.equal(doc.activeElement,lightClose);
  assert(keyboard('Tab',true));assert.equal(doc.activeElement,lightNext);
  assert(keyboard('Escape'));assert.equal(doc.activeElement,photoBtn);assert.equal(photo.inert,false);
});

const baselinePath=process.env.MOBILE_BASELINE;
test('Budget de transfert : le correctif ne dépasse pas +1,5 Kio en gzip, aucun nouvel asset',{skip:!baselinePath},()=>{
  const before=fs.readFileSync(baselinePath,'utf8');
  const bytes=s=>zlib.gzipSync(s,{level:9}).length;
  const assets=s=>[...new Set(s.match(/(?:assets\/[^"'\s)]+|<script src="[^"]+"|<link[^>]*href="[^"]+")/g)||[])].sort();
  assert(bytes(source)-bytes(before)<=1536,'Delta gzip : '+(bytes(source)-bytes(before)));
  assert.deepEqual(assets(source),assets(before));
  console.log('HTML gzip avant/après',bytes(before),bytes(source));
});

test('Chromium mobile : géométrie, ressources, navigation tactile et focus',{skip:process.env.RUN_MOBILE_ACCESSIBILITY_TESTS!=='1'||!baselinePath,timeout:120000},async()=>{
  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const site='https://baletisauvage.github.io',api='https://baleti-sauvage.baletisauvage.workers.dev';
  // Fixed Paris-calendar date keeps the gallery fixture independent of New Year's Eve and seasonal overlays.
  const fixtureNow=new Date('2027-02-01T10:00:00+01:00');
  const date='2027-01-01';
  const payload={ok:true,settings:{mode:'sat',baletiText:'Présentation témoin',links:[]},overrides:[],photos:[{titre:'Photo témoin',datePhoto:date,url:site+'/assets/menu.webp'}],videos:[],papers:[]};
  const before=fs.readFileSync(baselinePath,'utf8');
  const report={};
  try{
    for(const width of [360,390,412]){
      async function run(html,corrected){
        const context=await browser.newContext({viewport:{width,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2,reducedMotion:'reduce',serviceWorkers:'block'});
        const assets=new Set(), errors=[];
        await context.route('**/*',async route=>{
          const u=new URL(route.request().url());
          if(u.origin===site){
            if(u.pathname==='/index.html')return route.fulfill({contentType:'text/html',body:html});
            const file=path.resolve(__dirname,'.'+u.pathname);
            assets.add(u.pathname);
            if(file.startsWith(__dirname+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
            return route.fulfill({status:404,body:''});
          }
          if(u.origin===api){
            const headers={'access-control-allow-origin':site,'access-control-allow-credentials':'true','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'content-type'};
            if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
            return route.fulfill({json:u.pathname==='/api/public'?payload:{ok:true,posts:[],items:[]},headers});
          }
          return route.abort(); // No live network, analytics or user data.
        });
        // Freeze the calendar only; preserve real PerformanceNavigationTiming measurements.
        await context.addInitScript(fixed=>{const NativeDate=Date;window.Date=new Proxy(NativeDate,{construct:(target,args)=>Reflect.construct(target,args.length?args:[fixed]),apply:()=>new NativeDate(fixed).toString(),get:(target,prop,receiver)=>prop==='now'?()=>fixed:Reflect.get(target,prop,receiver)});},fixtureNow.getTime());
        const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
        const layout=selectors=>page.evaluate(sel=>({
          viewport:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,
          boxes:sel.map(s=>{const r=document.querySelector(s).getBoundingClientRect();return ['x','y','width','height'].map(k=>Math.round(r[k]));})
        }),selectors);
        const focus=()=>page.evaluate(()=>document.activeElement?.id||document.activeElement?.className);
        try{
          await page.goto(site+'/index.html',{waitUntil:'load'});
          await page.waitForFunction(()=>document.querySelector('#presentationText').textContent==='Présentation témoin');
          const home=await layout(['.home','.baleti-sphere','#openMenu','.admin']);
          const navigation=await page.evaluate(()=>{const e=performance.getEntriesByType('navigation')[0];return {dom:Math.round(e.domContentLoadedEventEnd),load:Math.round(e.loadEventEnd)}});
          await page.locator('#openMenu').tap();
          await page.waitForFunction(()=>getComputedStyle(document.querySelector('#menuScreen')).opacity==='1');
          const menu=await layout(['#menuScreen','#menuBack','.menu-grid']);
          await page.locator('#openContact').tap();
          const contact=await layout(['#contact .panel','#contactName','#contactEmail','#contactPhone']);
          const initialAssets=[...assets].sort();
          if(corrected){
            assert.equal(await focus(),'close','Le clavier virtuel ne doit pas s’ouvrir à l’ouverture du contact');
            assert(await page.locator('#contact').getByRole('textbox',{name:'E-mail',exact:true}).isVisible());
            assert.equal(await page.locator('main').evaluate(el=>el.inert),true);
            await page.keyboard.press('Shift+Tab');
            assert.match(String(await page.evaluate(()=>document.activeElement.textContent)),/ENREGISTRER MON CONTACT/);
            await page.keyboard.press('Tab');assert.equal(await focus(),'close');
            await page.keyboard.press('Escape');assert.equal(await focus(),'openContact');
            await page.keyboard.press('Escape');assert.equal(await focus(),'openMenu');
            await page.locator('#openMenu').tap();
            await page.locator('#menuScreen [data-open="presentation"]').tap();
            await page.locator('#presentation [data-open="photos"]').tap();
            await page.locator('#photoGallery .photo-card').tap();
            assert.equal(await focus(),'lightbox-close');
            assert.equal(await page.locator('#photos').evaluate(el=>el.inert),true);
            await page.keyboard.press('Escape');
            assert.equal(await focus(),'photo-card');
            await page.keyboard.press('Escape');
            assert.equal(await page.evaluate(()=>document.activeElement.dataset.open),'presentation');
          }
          assert.deepEqual(errors,[]);
          return {home,menu,contact,navigation,assets:initialAssets};
        }finally{await context.close()}
      }
      const old=await run(before,false), next=await run(source,true);
      for(const k of ['home','menu','contact']){
        assert.deepEqual(next[k],old[k],width+' px : '+k);
      }
      assert.deepEqual(next.assets,old.assets,'Même ensemble de ressources sur le même parcours');
      report[width]={before:old.navigation,after:next.navigation};
    }
    console.log('Mesures laboratoire en réseau simulé (ms, non assimilables aux Core Web Vitals)',JSON.stringify(report));
  }finally{await browser.close()}
});
