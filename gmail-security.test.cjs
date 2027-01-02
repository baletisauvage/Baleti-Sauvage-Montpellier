const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const vm = require("node:vm");
const SENDER = "baletisauvage@gmail.com";
const ORIGIN = "https://baletisauvage.github.io";
const env = { GMAIL_PERSONAL_CLIENT_ID: "fake-client", GMAIL_PERSONAL_CLIENT_SECRET: "fake-secret", GMAIL_PERSONAL_REFRESH_TOKEN: "fake-refresh", GMAIL_PERSONAL_ACCOUNT_SUB: "fake-subject" };
const goodIdentity = { email: SENDER, email_verified: true, sub: "fake-subject" };
const base = "https://local.invalid";
function message(extra) {
  const form = new FormData();
  form.set("to", "test+mail@example.invalid");
  form.set("body", "Bonjour, Balèti !\nMerci.");
  if (extra) extra(form);
  return new Request(base + "/api/admin/gmail/send", { method:"POST", headers:{ Origin: ORIGIN }, body:form });
}
let calls = [];
let mode = "ok";
let identity = goodIdentity;
let rawMime = "";
const mock = async (url, opts) => {
  calls.push([String(url), opts]);
  if (url === "https://oauth2.googleapis.com/token") {
    assert.equal(opts.body.get("grant_type"), "refresh_token");
    assert.equal(opts.body.get("refresh_token"), "fake-refresh");
    return mode === "expired" ? Response.json({}, {status:400}) : Response.json({access_token:"fake-token",token_type:"Bearer"});
  }
  if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
    assert.equal(opts.headers.Authorization, "Bearer fake-token");
    if (mode === "identity-down") throw Error("network");
    return Response.json(identity);
  }
  assert.equal(url, "https://gmail.googleapis.com/upload/gmail/v1/users/baletisauvage%40gmail.com/messages/send?uploadType=media");
  assert.equal(opts.headers.Authorization, "Bearer fake-token");
  assert.equal(opts.redirect, "error");
  assert.equal(opts.headers["Content-Type"],"message/rfc822");
  rawMime = await new Response(opts.body).text();
  if (mode === "timeout") throw Error("network");
  if (mode === "send-denied") return Response.json({}, {status:403});
  return Response.json({id:"test-message"});
};
const sendCalls = () => calls.filter(([u]) => u.includes("messages/send")).length;

test("Gmail sécurisé — serveur et garde d’accès", async t => {
  const { gmailStatus, gmailSend } = await import("./worker/gmail.js");
  const originalFetch = global.fetch;
  global.fetch = mock;
  try {
    await t.test("aucun secret : aucun appel Google", async () => {
      calls = [];
      assert.equal((await gmailSend(message(), {})).status, 503);
      assert.equal(calls.length, 0);
    });
    await t.test("anciens secrets Gmail seuls : pas de secours", async () => {
      calls=[];
      assert.equal((await gmailSend(message(),{GMAIL_CLIENT_ID:"old",GMAIL_CLIENT_SECRET:"old",GMAIL_REFRESH_TOKEN:"old",GMAIL_ACCOUNT_SUB:"old"})).status,503);
      assert.equal(calls.length,0);
    });
    for (const [label, changed] of [
      ["compte personnel", {email:"other@example.invalid"}],
      ["e-mail non vérifié", {email_verified:false}],
      ["identité immuable différente", {sub:"another"}],
      ["claim de vérification non booléen", {email_verified:"true"}],
    ]) await t.test("blocage : " + label, async () => {
      calls = []; identity = {...goodIdentity,...changed};
      assert.equal((await gmailSend(message(),env)).status,403);
      assert.equal(sendCalls(),0);
    });
    identity = goodIdentity;
    await t.test("autorisation expirée", async () => {
      mode="expired"; calls=[];
      assert.equal((await gmailSend(message(),env)).status,503);
      assert.equal(sendCalls(),0); mode="ok";
    });
    await t.test("identité inaccessible", async () => {
      mode="identity-down"; calls=[];
      assert.equal((await gmailSend(message(),env)).status,503);
      assert.equal(sendCalls(),0); mode="ok";
    });
    await t.test("statut authentifié sans envoyer", async () => {
      calls=[];
      const res = await gmailStatus(env);
      assert.equal(res.status,200);
      assert.equal((await res.json()).sender,SENDER);
      assert.equal(sendCalls(),0);
    });
    await t.test("envoi du bon compte avec pièce jointe", async () => {
      calls=[];
      const res = await gmailSend(message(f=>f.append("attachments",new File(["contenu"],"pièce.txt"))),env);
      assert.equal(res.status,200); assert.equal((await res.json()).sender,SENDER);
      assert.equal(sendCalls(),1);
      assert.equal(rawMime.split("\r\n")[0],"From: =?UTF-8?B?"+Buffer.from("Balèti Sauvage Montpellier").toString("base64")+"?= <baletisauvage@gmail.com>");
      assert.equal(rawMime.split("\r\n")[1],"To: test+mail@example.invalid");
      const date=rawMime.match(/^Date: (.+)\r$/m)?.[1];assert(date?.endsWith("+0000"));assert(Math.abs(Date.parse(date)-Date.now())<10000);
      assert.match(rawMime,/Content-Type: multipart\/mixed/);
      assert.match(rawMime,/filename\*=UTF-8''pi%C3%A8ce.txt/);
      assert.match(rawMime,/Y29udGVudQ==/);
      assert.match(rawMime,new RegExp(Buffer.from("Bonjour, Balèti !\r\nMerci.").toString("base64")));
    });
    for (const [label, change, status] of [
      ["From fourni par le client", f=>f.set("from","other@example.invalid"),400],
      ["destinataire injecté", f=>f.set("to","abc@example.invalid\r\nBcc: other@example.invalid"),400],
      ["plusieurs destinataires", f=>f.set("to","a@b.fr,c@d.fr"),400],
      ["destinataire dupliqué", f=>f.append("to","another@example.invalid"),400],
      ["message vide", f=>f.set("body"," "),400],
      ["plus de 5 pièces jointes", f=>{for(let i=0;i<6;i++)f.append("attachments",new File(["a"],i+".txt"))},413],
      ["fichier supérieur à 20 Mio", f=>f.append("attachments",new File([new Uint8Array(20*1024*1024+1)],"grand.bin")),413],
    ]) await t.test("refus : "+label, async () => {
      calls=[];
      assert.equal((await gmailSend(message(change),env)).status,status);
      assert.equal(calls.length,0);
    });
    await t.test("refus du format et de la taille annoncée", async () => {
      calls=[];
      const invalid = new Request(base,{method:"POST",body:"x"});
      assert.equal((await gmailSend(invalid,env)).status,415);
      const oversized = new Request(base,{method:"POST",headers:{"Content-Type":"multipart/form-data; boundary=x","Content-Length":"999999999"},body:"x"});
      assert.equal((await gmailSend(oversized,env)).status,413);
      assert.equal(calls.length,0);
    });
    await t.test("refus Google : jamais de compte de secours", async () => {
      mode="send-denied"; calls=[];
      assert.equal((await gmailSend(message(),env)).status,503); assert.equal(sendCalls(),1);
      mode="ok";
    });
    await t.test("réponse perdue : pas de nouvelle tentative automatique", async () => {
      mode="timeout"; calls=[];
      const res = await gmailSend(message(),env);
      assert.equal(res.status,502); assert.equal((await res.json()).uncertain,true);
      assert.equal(sendCalls(),1); mode="ok";
    });
    const sql = new DatabaseSync(":memory:");
    class Q {
      constructor(q,args=[]) {this.q=q;this.args=args;}
      bind(...args){return new Q(this.q,args);}
      async first(){return sql.prepare(this.q).get(...this.args)||null;}
      async all(){return {results:sql.prepare(this.q).all(...this.args)};}
      async run(){return {meta:{changes:Number(sql.prepare(this.q).run(...this.args).changes)}};}
    }
    const DB={prepare:q=>new Q(q),async batch(qs){sql.exec("BEGIN");try{let rs=[];for(const q of qs)rs.push(await q.run());sql.exec("COMMIT");return rs;}catch(e){sql.exec("ROLLBACK");throw e;}}};
    const fullEnv={...env,DB,ADMIN_PASSWORD:"fake-local-password"};
    const { default: worker }=await import("./worker.js");
    await t.test("Worker : visiteur anonyme / origine interdite",async()=>{
      calls=[];
      assert.equal((await worker.fetch(message(), fullEnv)).status,401);
      const bad=new Request(base+"/api/admin/gmail/send",{method:"POST",headers:{Origin:"https://other.invalid"},body:"test"});
      assert.equal((await worker.fetch(bad,fullEnv)).status,403);
      assert.equal((await worker.fetch(new Request(base+"/api/admin/gmail/status"),fullEnv)).status,401);
      assert.equal(calls.length,0);
    });
    await t.test("Worker : session valide, envoi autorisé et invalidation après logout",async()=>{
      const login=await worker.fetch(new Request(base+"/api/login",{method:"POST",headers:{Origin:ORIGIN,"Content-Type":"application/json"},body:JSON.stringify({password:fullEnv.ADMIN_PASSWORD})}),fullEnv);
      assert.equal(login.status,200);
      const Cookie=login.headers.get("set-cookie").split(";")[0];
      calls=[];
      const req=message();req.headers.set("Cookie",Cookie);
      assert.equal((await worker.fetch(req,fullEnv)).status,200);
      assert.equal(sendCalls(),1);
      const logout=await worker.fetch(new Request(base+"/api/logout",{method:"POST",headers:{Origin:ORIGIN,Cookie}}),fullEnv);
      assert.equal(logout.status,200);
      const after=message();after.headers.set("Cookie",Cookie);
      calls=[];assert.equal((await worker.fetch(after,fullEnv)).status,401);assert.equal(calls.length,0);
    });
    sql.close();
  } finally { global.fetch = originalFetch; }
});
test("Interface : envoi en un clic, données d'envoi et absence de basculement", async t => {
  const src=fs.readFileSync("admin-gmail.js","utf8");
  const make=()=>{
    const status={textContent:""}, input={files:[new File(["x"],"test.txt")],value:"test.txt"}, area={value:"Bonjour !"};
    const panel={querySelector(q){return q==="textarea"?area:q==="[data-gmail-status]"?status:input;}};
    const button={dataset:{to:"test@example.invalid"},textContent:"Envoyer",closest:()=>panel};
    const window={baletiConfirm:async ()=>assert.fail("Confirmation supplémentaire inattendue"),open:()=>assert.fail("Gmail ouvert")};
    const ctx={window,FormData,fetch:async()=>assert.fail("Requête inattendue")};
    vm.runInNewContext(src,ctx);
    return {window,ctx,status,input,area,button};
  };
  await t.test("message vide : aucun envoi",async()=>{const x=make();x.area.value=" ";await x.window.baletiSendGmail(x.button,base);assert.match(x.status.textContent,/Écris une réponse/);});
  await t.test("envoi explicite",async()=>{
    const x=make();
    x.ctx.fetch=async (url,opts)=>{
      assert.equal(url,base+"/api/admin/gmail/send");
      assert.equal(opts.credentials,"include");
      assert.equal(opts.body.get("to"),"test@example.invalid");
      assert.equal(opts.body.get("body"),"Bonjour !");
      assert.equal(opts.body.getAll("attachments").length,1);
      assert.equal(opts.body.has("from"),false);
      assert.equal(opts.body.get("theme"),"default");
      return Response.json({ok:true,sender:SENDER,messageId:"fake-message"});
    };
    await x.window.baletiSendGmail(x.button,base);
    assert.match(x.status.textContent,/Mail envoyé depuis baletisauvage@gmail.com/);
    assert.equal(x.input.value,"");assert.equal(x.area.value,"Bonjour !");
  });
  await t.test("échec réseau : message non effacé",async()=>{
    const x=make();x.ctx.fetch=async()=>{throw Error("offline");};
    await x.window.baletiSendGmail(x.button,base);
    assert.match(x.status.textContent,/Envoi non confirmé/);
    assert.equal(x.input.value,"test.txt");assert.equal(x.area.value,"Bonjour !");
  });
});

test("Compatibilité Workers : refus des redirections OAuth et B2", () => {
  const config = JSON.parse(fs.readFileSync(require("node:path").join(__dirname, "wrangler.jsonc"), "utf8"));
  assert.equal(config.compatibility_date, "2026-10-02");
  assert.ok(config.compatibility_flags.includes("fetch_redirect_error"),
    "Le runtime doit supporter redirect:error pour bloquer les redirections avec secrets.");
  for (const name of ["gmail.js", "gmail-files.js"]) {
    const src = fs.readFileSync(require("node:path").join(__dirname, "worker", name), "utf8");
    assert.match(src, /redirect:\s*"error"/);
  }
});
