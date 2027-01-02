const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const fs=require("node:fs");
const vm=require("node:vm");
const M=1024*1024;
const base="https://test.invalid", origin="https://baletisauvage.github.io";
const sender="baletisauvage@gmail.com";
const googleSend="https://gmail.googleapis.com/upload/gmail/v1/users/baletisauvage%40gmail.com/messages/send?uploadType=media";
const sha=bytes=>createHash("sha1").update(bytes).digest("hex");
test("Gmail 50 Mio : parcours complet avec B2, Google et D1 simulés",async t=>{
  const db=new DatabaseSync(":memory:");
  db.exec(fs.readFileSync("migrations/0001_gmail_outbox.sql","utf8"));
  class Q {
    constructor(q,args=[]){this.q=q;this.args=args;}
    bind(...args){return new Q(this.q,args);}
    async first(){return db.prepare(this.q).get(...this.args)||null;}
    async all(){return {results:db.prepare(this.q).all(...this.args)};}
    async run(){return {meta:{changes:Number(db.prepare(this.q).run(...this.args).changes)}};}
  }
  const DB={prepare:q=>new Q(q),async batch(qs){db.exec("BEGIN");try{let rs=[];for(const q of qs)rs.push(await q.run());db.exec("COMMIT");return rs;}catch(e){db.exec("ROLLBACK");throw e;}}};
  const env={DB,ADMIN_PASSWORD:"local",GMAIL_PERSONAL_CLIENT_ID:"mock",GMAIL_PERSONAL_CLIENT_SECRET:"mock",GMAIL_PERSONAL_REFRESH_TOKEN:"mock",
    GMAIL_PERSONAL_ACCOUNT_SUB:"mocksub",GMAIL_B2_KEY_ID:"mockkey",GMAIL_B2_APPLICATION_KEY:"mocksecret",GMAIL_B2_BUCKET_ID:"mockbucket",B2_KEY_ID:"legacy",B2_APPLICATION_KEY:"unused",B2_BUCKET_ID:"legacy-bucket"};
  const objects=new Map();
  let calls=[],bucketType="allPrivate",scopeName="baleti-sauvage-gmail-outbox",scopePrefix="gmail-outbox/",uploadURL="https://pod-000-1005-03.backblaze.com/b2api/v3/b2_upload_file/mockbucket/mockpod",badDownloadHeader=false,identity=sender,mail="",cookie="",counter=0,sendForbidden=false,sendLost=false;
  const oldFetch=global.fetch,oldFixed=global.FixedLengthStream;
  global.FixedLengthStream=class {
    constructor(size){
      let n=0;const t=new TransformStream({
        transform(chunk,c){n+=chunk.byteLength;if(n>size)throw Error("overflow");c.enqueue(chunk);},
        flush(){if(n!==size)throw Error("underflow");}
      });this.readable=t.readable;this.writable=t.writable;
    }
  };
  global.fetch=async (url,opt={})=>{
    url=String(url);calls.push(url);
    if(url==="https://oauth2.googleapis.com/token")return Response.json({access_token:"mock",token_type:"Bearer"});
    if(url==="https://openidconnect.googleapis.com/v1/userinfo")
      return Response.json({email:identity,email_verified:true,sub:"mocksub"});
    if(url===googleSend){
      assert.equal(opt.headers["Content-Type"],"message/rfc822");
      mail=await new Response(opt.body).text();
      return sendForbidden?Response.json({}, {status:403}):sendLost?Promise.reject(Error("lost")):Response.json({id:"mockmail"});
    }
    if(url==="https://api.backblazeb2.com/b2api/v4/b2_authorize_account"){
      assert.equal(opt.headers.Authorization,"Basic "+btoa("mockkey:mocksecret"));assert.equal(opt.redirect,"error");
      return Response.json({accountId:"mockaccount",authorizationToken:"mockauth",apiInfo:{storageApi:{apiUrl:"https://api001.backblazeb2.com",downloadUrl:"https://f001.backblazeb2.com",allowed:{buckets:[{id:"mockbucket",name:scopeName}],namePrefix:scopePrefix,capabilities:["listBuckets","listFiles","readFiles","writeFiles","deleteFiles"]}}}});
    }
    if(url.endsWith("b2_list_buckets")){
      assert.deepEqual(JSON.parse(opt.body),{accountId:"mockaccount",bucketId:"mockbucket"});
      return Response.json({buckets:[{bucketId:"mockbucket",bucketName:"baleti-sauvage-gmail-outbox",bucketType}]});
    }
    if(url.endsWith("b2_get_upload_url"))return Response.json({bucketId:"mockbucket",uploadUrl:uploadURL,authorizationToken:"mockupload"});
    if(url==="https://pod-000-1005-03.backblaze.com/b2api/v3/b2_upload_file/mockbucket/mockpod"){
      assert(opt.body instanceof ReadableStream);
      const name=decodeURIComponent(opt.headers["X-Bz-File-Name"]);
      assert.match(name,/^gmail-outbox\//);
      const reader=opt.body.getReader(),digest=createHash("sha1");let count=0;
      try{
        while(true){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;digest.update(value);}
      }finally{reader.releaseLock();}
      const sum=digest.digest("hex");
      assert.equal(sum,opt.headers["X-Bz-Content-Sha1"]);
      const fileId="b2-"+(++counter);
      objects.set(fileId,{name,size:count,sha1:sum});
      return Response.json({fileId,fileName:name,contentLength:count,contentSha1:sum});
    }
    if(url.startsWith("https://f001.backblazeb2.com/b2api/v4/b2_download_file_by_id?")){
      const fileId=new URL(url).searchParams.get("fileId"), obj=objects.get(fileId);
      return obj?new Response(new Uint8Array(obj.size),{headers:{"X-Bz-File-Name":encodeURIComponent(obj.name),"Content-Length":String(obj.size),"X-Bz-Content-Sha1":badDownloadHeader?"incorrect":obj.sha1,"X-Bz-File-Id":fileId}}):new Response(null,{status:404});
    }
    if(url.endsWith("b2_delete_file_version")){
      const x=JSON.parse(opt.body);
      const obj=objects.get(x.fileId);
      assert.equal(obj.name,x.fileName);
      objects.delete(x.fileId);
      return Response.json({ok:true});
    }
    throw Error("Unexpected network " + url);
  };
  const {default:worker}=await import("./worker.js");
  const post=async(path,body,ct,authenticated=true)=>{
    const headers={Origin:origin,...(authenticated&&cookie?{Cookie:cookie}:{}),...(ct?{"Content-Type":ct}:{})};
    return worker.fetch(new Request(base+path,{method:"POST",headers,body}),env);
  };
  const payload=(batch, name, bytes)=>{
    const form=new FormData();form.append("to","dest@example.invalid");form.append("body","Bonjour");
    if(batch)form.append("batch",batch);
    if(name)form.append("attachments",new File([bytes],name));
    return form;
  };
  const bytes=new Uint8Array(50*M);
  const metadata={files:[{name:"video.mp4",size:bytes.length,sha1:sha(bytes)}]};
  const prepare=async(meta=metadata)=>post("/api/admin/gmail/prepare",JSON.stringify(meta),"application/json");
  const uploadPath=p=>"/api/admin/gmail/upload?batch="+p.batch+"&file="+p.files[0].id;
  let p,link,token;
  try {
    await t.test("authentification obligatoire",async()=>{
      calls=[];
      assert.equal((await post("/api/admin/gmail/prepare",JSON.stringify(metadata),"application/json",false)).status,401);
      assert.equal(calls.length,0);
      const r=await post("/api/login",JSON.stringify({password:"local"}),"application/json",false);
      assert.equal(r.status,200);cookie=r.headers.get("set-cookie").split(";")[0];
    });
    await t.test("compte personnel : aucun B2",async()=>{
      identity="other@example.invalid";calls=[];
      assert.equal((await prepare()).status,403);
      assert(!calls.some(u=>u.includes("b2")));
      identity=sender;
    });
    await t.test("bucket public : préparation refusée",async()=>{
      bucketType="allPublic";assert.equal((await prepare()).status,503);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gmail_batches").get().n,0);
      bucketType="allPrivate";
    });
    await t.test("clé de galerie ou préfixe non limité : arrêt avant liste B2",async()=>{
      scopeName="galerie";calls=[];assert.equal((await prepare()).status,503);assert(!calls.some(u=>u.includes("b2_list_buckets")));
      scopeName="baleti-sauvage-gmail-outbox";scopePrefix=null;calls=[];assert.equal((await prepare()).status,503);assert(!calls.some(u=>u.includes("b2_list_buckets")));scopePrefix="gmail-outbox/";
    });
    await t.test("anciens secrets B2 : jamais utilisés en secours",async()=>{
      const k=env.GMAIL_B2_KEY_ID;delete env.GMAIL_B2_KEY_ID;calls=[];
      try{assert.equal((await prepare()).status,503);assert(!calls.some(u=>u.includes("backblaze")));}finally{env.GMAIL_B2_KEY_ID=k;}
    });
    await t.test("plus de 50 Mio et moins de 20 Mio : pas de préparation",async()=>{
      assert.equal((await prepare({files:[{...metadata.files[0],size:50*M+1}]})).status,400);
      assert.equal((await prepare({files:[{...metadata.files[0],size:20*M}]})).status,413);
      assert.equal((await prepare({files:[{...metadata.files[0],size:30*M},{...metadata.files[0],size:21*M}]})).status,413);
    });
    await t.test("20 Mio directs : MIME transmis en flux, sans B2",async()=>{
      calls=[];
      const themed=payload(null,"direct.mp4",bytes.subarray(0,20*M));themed.append("theme","default");
      const r=await post("/api/admin/gmail/send",themed);
      assert.equal(r.status,200);
      assert.match(mail,/Content-Type: multipart\/mixed/);
      assert(mail.length>20*M && mail.length<35*M);
      assert.match(mail,/multipart\/alternative/);assert.match(mail,/multipart\/related/);
      assert.match(mail,/Content-Type: image\/png/);assert.match(mail,/Content-Type: image\/jpeg/);
      assert(!calls.some(u=>u.includes("b2")));
      assert.equal(calls.filter(u=>u===googleSend).length,1);
      mail="";
    });
    await t.test("URL de transfert étrangère : aucun octet transmis",async()=>{
      const r=await prepare();assert.equal(r.status,200);const prepared=await r.json();
      const old=uploadURL;uploadURL="https://pod-000-1005-03.backblaze.com.example.invalid/b2api/v3/b2_upload_file/mockbucket/mockpod";calls=[];
      try{assert.equal((await post(uploadPath(prepared),bytes,"application/octet-stream")).status,503);assert(!calls.includes(uploadURL));assert.equal(objects.size,0);}
      finally{uploadURL=old;}
      db.prepare("UPDATE gmail_batches SET expires_at=? WHERE id=?").run(Date.now()-1000,prepared.batch);
      await worker.scheduled({cron:"17 * * * *"},env);
    });
    await t.test("préparation 50 Mio et transfert en flux : aucune émission Gmail",async()=>{
      calls=[];
      const r=await prepare();assert.equal(r.status,200);p=await r.json();
      assert.equal((await post(uploadPath(p),bytes,"application/octet-stream")).status,200);
      assert.equal(objects.size,1);assert.equal([...objects.values()][0].size,50*M);
      assert.equal(calls.filter(u=>u===googleSend).length,0);
      assert.equal(db.prepare("SELECT token_hash FROM gmail_files WHERE id=?").get(p.files[0].id).token_hash,null);
    });
    await t.test("préparation non partageable avant envoi et compte à nouveau vérifié",async()=>{
      assert.equal((await worker.fetch(new Request(base+"/api/gmail/download?token="+"a".repeat(64)),env)).status,404);
      identity="other@example.invalid";calls=[];
      assert.equal((await post("/api/admin/gmail/send",payload(p.batch))).status,403);
      assert.equal(calls.filter(u=>u===googleSend).length,0);identity=sender;
    });
    await t.test("mail émis du bon compte avec lien B2, et pas de pièce jointe directe",async()=>{
      calls=[];const themed=payload(p.batch);themed.append("theme","light");const r=await post("/api/admin/gmail/send",themed);assert.equal(r.status,200);
      assert.equal(mail.split("\r\n")[0],"From: =?UTF-8?B?"+Buffer.from("Balèti Sauvage Montpellier").toString("base64")+"?= <baletisauvage@gmail.com>");
      assert(!mail.includes("multipart/mixed"));
      const plain=mail.match(/Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--/)[1];
      const body=Buffer.from(plain,"base64").toString("utf8");
      const rich=mail.match(/Content-Type: text\/html; charset=UTF-8\r\nContent-ID: <[a-z0-9@.]+>\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--/)[1];
      const html=Buffer.from(rich,"base64").toString("utf8");assert.match(html,/href="https:\/\/test\.invalid\/api\/gmail\/download\?token=/);
      assert(!body.includes("https://baletisauvage.github.io"));assert(!html.includes("https://baletisauvage.github.io"));
      link=body.match(/https:\/\/test\.invalid\/api\/gmail\/download\?token=[a-f0-9]{64}/)[0];
      token=new URL(link).searchParams.get("token");
      assert.equal(token.length,64);
      const row=db.prepare("SELECT token_hash FROM gmail_files WHERE id=?").get(p.files[0].id);
      assert.equal(row.token_hash,createHash("sha256").update(token).digest("hex"));
      assert(!JSON.stringify(row).includes(token));
      assert.equal(calls.filter(u=>u===googleSend).length,1);
      const expiration=db.prepare("SELECT expires_at FROM gmail_batches WHERE id=?").get(p.batch).expires_at;
      assert(Math.abs(expiration-Date.now()-7*86400000)<10000);
    });
    await t.test("le lien valide permet le téléchargement forcé sans session",async()=>{
      const r=await worker.fetch(new Request(link),env);
      assert.equal(r.status,200);const downloaded=new Uint8Array(await r.arrayBuffer());assert.equal(downloaded.length,50*M);assert.equal(sha(downloaded),sha(bytes));
      assert.match(r.headers.get("content-disposition"),/^attachment/);
      assert.equal(r.headers.get("cache-control"),"no-store");
      assert.equal(r.headers.get("referrer-policy"),"no-referrer");
    });
    await t.test("lien altéré, changement de confidentialité et double envoi bloqués",async()=>{
      assert.equal((await worker.fetch(new Request(base+"/api/gmail/download?token="+"0".repeat(64)),env)).status,404);
      bucketType="allPublic";assert.equal((await worker.fetch(new Request(link),env)).status,503);bucketType="allPrivate";
      badDownloadHeader=true;assert.equal((await worker.fetch(new Request(link),env)).status,503);badDownloadHeader=false;
      calls=[];assert.equal((await post("/api/admin/gmail/send",payload(p.batch))).status,409);
      assert.equal(calls.filter(u=>u===googleSend).length,0);
    });
    await t.test("expiration immédiate du lien puis purge dédiée",async()=>{
      db.prepare("UPDATE gmail_batches SET expires_at=? WHERE id=?").run(Date.now()-1000,p.batch);
      assert.equal((await worker.fetch(new Request(link),env)).status,404);
      await worker.scheduled({cron:"17 * * * *"},env);
      assert.equal(objects.size,0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gmail_files").get().n,0);
    });
    const medium=bytes.subarray(0,21*M);
    const mediumMetadata={files:[{name:"video.mp4",size:medium.length,sha1:sha(medium)}]};
    const stageMedium=async()=>{
      const res=await prepare(mediumMetadata);assert.equal(res.status,200);
      const prep=await res.json();
      assert.equal((await post(uploadPath(prep),medium,"application/octet-stream")).status,200);
      return prep;
    };
    const mailLink=()=>Buffer.from(mail.split("\r\n\r\n")[1],"base64").toString("utf8")
      .match(/https:\/\/test\.invalid\/api\/gmail\/download\?token=[a-f0-9]{64}/)[0];
    await t.test("préparation liée à la session d'origine",async()=>{
      const prep=await (await prepare(mediumMetadata)).json();
      const sessionOne=cookie;
      const second=await post("/api/login",JSON.stringify({password:"local"}),"application/json",false);
      cookie=second.headers.get("set-cookie").split(";")[0];
      calls=[];assert.equal((await post(uploadPath(prep),medium,"application/octet-stream")).status,409);
      assert.equal((await post("/api/admin/gmail/send",payload(prep.batch))).status,409);
      assert.equal(calls.filter(u=>u===googleSend).length,0);
      cookie=sessionOne;
    });
    await t.test("refus Google : les liens sont révoqués",async()=>{
      const prep=await stageMedium();sendForbidden=true;
      const res=await post("/api/admin/gmail/send",payload(prep.batch));
      assert.equal(res.status,503);sendForbidden=false;
      assert.equal((await worker.fetch(new Request(mailLink()),env)).status,404);
      assert.equal(db.prepare("SELECT state FROM gmail_batches WHERE id=?").get(prep.batch).state,"failed");
      await worker.scheduled({cron:"17 * * * *"},env);
    });
    await t.test("envoi incertain : lien conservé mais pas de répétition automatique",async()=>{
      const prep=await stageMedium();sendLost=true;calls=[];
      const plain=payload(prep.batch);plain.append("theme","plain");
      const res=await post("/api/admin/gmail/send",plain);sendLost=false;
      assert.doesNotMatch(mail,/multipart\/alternative|text\/html/);assert(!Buffer.from(mail.split("\r\n\r\n")[1],"base64").toString().includes("baletisauvage.github.io"));
      assert.equal(res.status,502);assert.equal((await res.json()).uncertain,true);
      assert.equal(calls.filter(u=>u===googleSend).length,1);
      assert.equal((await worker.fetch(new Request(mailLink()),env)).status,200);
      calls=[];assert.equal((await post("/api/admin/gmail/send",payload(prep.batch))).status,409);
      assert.equal(calls.filter(u=>u===googleSend).length,0);
    });
    await t.test("transfert incomplet : pas d’e-mail et impossible d’activer",async()=>{
      const prep=await (await prepare()).json();
      // The binary body is shorter; the FixedLengthStream mock rejects it.
      assert.equal((await post(uploadPath(prep),bytes.subarray(0,100),"application/octet-stream")).status,502);
      calls=[];assert.equal((await post("/api/admin/gmail/send",payload(prep.batch))).status,409);
      assert.equal(calls.filter(u=>u===googleSend).length,0);
    });
  }finally{global.fetch=oldFetch;global.FixedLengthStream=oldFixed;db.close();}
});
test("Interface 50 Mio : choix explicite B2 et absence de téléchargement vers un autre service",async()=>{
  const src=fs.readFileSync("admin-gmail.js","utf8"), calls=[];
  const file=new File([new Uint8Array(21*M)],"video.mp4");
  const status={},input={files:[file],value:"video.mp4"},area={value:"Bonjour !"};
  const panel={querySelector(q){return q==="textarea"?area:q==="[data-gmail-status]"?status:input;}};
  const button={dataset:{to:"test@example.invalid"},textContent:"Envoyer",closest:()=>panel};
  const window={baletiConfirm:async()=>assert.fail("Confirmation supplémentaire inattendue"),open:()=>assert.fail()};
  const ctx={window,FormData,URLSearchParams,crypto,Uint8Array,fetch:async(url,opt)=>{
    calls.push(url);
    if(url.endsWith("/prepare")){
      const meta=JSON.parse(opt.body);assert.equal(meta.files[0].size,21*M);assert.match(meta.files[0].sha1,/^[a-f0-9]{40}$/);
      return Response.json({ok:true,batch:"testbatch",files:[{id:"testfile"}]});
    }
    if(url.includes("/upload?")){
      assert.equal(opt.body,file);assert.match(url,/batch=testbatch&file=testfile/);return Response.json({ok:true});
    }
    assert.equal(url,base+"/api/admin/gmail/send");assert.equal(opt.body.get("batch"),"testbatch");assert.equal(opt.body.has("attachments"),false);assert.equal(opt.body.get("theme"),"default");
    return Response.json({ok:true,sender,messageId:"fake"});
  }};
  vm.runInNewContext(src,ctx);
  await window.baletiSendGmail(button,base);
  assert.equal(calls.length,3);assert.match(status.textContent,/Liens privés valables 7 jours/);
});
