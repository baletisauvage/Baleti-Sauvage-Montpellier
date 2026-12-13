'use strict';
const assert = require('node:assert/strict');
const calls = [];
const routes = new Map();
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const method = String(init.method || input.method || 'GET').toUpperCase();
  const key = method + ' ' + url.href;
  calls.push(key);
  if (!routes.has(key)) throw new Error('External network blocked: ' + key);
  return routes.get(key)();
};
(async () => {
  for (const [url, method] of [
    ['https://api.github.com/repos/example/example/contents/file', 'DELETE'],
    ['https://api.backblazeb2.com/b2api/v3/b2_authorize_account', 'GET'],
    ['https://example.invalid/b2api/v3/b2_delete_file_version', 'POST'],
    ['https://api.resend.com/emails', 'POST']
  ]) await assert.rejects(fetch(url, {method}), /External network blocked/);
  const url = 'https://api.resend.com/emails';
  routes.set('POST ' + url, () => new Response(JSON.stringify({id:'simulated'})));
  assert.equal((await (await fetch(url,{method:'POST'})).json()).id,'simulated');
  assert.equal(calls.length,5);
  const {gh} = require('./worker/github.js');
  const env = {GITHUB_TOKEN:'fake-test-token'};
  const target = 'https://api.github.com/repos/baletisauvage/Baleti-Sauvage-Montpellier/contents/test-fixture.json';
  await assert.rejects(gh(env,'test-fixture.json','DELETE',{branch:'main',sha:'fake'}), /External network blocked/);
  assert.equal(calls.at(-1),'DELETE '+target);
  routes.set('GET '+target,()=>new Response(JSON.stringify({sha:'fake',content:'W10='})));
  assert.equal((await gh(env,'test-fixture.json')).sha,'fake');
  await assert.rejects(gh({},'test-fixture.json'), /GITHUB_TOKEN/);
  console.log('OK: real GitHub helper tested without network');
  const {v71B2Auth,v71GalleryDelete,v71GalleryPut} = require('./worker/storage.js');
  const b2 = {B2_KEY_ID:'fake',B2_APPLICATION_KEY:'fake',B2_BUCKET_ID:'test-bucket'};
  const auth = 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account';
  await assert.rejects(v71B2Auth(b2), /External network blocked/);
  const response = value => new Response(JSON.stringify(value));
  routes.set('GET '+auth,()=>response({apiUrl:'https://example.invalid',authorizationToken:'fake',allowed:{bucketId:'wrong'}}));
  await assert.rejects(v71B2Auth(b2), /bucket mismatch/);
  routes.set('GET '+auth,()=>response({apiUrl:'https://example.invalid',authorizationToken:'fake',allowed:{bucketId:'test-bucket'}}));
  assert.equal((await v71B2Auth(b2)).api,'https://example.invalid');
  let row = {b2_file_id:'fake-id',b2_file_name:'media/photos/test.jpg'};
  let writes = 0;
  b2.DB = {prepare(sql){return {bind(){return this},async first(){return row},async run(){writes++;return {meta:{changes:1}}}}}};
  await assert.rejects(v71GalleryDelete(b2,'photos','test.jpg'), /External network blocked/);
  assert.equal(writes,0);
  row.b2_file_name='media/photos/other.jpg';
  const before = calls.length;
  await assert.rejects(v71GalleryDelete(b2,'photos','test.jpg'), /Chemin B2 invalide/);
  assert.equal(calls.length,before);
  await assert.rejects(v71GalleryPut(b2,'photos','test.jpg',new Uint8Array([1]),'image/jpeg'), /Fichier déjà présent/);
  assert.equal(writes,0);
  row.b2_file_name='media/photos/test.jpg';
  routes.set('POST https://example.invalid/b2api/v3/b2_delete_file_version',()=>response({fileId:'fake-id'}));
  await v71GalleryDelete(b2,'photos','test.jpg');
  assert.equal(writes,1);
  console.log('OK: real B2 authorization and gallery deletion tested with simulated network');
  row = null;
  const bytes = new Uint8Array([255,216,255,217]);
  const upload = 'https://example.invalid/upload';
  routes.set('POST https://example.invalid/b2api/v3/b2_get_upload_url',()=>response({uploadUrl:upload,authorizationToken:'fake-upload'}));
  await assert.rejects(v71GalleryPut(b2,'photos','test.jpg',bytes,'image/jpeg'), /External network blocked/);
  assert.equal(writes,1);
  routes.set('POST '+upload,()=>response({fileId:'fake-id',fileName:'media/photos/wrong.jpg'}));
  await assert.rejects(v71GalleryPut(b2,'photos','test.jpg',bytes,'image/jpeg'), /Réponse B2 invalide/);
  assert.equal(writes,1);
  routes.set('POST '+upload,()=>response({fileId:'fake-id',fileName:'media/photos/test.jpg'}));
  assert.equal(await v71GalleryPut(b2,'photos','test.jpg',bytes,'image/jpeg'),'media:photos:test.jpg');
  assert.equal(writes,2);
  console.log('OK: actual B2 upload rejects blocked and mismatched responses before indexing');
  console.log('OK: external fetch denied by default; explicit simulation works');
})().catch(e => { console.error(e); process.exitCode = 1; });
