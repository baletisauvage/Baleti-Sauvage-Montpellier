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
  console.log('OK: external fetch denied by default; explicit simulation works');
})().catch(e => { console.error(e); process.exitCode = 1; });
