const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const api = "https://baleti-test.invalid";

function setup(overrides = {}) {
  const ctx = vm.createContext({window: {}, ...overrides});
  vm.runInContext(read("admin-common.js"), ctx);
  vm.runInContext(read("admin-gmail.js"), ctx);
  return ctx;
}

test("Échappement partagé : caractères HTML, accents, valeurs vides et nombres", () => {
  const {baletiEscape: esc} = setup().window;
  assert.equal(esc('<a href="x">&\'é</a>'), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;é&lt;/a&gt;");
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(0), "0");
  assert.equal(esc(false), "false");
  assert.equal(esc("Balèti Sauvage"), "Balèti Sauvage");
});

test("Tri partagé : trois types de galeries, dates héritées et tableau d'origine préservé", () => {
  const {baletiChronoAdmin: chrono} = setup().window;
  for (const key of ["datePhoto", "dateVideo", "datePapier"]) {
    const rows = [
      {id: "empty"},
      {id: "old", [key]: "2023-12-01"},
      {id: "recent", date_media: "2025-01-03"},
      {id: "added", ajouteLe: "2024-06-02 12:00:00"},
      {id: "publication", published_at: "2024-11-28 16:00:00"}
    ];
    const result = Array.from(chrono(rows,key), item => item.id);
    assert.deepEqual(result, ["recent","publication","added","old","empty"]);
    assert.deepEqual(rows.map(item=>item.id), ["empty","old","recent","added","publication"]);
  }
});

test("Correspondance : détection des coordonnées et rendu sécurisé des boutons", () => {
  const {baletiReplyCoords: coords,baletiReplyBox: box} = setup().window;
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(coords("  Tests@Example.invalid ")), {email:"tests@example.invalid",phone:"",local:""});
  assert.deepEqual(plain(coords("06 00 00 00 00")), {email:"",phone:"+33600000000",local:"0600000000"});
  assert.deepEqual(plain(coords("0033 6 00 00 00 00")), {email:"",phone:"+33600000000",local:"0600000000"});
  assert.deepEqual(plain(coords("invalide")), {email:"",phone:"",local:""});
  assert.equal(box("Test","",""),"");
  assert.match(box("Test","","","<p>Informations</p>"),/<p>Informations<\/p>/);
  const html = box('<img src=x onerror=alert(1)>','a"b@example.invalid','+33600000000');
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert(!html.includes("<img src=x onerror="));
  assert.equal((html.match(/<img\b/g)||[]).length,2);
  assert.match(html,/data-gmail-preview-banner hidden/);
  assert.match(html,/assets\/icon-180\.png/);
  assert.match(html,/data-to="a&quot;b@example.invalid"/);
  assert.match(html,/50 Mio/);
  assert.match(html,/baletisauvage@gmail\.com/);
  assert.match(html,/data-channel="gmail"/);
  assert.match(html,/data-channel="sms"/);
  assert.match(html,/data-channel="whatsapp"/);
  assert(!box("Test","","+33600000000").includes("data-gmail-attachments"));
});

test("Correspondance : Gmail, SMS, WhatsApp et portée locale des événements", async () => {
  const calls = [], status = {textContent:""}, area = {value:"Bonjour & à bientôt"};
  const panel = {querySelector:selector => selector==="textarea"?area:status};
  const button = (channel,to) => ({dataset:{channel,to},closest:()=>panel});
  const gmail=button("gmail","test@example.invalid"),sms=button("sms","+33600000000"),wa=button("whatsapp","+33600000000");
  const document = {querySelectorAll: selector => {assert.equal(selector,"[data-channel]");return [gmail,sms,wa];}};
  const ctx=setup({document,location:{href:""},navigator:{userAgent:"iPhone"}});
  ctx.window.open=(...args)=>calls.push(["open",...args]);
  ctx.window.baletiSendGmail=async (...args)=>calls.push(["gmail",...args]);
  ctx.window.baletiWireReplies(api);
  await gmail.onclick();
  assert.deepEqual(calls.shift(),["gmail",gmail,api]);
  await sms.onclick();
  assert.equal(ctx.location.href,"sms:+33600000000&body="+encodeURIComponent(area.value));
  ctx.navigator.userAgent="Android";
  await sms.onclick();
  assert.equal(ctx.location.href,"sms:+33600000000?body="+encodeURIComponent(area.value));
  await wa.onclick();
  assert.deepEqual(calls.shift(),["open","https://wa.me/33600000000?text="+encodeURIComponent(area.value),"_blank","noopener,noreferrer"]);
  const isolated=button("gmail","local@example.invalid");
  const old=gmail.onclick;
  ctx.window.baletiWireReplies(api,{querySelectorAll:()=>[isolated]});
  assert.equal(gmail.onclick,old);
  await isolated.onclick();
  assert.deepEqual(calls.shift(),["gmail",isolated,api]);
  delete ctx.window.baletiSendGmail;
  await isolated.onclick();
  assert.match(status.textContent,/Envoi Gmail indisponible/);
});

test("Téléchargement partagé : lien privé, cookie, cache et restauration du bouton", async () => {
  const actions=[], alerts=[], button={textContent:"Télécharger", disabled:false};
  const anchor={click(){actions.push("click");},remove(){actions.push("remove");}};
  const ctx=setup({
    document:{createElement:tag=>{assert.equal(tag,"a");return anchor;},body:{append:node=>assert.equal(node,anchor)}},
    URL:{createObjectURL:blob=>{assert.equal(blob,"fichier");return "blob:local";},revokeObjectURL:url=>actions.push(url)},
    setTimeout:(callback,delay)=>{assert.equal(delay,60000);callback();},
    alert:message=>alerts.push(message),
    fetch:async (url,options)=>{
      assert.equal(button.disabled,true);
      assert.equal(url,api+"/api/published/admin/file?id="+encodeURIComponent("id/?"));
      assert.equal(options.credentials,"include");
      assert.equal(options.cache,"no-store");
      return {ok:true,blob:async()=>"fichier"};
    }
  });
  await ctx.window.baletiDownloadPublished(api,{id:"id/?",original_name:"a/b\\document.pdf"},button);
  assert.equal(anchor.download,"a_b_document.pdf");
  assert.deepEqual(actions,["click","remove","blob:local"]);
  assert.deepEqual(alerts,[]);
  assert.equal(button.disabled,false);
  assert.equal(button.textContent,"Télécharger");
  ctx.fetch=async()=>({ok:false,status:401});
  await ctx.window.baletiDownloadPublished(api,{id:"id"},button);
  assert.match(alerts[0],/401/);
  assert.equal(button.disabled,false);
  assert.equal(button.textContent,"Télécharger");
  assert.deepEqual(actions,["click","remove","blob:local"]);
});

test("Les onze pages chargent les ressources communes versionnées et les scripts sont valides", () => {
  const pages=fs.readdirSync(__dirname).filter(n=>/^admin(?:-.+)?\.html$/.test(n));
  assert.equal(pages.length,11);
  for (const file of pages) {
    const html=read(file);
    assert.equal(html.split('href="admin-common.css?v=phase6-4"').length-1,1,file);
    assert.equal(html.split('src="admin-common.js?v=phase6-4"').length-1,1,file);
    assert(!html.includes("admin-subpage-badges.css"),file);
    assert(!html.includes('id="ba-badge-style"'),file);
    for(const s of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
      if(!/\bsrc\s*=|type\s*=\s*["']module/i.test(s[1]))new vm.Script(s[2],{filename:file});
    }
    if(["admin-contacts.html","admin-messages.html"].includes(file)){
      assert(html.includes('src="admin-gmail.js?v=mail-plain-20270102"'),file);
      assert(!html.includes(".reply-panel {"),file);
    }
  }
  const css=read("admin-common.css");
  assert.equal(css.split(".reply-panel {").length-1,1);
  assert.equal([...css.matchAll(/^\s*\.ba-nav-badge \{/gm)].length,1);
});
