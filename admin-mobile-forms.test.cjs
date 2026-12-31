const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const site="https://admin.example.invalid";
const simulated="Erreur réseau simulée";
const worker="https://baleti-sauvage.baletisauvage.workers.dev";
const image=Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64");
const leaflet='window.L={map:()=>({setView(){return this},on(){return this},invalidateSize(){}}),tileLayer:()=>({addTo(){return this}}),marker:()=>({addTo(){return this},on(){return this},setLatLng(){return this}})};';

test("Les changements d'administration ne chargent aucune ressource sur la page publique",()=>{
  const html=fs.readFileSync("index.html","utf8");
  assert(!html.includes("admin-navigation.js"));
  assert(!html.includes("admin-mobile-forms.test.cjs"));
  new (require("node:vm").Script)(fs.readFileSync("admin-navigation.js","utf8"));
});

test("Chromium 390 px : formulaires administratifs, erreurs, confirmations et navigation",{skip:process.env.RUN_BROWSER_TESTS!=="1"},async t=>{
  const {chromium}=require("playwright");
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,serviceWorkers:"block"});
  const year=String(new Date().getFullYear());
  const settings={mode:"thu",usualPlace:"Lieu fictif",usualLat:43.6,usualLng:3.88,baletiText:"Présentation fictive",
    links:Array.from({length:6},(_,i)=>({title:"Lien fictif "+(i+1),url:"https://example.invalid/"+(i+1)}))};
  const photos=[{fichier:"photo.jpg",titre:"Photo témoin",datePhoto:year+"-01-01",credit:"",lien:"",texteLien:"",visible:true,principale:false,url:site+"/api/media/file?kind=photos&file=photo.jpg"}];
  const papers=[{fichier:"papier.txt",titre:"Papier témoin",nomOriginal:"papier.txt",datePapier:year+"-01-01",visible:true,mime_type:"text/plain",url:site+"/api/media/file?kind=papiers&file=papier.txt"}];
  const contacts=[{id:1,prenom:"Alice",nom:"Fictive",email:"alice@example.invalid",telephone:"",active:0,approval_status:"pending",updated_at:year+"-01-01 10:00:00"}];
  const messages=[{id:1,prenom:"Alice",contact:"alice@example.invalid",message:"Message fictif",date_creation:year+"-01-01 10:00:00",lu:1,treated:0,attachment_file_id:"fiction",attachment_name:"photo.jpg",attachment_type:"image/jpeg",attachment_size:100}];
  const posts=[1,2,3].map(i=>({id:"fake-forum-"+i,nickname:"Danseur fictif "+i,body:"Message de test",created_at:Date.now()-10000,expires_at:Date.now()+100000,hidden:0,parent_id:null}));
  const overrides=[],fail=new Set(),transport=new Set(),calls=[];let failForumId="";
  const data=()=>({ok:true,settings,photos,papers,videos:[],contacts,messages,overrides,locations:[],nextEvent:{date:year+"-12-31"},posts});
  await context.route("**/*",async route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname,method=req.method();
    if(u.hostname==="cdn.jsdelivr.net"&&p.endsWith("/leaflet.js"))return route.fulfill({contentType:"application/javascript",body:leaflet});
    if(u.hostname==="cdn.jsdelivr.net"&&p.endsWith("/leaflet.css"))return route.fulfill({contentType:"text/css",body:""});
    if(u.origin!==site)return route.abort();
    if(p.startsWith("/api/")){
      if(method==="POST"){
        let body={};try{body=req.postDataJSON()||{};}catch{}
        calls.push({p,body});
        if(transport.delete(p))return route.abort("failed");
        if(fail.delete(p))return route.fulfill({status:503,json:{ok:false,error:simulated}});
        if(p==="/api/links"){settings.links=body.links;return route.fulfill({json:{ok:true,links:settings.links}});}
        if(p==="/api/presentation"){settings.baletiText=body.text;return route.fulfill({json:{ok:true}});}
        if(p==="/api/habitual"){settings.usualPlace=body.place;settings.mode=body.mode;return route.fulfill({json:{ok:true}});}
        if(p==="/api/override"){overrides.splice(0,overrides.length,{...body,event_date:body.date});return route.fulfill({json:{ok:true}});}
        if(p==="/api/override/clear"){overrides.splice(0);return route.fulfill({json:{ok:true}});}
        if(p==="/api/photos/update"){Object.assign(photos[0],body);return route.fulfill({json:{ok:true,photos}});}
        if(p==="/api/papers/update"){Object.assign(papers[0],body);return route.fulfill({json:{ok:true,papers}});}
        if(p==="/api/papers/delete"){papers.splice(0,1);return route.fulfill({json:{ok:true,papers}});}
        if(p==="/api/admin/contacts/save"){contacts.push({...body,id:2,active:0,approval_status:"pending"});return route.fulfill({json:data()});}
        if(p==="/api/messages/publish"){messages[0].published_count=1;return route.fulfill({json:{ok:true,publishedId:"fake-id"}});}
        if(p==="/api/messages/read"||p==="/api/messages/treated")return route.fulfill({json:{ok:true,messages}});
        if(p==="/api/forum/moderate"){
          if(body.id===failForumId){failForumId="";return route.fulfill({status:503,json:{ok:false,error:simulated}});}
          const post=posts.find(x=>x.id===body.id);assert(post);post.hidden=1;return route.fulfill({json:{ok:true}});
        }
        if(p==="/api/login")return route.fulfill({json:{ok:true,authenticated:true}});
        return route.fulfill({status:400,json:{ok:false,error:"Écriture non prévue par le test"}});
      }
      if(p==="/api/admin")return route.fulfill({json:data()});
      if(p==="/api/session")return route.fulfill({json:{ok:true,authenticated:true}});
      if(p==="/api/forum/admin")return route.fulfill({json:{ok:true,posts}});
      if(p==="/api/visits/admin")return route.fulfill({json:{ok:true,months:[{month:year+"-01",visits:20}]}});
      if(p==="/api/media/file")return route.fulfill({contentType:"image/gif",body:image});
      if(p==="/api/published/admin")return route.fulfill({json:{ok:true,items:[]}});
      return route.fulfill({json:{ok:true,items:[],messages:[],contacts:[],posts:[],authenticated:true}});
    }
    const file=p.slice(1);
    if(/^[a-z0-9-]+\.(?:html|css|js)$/.test(file)&&fs.existsSync(file)){
      return route.fulfill({contentType:file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript",body:fs.readFileSync(file,"utf8").replaceAll(worker,site)});
    }
    if(p.startsWith("/assets/")||p.endsWith(".png")||p.endsWith(".jpg"))return route.fulfill({contentType:"image/gif",body:image});
    return route.abort();
  });
  const errors=[];
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on("pageerror",e=>errors.push(String(e)));
  const count=p=>calls.filter(c=>c.p===p).length;
  async function width(label){
    const geometry=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,offenders:[...document.querySelectorAll("body *")].filter(e=>e.getBoundingClientRect().right>innerWidth+2&&e.getClientRects().length&&getComputedStyle(e).position!=="fixed").slice(0,8).map(e=>[e.tagName,e.id,e.className?.baseVal||String(e.className)])}));
    assert(geometry.scroll<=geometry.width+1,label+": "+JSON.stringify(geometry));
  }
  async function go(file,ready){
    await page.goto(site+"/"+file);await page.locator(ready).first().waitFor();await width(file);
  }
  async function seen(selector,text){
    await page.locator(selector).filter({hasText:text}).waitFor({state:"visible"});
  }
  async function checkFailureAndRetry({field,value,button,endpoint,status,success,after}){
    await field.fill(value);
    const before=count(endpoint);fail.add(endpoint);
    await button.click();
    await seen(status,simulated);
    assert.equal(count(endpoint),before+1);
    assert.equal(await field.inputValue(),value,"Le brouillon reste modifiable après l'échec");
    await width("Erreur "+endpoint);
    await button.click();
    await seen(status,success);
    assert.equal(count(endpoint),before+2);
    if(after)await after();
    await width("Succès "+endpoint);
  }
  try{
    await t.test("Liens : geste prolongé au bord inférieur, échec et reprise, suppression annulée",async()=>{
      await go("admin-liens.html","[data-title]");
      const nav=page.locator(".ba-bottom"),title=page.locator('[data-title="4"]'),save=page.locator('[data-save="4"]');
      await title.fill("Lien modifié fictif");
      await save.evaluate(el=>el.scrollIntoView({block:"end",behavior:"instant"}));
      const b=await save.boundingBox();
      assert(b.y+b.height/2>844-64,"Geste dans la zone auparavant recouverte");
      const before=count("/api/links");
      fail.add("/api/links");
      await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
      await page.mouse.down();
      await page.waitForTimeout(500);
      const covered=await nav.isVisible();
      await page.mouse.up();
      console.log("Navigation pendant l'appui :",covered?"réapparue":"stable");
      assert(!covered,"Le menu ne doit pas réapparaître pendant un appui");
      await seen("#status",simulated);
      assert.equal(await title.inputValue(),"Lien modifié fictif");
      assert.equal(count("/api/links"),before+1);
      await nav.waitFor({state:"visible"});
      await title.focus();await save.click();await seen("#status","Lien modifié.");
      assert.equal(settings.links[4].title,"Lien modifié fictif");
      assert.equal(count("/api/links"),before+2);
      const deletes=count("/api/links");
      await page.locator('[data-del="4"]').click();await page.locator(".ba-confirm [value=no]").click();
      assert.equal(count("/api/links"),deletes);
      await width("Liens modifiés");
    });
    await t.test("Présentation : texte conservé après erreur et enregistrement",async()=>{
      await go("admin-presentation.html","#presentation");
      const draft="Texte conservé malgré une connexion interrompue";
      await page.locator("#presentation").fill(draft);
      transport.add("/api/presentation");
      await page.locator("#savePresentation").tap();
      await page.locator("#msg.error").waitFor();
      assert.equal(await page.locator("#presentation").inputValue(),draft);
      assert.match(await page.locator("#msg").innerText(),/fetch|network|réseau|connexion/i);
      await checkFailureAndRetry({field:page.locator("#presentation"),value:"Présentation retouchée (test)",button:page.locator("#savePresentation"),endpoint:"/api/presentation",status:"#msg",success:"Présentation enregistrée."});
      assert.equal(settings.baletiText,"Présentation retouchée (test)");
    });
    await t.test("Prochain Balèti : programme habituel et modification exceptionnelle",async()=>{
      await go("admin-prochain.html","#admin .next-menu");
      await page.locator('[data-sub="habitual"]').click();
      await checkFailureAndRetry({field:page.locator("#place"),value:"Autre lieu fictif",button:page.locator("#saveHabitual"),endpoint:"/api/habitual",status:"#msg",success:"Programme habituel enregistré."});
      await page.locator('[data-sub="event"]').click();
      await checkFailureAndRetry({field:page.locator("#comment"),value:"Commentaire fictif",button:page.locator("#saveOverride"),endpoint:"/api/override",status:"#msg",success:"Ce Balèti a été modifié."});
    });
    await t.test("Photos : erreur visible dans Galerie et légende conservée",async()=>{
      await go("admin-photos.html?view=gallery",'[data-open]');
      await page.locator('[data-open]').first().click();
      await checkFailureAndRetry({field:page.locator('#editor [data-k="titre"]'),value:"Photo modifiée fictive",button:page.locator("#savePhoto"),endpoint:"/api/photos/update",status:"#galleryStatus",success:"Photo modifiée."});
      assert.equal(photos[0].titre,"Photo modifiée fictive");
    });
    await t.test("Papiers : erreur dans Galerie, édition conservée et suppression confirmée",async()=>{
      await go("admin-papiers.html?view=gallery","#list details.paper");
      await page.locator("#list details.paper summary").click();
      await checkFailureAndRetry({field:page.locator('#list [data-k="titre"]'),value:"Papier modifié fictif",button:page.locator("#list [data-save]"),endpoint:"/api/papers/update",status:"#galleryStatus",success:"Papier modifié."});
      assert.equal(papers[0].titre,"Papier modifié fictif");
      await page.locator("#list details.paper summary").click();
      await page.locator("#list [data-delete]").click();
      await page.locator(".ba-confirm [value=no]").click();assert.equal(count("/api/papers/delete"),0);
      await page.locator("#list [data-delete]").click();
      await page.locator(".ba-confirm [value=yes]").click();
      await seen("#galleryStatus","Papier placé à la corbeille.");assert.equal(count("/api/papers/delete"),1);
    });
    await t.test("Contacts : dialogue, saisie préservée, succès sans inscription",async()=>{
      await go("admin-contacts.html","#contactNew");
      await page.locator("#contactNew").tap();
      await page.locator('#contactForm [name=prenom]').fill("Basile");
      await page.locator('#contactForm [name=email]').fill("basile@example.invalid");
      fail.add("/api/admin/contacts/save");
      await page.locator("#contactForm [type=submit]").tap();
      await seen("#contactEditorError",simulated);
      assert.equal(await page.locator('#contactForm [name=prenom]').inputValue(),"Basile");
      assert.equal(await page.locator('#contactForm [name=email]').inputValue(),"basile@example.invalid");
      await width("Contact en édition");
      await page.locator("#contactForm [type=submit]").tap();
      await page.locator("#contactEditor").waitFor({state:"hidden"});
      assert.equal(contacts[1].active,0);
    });
    await t.test("Messages : publication, confirmation obligatoire et réessai",async()=>{
      await go("admin-messages.html",".msg");
      await page.locator(".msg details > summary").first().tap();
      await page.locator("[data-publish]").tap();
      await page.locator("#publishTitle").fill("Publication de test");
      await page.locator("#publishRights").check();
      fail.add("/api/messages/publish");
      await page.locator("#publishSubmit").tap();await seen("#publishStatus",simulated);
      assert.equal(await page.locator("#publishTitle").inputValue(),"Publication de test");
      assert(await page.locator("#publishRights").isChecked());await width("Publication en édition");
      await page.locator("#publishSubmit").tap();await seen("#publishStatus","Publication réussie");
      assert.equal(count("/api/messages/publish"),2);
      await page.locator("#publishClose").tap();
    });
    await t.test("Forum : annulation puis confirmation de modération",async()=>{
      await go("admin-forum.html","#posts article");
      const button=page.locator("#posts article button").first();
      await button.tap();await page.locator(".ba-confirm [value=no]").tap();
      assert.equal(count("/api/forum/moderate"),0);
      await button.tap();await page.locator(".ba-confirm [value=yes]").tap();
      await page.locator("#posts article.hidden").waitFor();
      assert.equal(count("/api/forum/moderate"),1);
      // En modération groupée, un premier succès ne doit pas masquer
      // l'échec du second ; la sélection restante permet de reprendre.
      await page.locator("#selectAll").check();
      failForumId="fake-forum-3";
      await page.locator("#hideSelected").tap();await page.locator(".ba-confirm [value=yes]").tap();
      await seen("#status","1 message(s) masqué(s) sur 2");
      assert(await page.locator('[data-post-id="fake-forum-3"]').isChecked());
      assert.equal(await page.locator("#selectedCount").innerText(),"1 sélectionné");
      await page.locator("#hideSelected").tap();await page.locator(".ba-confirm [value=yes]").tap();
      await page.waitForFunction(()=>document.querySelectorAll("#posts article.hidden").length===3);
      assert.equal(count("/api/forum/moderate"),4);
      await width("Forum modéré");
    });
    await t.test("Accueil admin et statistiques : navigation et largeur",async()=>{
      await go("admin.html","#admin:not(.hidden)");
      await seen("#summary","PROCHAIN BALÈTI");
      await page.locator(".ba-bottom button").tap();await page.locator(".ba-more[open]").waitFor();
      await width("Menu Autres");
      await page.locator(".ba-more a[href='admin-videos.html']").tap();await page.locator("#panel-add").waitFor();
      await width("Vidéos");
      await go("admin-suivre.html","#visitsChart");
      await seen("#visitsCurrent",/\d/);
      await width("Statistiques");
    });
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
