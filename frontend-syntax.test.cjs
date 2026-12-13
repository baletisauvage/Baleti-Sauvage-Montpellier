const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const files = execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
let checked=0;
function check(source,mode,label){
  try {execFileSync(process.execPath,['--input-type='+mode,'--check'],{input:source,stdio:['pipe','pipe','pipe']});checked++;}
  catch(e){throw Error(label+': '+e.stderr);}
}
for(const file of files){
  if(file.endsWith('.js')||file.endsWith('.cjs')){
    check(fs.readFileSync(file,'utf8'),file.endsWith('.cjs')?'commonjs':'module',file);
  }else if(file.endsWith('.html')){
    const html=fs.readFileSync(file,'utf8');
    let index=0;
    for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
      index++;
      if(/\bsrc\s*=/i.test(m[1]))continue;
      const type=m[1].match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
      if(type&&!['module','text/javascript','application/javascript'].includes(type))continue;
      check(m[2],type==='module'?'module':'commonjs',file+' script '+index);
    }
  }
}
assert.ok(checked>0);
console.log('PASS syntax: '+checked+' scripts');
