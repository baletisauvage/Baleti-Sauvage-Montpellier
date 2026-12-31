const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the actual public page's event selection, card and map together.
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const start = html.indexOf('      function nextDate(mode,');
const end = html.indexOf('      let leafletPromise', start);
assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);
const NOW = Date.parse('2026-12-31T12:00:00Z');
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return NOW; }
}
const usual = {mode:'sun', usualPlace:'Peyrou', usualLat:'43.612345', usualLng:'3.872345'};
const next = {event_date:'2027-01-03'};
function render(settings = usual, overrides = []) {
  let pin = null, centre = null, card = {innerHTML:''};
  const context = {
    Date:FixedDate,
    STATE:{settings,overrides},
    FALLBACK:[43.6108225,3.8766489],
    esc:s=>String(s),
    $:()=>card,
    map:{setView(p){centre=Array.from(p);}}, marker:null,
    L:{marker(p){pin=Array.from(p); return {addTo(){return this;},bindPopup(){return this;},remove(){pin=null;}};}}
  };
  vm.runInNewContext(source+'\ndraw();',context);
  const href = card.innerHTML.match(/class="event-place-directions" href="([^"]+)"/)?.[1];
  return {pin,centre,query:href?new URL(href).searchParams.get('query'):null,html:card.innerHTML};
}
function exact(result, coords) {
  assert.deepEqual(result.pin, coords);
  assert.deepEqual(result.centre, coords);
  assert.equal(result.query, coords.join(','));
}
test('programme habituel : lien et repère GPS identiques',()=>exact(render(),[43.612345,3.872345]));
test('lieu exceptionnel : priorité aux coordonnées modifiées',()=>exact(render(usual,[{...next,place:'Autre lieu',lat:43.62,lng:3.88}]),[43.62,3.88]));
test('même nom, nouvelle position : le lien suit le repère modifié',()=>exact(render(usual,[{...next,lat:43.62,lng:3.88}]),[43.62,3.88]));
test('modification horaire sans coordonnées : conserve le GPS habituel',()=>exact(render(usual,[{...next,time:'15:00'}]),[43.612345,3.872345]));
test('coordonnées partielles ou invalides : ne jamais mélanger deux positions',()=>{
  for(const coords of [{lat:43.62},{lat:999,lng:3.88},{lat:'',lng:3.88},{lat:0,lng:0}]) exact(render(usual,[{...next,...coords}]),[43.612345,3.872345]);
});
test('lieu exceptionnel sans GPS : recherche du nom sans faux repère',()=>{
  const r=render(usual,[{...next,place:'Autre lieu'}]);
  assert.equal(r.query,'Autre lieu');assert.equal(r.pin,null);
});
test('programme sans GPS valide : recherche du nom sans faux repère',()=>{
  for(const settings of [{...usual,usualLat:null,usualLng:null},{...usual,usualLat:'',usualLng:' '},{...usual,usualLat:'bad',usualLng:3.88}]) {
    const r=render(settings);assert.equal(r.query,'Peyrou');assert.equal(r.pin,null);
  }
});
test('balèti annulé : aucun lien de navigation',()=>{
  const r=render(usual,[{...next,cancelled:1,lat:43.62,lng:3.88}]);
  assert.equal(r.query,null);assert.match(r.html,/Balèti annulé/);
});
