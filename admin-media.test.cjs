const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
(async()=>{
for(const page of ['admin-photos.html','admin-videos.html','admin-papiers.html']){
 const html=fs.readFileSync(page,'utf8');
 const sort=html.match(/      function chronoAdmin\([\s\S]*?\n      \}/)[0];
 const download=html.match(/        async function downloadPublished\([\s\S]*?\n        \}/)[0];
 let requests=[], alerts=[], revoked=[], clicks=0, status=200;
 const button={textContent:'Télécharger',disabled:false};
 const anchor={click(){clicks++},remove(){}};
 const ctx=vm.createContext({api:'https://example.invalid',encodeURIComponent,fetch:async(url,options)=>{requests.push({url,credentials:options.credentials});assert.equal(button.disabled,true);return {ok:status===200,status,blob:async()=>({})}},URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:u=>revoked.push(u)},document:{createElement:()=>anchor,body:{append(){}}},setTimeout:(fn,ms)=>{assert.equal(ms,60000);fn()},alert:m=>alerts.push(m)});
 vm.runInContext(sort+'\n'+download,ctx);
 const sameDay=[{id:1,date:'2026-01-01'},{id:2,date:'2026-01-01T00:00:00'}];
 assert.equal(Array.from(ctx.chronoAdmin(sameDay,'date'),x=>x.id).join(','),'1,2');
 const {chronologicalMedia}=require('./worker/media.js');
 const workerItems=sameDay.map(x=>({...x}));
 assert.equal(chronologicalMedia(workerItems,'date'),workerItems);
 assert.equal(workerItems.map(x=>x.id).join(','),'1,2');
 const items=[{id:1,date:'2025-01-01'},{id:2,date_media:'2026-02-01'},{id:3,ajouteLe:'2025-05-01'},{id:4}];
 assert.equal(Array.from(ctx.chronoAdmin(items,'date'),x=>x.id).join(','),'2,3,1,4');
 assert.equal(items.map(x=>x.id).join(','),'1,2,3,4');
 await ctx.downloadPublished({id:'a/b',original_name:'a/b.pdf'},button);
 assert.equal(requests[0].url,'https://example.invalid/api/published/file?id=a%2Fb');
 assert.equal(requests[0].credentials,'include');
 assert.equal(anchor.download,'a_b.pdf');
 assert.equal(clicks,1);assert.deepEqual(revoked,['blob:test']);
 assert.equal(button.disabled,false);assert.equal(button.textContent,'Télécharger');
 status=403;await ctx.downloadPublished({id:'x'},button);
 assert.equal(clicks,1);assert.match(alerts[0],/403/);
 assert.equal(button.disabled,false);assert.equal(button.textContent,'Télécharger');
 console.log('PASS media helpers: '+page);
}
})().catch(e=>{console.error(e);process.exitCode=1});
