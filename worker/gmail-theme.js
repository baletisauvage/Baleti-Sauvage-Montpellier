import { json } from "./http.js";
import { DEFAULT_BACKGROUND } from "./gmail-theme-assets.js";

// The appearance is private administrator data, separate from the public settings query.
const MAX_BACKGROUND = 256 * 1024;
const SITE_URL = "https://baletisauvage.github.io/Baleti-Sauvage-Montpellier/";
// The standard photograph is the optimized, bundled JPEG: no outgoing image fetch.
const failure = (status,message) => Object.assign(new Error(message), {status});
const schema = new WeakMap();
function ready(DB) {
  if (!schema.has(DB)) {
    const p = DB.prepare("CREATE TABLE IF NOT EXISTS gmail_appearance (id INTEGER PRIMARY KEY CHECK(id=1),background TEXT NOT NULL)").run()
      .catch(e=>{schema.delete(DB);throw e;});
    schema.set(DB,p);
  }
  return schema.get(DB);
}
function encode(bytes) {
  let value="";
  for(let i=0;i<bytes.length;i+=32768)value+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(value);
}
function validateJpeg(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 20 || bytes.length > MAX_BACKGROUND ||
    bytes[0]!==255 || bytes[1]!==216 || bytes.at(-2)!==255 || bytes.at(-1)!==217)
    throw failure(400,"Image JPEG invalide (256 Kio maximum).");
  // The client re-encodes images. Validate dimensions before accepting a JPEG.
  for(let p=2;p+4<bytes.length;) {
    if(bytes[p++]!==255)break;
    while(bytes[p]===255)p++;
    const marker=bytes[p++];
    if(marker===0xda || marker===0xd9 || p+2>bytes.length)break;
    const len=bytes[p]*256+bytes[p+1];
    if(len<2 || p+len>bytes.length)break;
    if(marker===0xc0 || marker===0xc1 || marker===0xc2) {
      if(len<8)break;
      const h=bytes[p+3]*256+bytes[p+4], w=bytes[p+5]*256+bytes[p+6];
      if(w>0 && h>0 && w<=1200 && h<=1200)return bytes;
      break;
    }
    p+=len;
  }
  throw failure(400,"Dimensions JPEG invalides (1 200 pixels maximum).");
}
async function boundedImage(request) {
  if(request.headers.get("Content-Type")!=="image/jpeg") throw failure(415,"Image JPEG attendue.");
  const reader=request.body?.getReader();
  if(!reader) throw failure(400,"Image manquante.");
  const parts=[];let total=0;
  try {
    while(true) {
      const {value,done}=await reader.read();if(done)break;
      total+=value.byteLength;
      if(total>MAX_BACKGROUND){await reader.cancel();throw failure(413,"Image trop volumineuse.");}
      parts.push(value);
    }
  } finally {reader.releaseLock();}
  const data=new Uint8Array(total);let at=0;
  for(const part of parts){data.set(part,at);at+=part.byteLength;}
  return validateJpeg(data);
}
async function storedBackground(DB) {
  await ready(DB);
  return (await DB.prepare("SELECT background FROM gmail_appearance WHERE id=1").first())?.background || null;
}
async function gmailTheme(request,env) {
  try {
    if(request.method==="GET")return json({ok:true,background:await storedBackground(env.DB)});
    const reset=new URL(request.url).searchParams.get("reset")==="1";
    const background=reset?null:encode(await boundedImage(request));
    await ready(env.DB);
    if(reset)await env.DB.prepare("DELETE FROM gmail_appearance WHERE id=1").run();
    else await env.DB.prepare("INSERT INTO gmail_appearance(id,background) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET background=excluded.background").bind(background).run();
    return json({ok:true,background});
  }catch(e){return json({ok:false,error:e.status?e.message:"Impossible de charger ou enregistrer le fond."},e.status||500);}
}
async function resolveAppearance(message,env) {
  if(!message.theme||message.theme==="plain")return null; // Exact text, no automatic site link or graphical MIME part.
  if(message.theme==="light")return {background:null,banner:true,light:true};
  if(message.theme==="none")return {background:null,banner:false};
  if(message.theme==="banner")return {background:null,banner:true};
  if(message.theme==="site")return {background:DEFAULT_BACKGROUND,banner:false};
  if(message.theme==="custom")return {background:encode(validateJpeg(new Uint8Array(await message.background.arrayBuffer()))),banner:false};
  const saved=await storedBackground(env.DB);
  if(saved)validateJpeg(Uint8Array.from(atob(saved),c=>c.charCodeAt(0)));
  return {background:saved||DEFAULT_BACKGROUND,banner:false};
}
const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function bodyHtml(body, links) {
  // Linkify only the exact server-generated download URLs, not client HTML or URLs.
  const known=new Map((links||[]).map(l=>[l.url,l.name]));
  return String(body).split(/\r\n|\r|\n/).map(line=>{
    const match=[...known.keys()].find(url=>line.endsWith(" : "+url));
    if(match)return escapeHtml(line.slice(0,-match.length))+'<a href="'+escapeHtml(match)+'" style="color:inherit;text-decoration:underline">'+'Télécharger le fichier</a>';
    return escapeHtml(line);
  }).join("<br>");
}
function htmlMessage(message,ids) {
  // A deliberately simple mail: readable message first, embedded signature images,
  // no automatic site URL, background-image CSS, nested tables or extra signature.
  // Download links explicitly requested by the administrator remain available.
  if(message.appearance.light)return '<!doctype html><html lang="fr"><body style="margin:0;padding:16px;background:#fff;color:#21392e;font:16px/1.6 Arial,sans-serif">'+
    '<div style="overflow-wrap:anywhere">'+bodyHtml(message.body,message.links)+'</div>'+
    '<p style="margin:18px 0 12px"><img src="cid:'+ids.logo+'" width="44" height="44" alt="Balèti Sauvage" style="display:block;width:44px;height:44px"></p>'+
    '<p style="margin:0"><img src="cid:'+ids.banner+'" alt="Les danseurs du Balèti Sauvage" width="500" style="display:block;width:100%;max-width:500px;height:auto"></p></body></html>';
  const bgUrl=message.appearance.background?"cid:"+ids.background:null;
  const bg=!!bgUrl;
  const bgAttr=bg?' background="'+bgUrl+'"':'';
  const outer=bg?"background-image:url('"+bgUrl+"');background-position:center;background-size:cover;background-repeat:no-repeat;":"";
  const panel=bg?"background-color:#263b32;background-color:rgba(10,22,16,0.58);color:#fff;":"background-color:#f8f5eb;color:#21392e;";
  const footer=bg?"background-color:#263b32;background-color:rgba(10,22,16,0.65);color:#fff;":"background-color:transparent;color:#21392e;";
  return '<!doctype html><html lang="fr"><body style="margin:0;padding:0;background:#f0ede3;font-family:Georgia,Times New Roman,serif">'+
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="padding:16px 6px">'+
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:640px;width:100%;border-radius:12px;overflow:hidden"><tr>'+
    '<td'+bgAttr+' bgcolor="'+(bg?'#34463b':'#e9e2d0')+'" style="'+outer+'padding:24px 12px 26px;text-align:center">'+
    '<img src="cid:'+ids.logo+'" width="44" height="44" alt="Balèti Sauvage" style="display:block;margin:0 auto 22px;width:44px;height:44px;border-radius:50%">'+
    (message.appearance.banner?'<img src="cid:'+ids.banner+'" alt="Les danseurs du Balèti Sauvage" width="500" style="display:block;width:84%;max-width:500px;height:auto;margin:0 auto 18px;border-radius:8px">':"")+
    '<table role="presentation" align="center" width="84%" cellspacing="0" cellpadding="0" border="0" style="width:84%;max-width:500px;margin:0 auto"><tr><td bgcolor="'+(bg?'#263b32':'#f8f5eb')+'" style="'+panel+'border:1px solid #e8dfc9;border-radius:10px;text-align:left;padding:24px 20px;font:17px/1.65 Georgia,Times New Roman,serif;overflow-wrap:anywhere;word-break:break-word">'+
    bodyHtml(message.body,message.links)+'</td></tr></table>'+
    '<p style="margin:22px 0 0;padding:0;text-align:center"><a href="'+SITE_URL+'" style="display:inline-block;'+footer+'border-radius:16px;padding:6px 12px;font:14px/1.5 Georgia,Times New Roman,serif;text-decoration:underline">Balèti Sauvage Montpellier</a></p>'+
    '</td></tr></table></td></tr></table></body></html>';
}
export { MAX_BACKGROUND, SITE_URL, gmailTheme, resolveAppearance, htmlMessage };
