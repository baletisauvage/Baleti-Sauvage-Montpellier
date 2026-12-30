const EXPECTED_BUCKET = "baleti-sauvage-gmail-outbox";
const PREFIX = "gmail-outbox/";
const REQUIRED = ["listBuckets","listFiles","readFiles","writeFiles","deleteFiles"];
const rejected = code => Object.assign(new Error("Stockage privé Gmail non confirmé."), {diagnostic:code});
function b2Base(value, kind) {
  const pattern = kind === "api" ? /^https:\/\/api[0-9]+\.backblazeb2\.com$/i : /^https:\/\/f[0-9]+\.backblazeb2\.com$/i;
  if (typeof value !== "string" || !pattern.test(value)) throw rejected("URL_B2");
  return value;
}
export async function privateGmailB2(env) {
  const keyId=env.GMAIL_B2_KEY_ID, key=env.GMAIL_B2_APPLICATION_KEY, bucketId=env.GMAIL_B2_BUCKET_ID;
  if (![keyId,key,bucketId].every(v=>typeof v==="string"&&v.trim()&&v===v.trim())) throw rejected("SECRET");
  let response;
  try {
    response=await fetch("https://api.backblazeb2.com/b2api/v4/b2_authorize_account",{
      headers:{Authorization:"Basic "+btoa(keyId+":"+key)},redirect:"error",signal:AbortSignal.timeout(25000)
    });
  }catch{throw rejected("AUTH_FETCH");}
  if(!response.ok)throw rejected("AUTH_HTTP_"+response.status);
  const data=await response.json().catch(()=>null);
  const storage=data?.apiInfo?.storageApi, allowed=storage?.allowed;
  if(!data?.authorizationToken||!data?.accountId||!allowed)throw rejected("AUTH_FORMAT");
  // Reject broad credentials before querying a bucket, even if the configured ID is valid.
  if(!Array.isArray(allowed.buckets)||allowed.buckets.length!==1||
    allowed.buckets[0]?.id!==bucketId||allowed.buckets[0]?.name!==EXPECTED_BUCKET)
    throw rejected("KEY_SCOPE");
  if(allowed.namePrefix!==PREFIX)throw rejected("KEY_PREFIX");
  if(!Array.isArray(allowed.capabilities)||!REQUIRED.every(x=>allowed.capabilities.includes(x)))
    throw rejected("KEY_CAPABILITIES");
  const api=b2Base(storage.apiUrl,"api"),download=b2Base(storage.downloadUrl,"download"),token=data.authorizationToken;
  try{
    response=await fetch(api+"/b2api/v4/b2_list_buckets",{
      method:"POST",headers:{Authorization:token,"Content-Type":"application/json"},
      body:JSON.stringify({accountId:data.accountId,bucketId}),redirect:"error",signal:AbortSignal.timeout(25000)
    });
  }catch{throw rejected("BUCKET_FETCH");}
  if(!response.ok)throw rejected("BUCKET_HTTP_"+response.status);
  const result=await response.json().catch(()=>null);
  if(!Array.isArray(result?.buckets)||result.buckets.length!==1||
     result.buckets[0].bucketId!==bucketId||result.buckets[0].bucketName!==EXPECTED_BUCKET||
     result.buckets[0].bucketType!=="allPrivate")throw rejected("BUCKET_PRIVATE");
  return {api,download,token,bucketId};
}
