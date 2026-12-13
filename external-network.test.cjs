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
  console.log('OK: external fetch denied by default; explicit simulation works');
})().catch(e => { console.error(e); process.exitCode = 1; });
