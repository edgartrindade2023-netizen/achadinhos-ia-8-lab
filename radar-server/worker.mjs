const ENDPOINT = 'https://open-api.affiliate.shopee.com.br/graphql';
const ORIGIN = 'https://edgartrindade2023-netizen.github.io';
const QUERY = `query ProductOfferV2($keyword: String, $sortType: Int, $page: Int, $limit: Int) {
  productOfferV2(keyword: $keyword, sortType: $sortType, page: $page, limit: $limit) {
    nodes { itemId shopId productName shopName priceMin priceMax commissionRate sales imageUrl offerLink }
    pageInfo { hasNextPage }
  }
}`;

const LIST_FEEDS = 'query { listItemFeeds { feeds { datafeedId totalCount } } }';
const SAMPLE_FEED = 'query FeedSample($id: String!) { getItemFeedData(datafeedId: $id, offset: 0, limit: 5) { rows { columns } } }';
async function feedQuery(env, query, variables={}) {
  const payload=JSON.stringify({query,variables});
  const appId=env.SHOPEE_APP_ID.trim(), timestamp=String(Math.floor(Date.now()/1000));
  if(!/^\d+$/.test(appId)) return {error:'AppID inválido na configuração.'};
  const signature=await sha256(appId+timestamp+payload+env.SHOPEE_SECRET);
  const res=await fetch(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','Authorization':`SHA256 Credential=${appId}, Timestamp=${timestamp}, Signature=${signature}`},body:payload});
  if(!res.ok)return {error:'Shopee recusou o catálogo (HTTP '+res.status+').'};
  const data=await res.json();
  if(data?.errors?.length||!data?.data)return {error:'Shopee recusou o catálogo. Código: '+shopeeDiagnostic(data)+'.'};
  return {data:data.data};
}
function catalogSchema(rows) {
  const fields=new Map();let sampled=0;
  for(const row of rows.slice(0,5)){
    let parsed;try{parsed=JSON.parse(row.columns)}catch{continue}
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))continue;
    sampled++;
    for(const [key,value] of Object.entries(parsed).slice(0,150)){
      if(!/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(key))continue;
      if(!fields.has(key)&&fields.size>=100)continue;
      let kind=value===null?'nulo':Array.isArray(value)?'lista':typeof value==='object'?'objeto':typeof value==='string'?'texto':typeof value==='number'?'número':typeof value==='boolean'?'booleano':'outro';
      let count=0;
      if(/image|photo|picture|foto|gallery|media|thumbnail|img/i.test(key)){
        let vals=Array.isArray(value)?value:typeof value==='string'?value.split(/[|,;\s]+/):[];
        if(typeof value==='string'&&value.trim().startsWith('[')){try{const arr=JSON.parse(value);if(Array.isArray(arr))vals=arr}catch{}}
        const urls=new Set(vals.slice(0,50).filter(v=>typeof v==='string').map(v=>allowedURL(v,true)).filter(Boolean));
        count=urls.size;
      }
      const prev=fields.get(key);
      fields.set(key,{field:key,type:prev&&prev.type!==kind?'variável':kind,maxImageUrls:Math.max(prev?.maxImageUrls||0,count)});
    }
  }
  return {sampled,fields:[...fields.values()].sort((a,b)=>a.field.localeCompare(b.field))};
}
async function probeFeed(env, reply) {
  const first=await feedQuery(env,LIST_FEEDS);
  if(first.error)return reply({error:first.error},502);
  const feeds=first.data?.listItemFeeds?.feeds;
  if(!Array.isArray(feeds))return reply({error:'Lista de catálogos não reconhecida.'},502);
  const feed=feeds.find(f=>typeof f?.datafeedId==='string'&&f.datafeedId.length>0&&f.datafeedId.length<=200&&Number(f.totalCount)>0);
  if(!feed)return reply({source:'Shopee',catalogs:feeds.length,sampled:0,fields:[]});
  await new Promise(resolve=>setTimeout(resolve,3000));
  if(!(await env.RADAR_LIMIT.limit({key:'radar-global'})).success)return reply({error:'Limite temporário. Aguarde um minuto.'},429);
  const second=await feedQuery(env,SAMPLE_FEED,{id:feed.datafeedId});
  if(second.error)return reply({error:second.error},502);
  const rows=second.data?.getItemFeedData?.rows;
  if(!Array.isArray(rows))return reply({error:'Dados do catálogo não reconhecidos.'},502);
  return reply({source:'Shopee',catalogs:feeds.length,...catalogSchema(rows)});
}


// Gallery lookup uses only the documented read-only product feed operations.
// Never substitute a similar product; require matching item AND shop IDs.
const GALLERY_PAGE_SIZE=100;
const GALLERY_FEED='query GalleryFeed($id: String!, $offset: Int) { getItemFeedData(datafeedId: $id, offset: $offset, limit: 100) { rows { columns } pageInfo { hasMore } } }';
function decimalId(v){
 if(typeof v==='number'&&!Number.isSafeInteger(v))return null;
 if(typeof v!=='number'&&typeof v!=='string')return null;
 return /^[1-9][0-9]{0,19}$/.test(String(v))?String(v):null;
}
function productIds(link,allowOrigin=true){
 try{
  const u=new URL(link);
  if(u.protocol!=='https:'||u.username||u.password||u.port)return null;
  if(allowOrigin&&allowedURL(link)&&u.pathname==='/an_redir'&&u.searchParams.has('origin_link'))return productIds(u.searchParams.get('origin_link'),false);
  if(!['shopee.com.br','www.shopee.com.br','shopee.com','www.shopee.com'].includes(u.hostname))return null;
  const match=u.pathname.match(/\/product\/([1-9]\d{0,19})\/([1-9]\d{0,19})\/?$/)||u.pathname.match(/-i\.([1-9]\d{0,19})\.([1-9]\d{0,19})\/?$/);
  return match?{shopId:match[1],itemId:match[2]}:null;
 }catch{return null}
}
function feedPhotos(row){
 const photos=new Set();
 for(const [key,value] of Object.entries(row)){
  if(!/^image_link(?:_\d+)?$/i.test(key))continue;
  let vals=Array.isArray(value)?value:typeof value==='string'?[value]:[];
  if(typeof value==='string'&&value.trim().startsWith('[')){try{const a=JSON.parse(value);if(Array.isArray(a))vals=a}catch{}}
  for(const v of vals.slice(0,20)){
   if(typeof v!=='string')continue;
   const url=allowedURL(v,true);if(url)photos.add(url);
  }
 }
 return [...photos].slice(0,8);
}
async function galleryCatalogs(env,reply){
 const r=await feedQuery(env,LIST_FEEDS);
 if(r.error)return reply({error:r.error},502);
 const feeds=r.data?.listItemFeeds?.feeds;
 if(!Array.isArray(feeds))return reply({error:'Lista de catálogos não reconhecida.'},502);
 const catalogs=feeds.filter(f=>typeof f?.datafeedId==='string'&&f.datafeedId.length>0&&f.datafeedId.length<=200&&Number.isSafeInteger(Number(f.totalCount))&&Number(f.totalCount)>0).slice(0,12).map(f=>({id:f.datafeedId,total:Math.min(Number(f.totalCount),1000000)}));
 return reply({source:'Shopee',catalogs,limited:feeds.length>catalogs.length||feeds.some(f=>Number(f.totalCount)>1000000),pageSize:GALLERY_PAGE_SIZE});
}
async function galleryPage(env,reply,input){
 const shop=decimalId(input.shopId),item=decimalId(input.itemId);
 if(!shop||!item||typeof input.catalogId!=='string'||!input.catalogId.length||input.catalogId.length>200||!Number.isInteger(input.offset)||input.offset<0||input.offset>=1000000||input.offset%GALLERY_PAGE_SIZE!==0)return reply({error:'Consulta de galeria inválida.'},400);
 const r=await feedQuery(env,GALLERY_FEED,{id:input.catalogId,offset:input.offset});
 if(r.error)return reply({error:r.error},502);
 const result=r.data?.getItemFeedData;
 if(!Array.isArray(result?.rows))return reply({error:'Dados do catálogo não reconhecidos.'},502);
 const images=new Set();let examined=0,matched=0,unverified=0;
 for(const entry of result.rows.slice(0,GALLERY_PAGE_SIZE)){
  let row;try{row=JSON.parse(entry.columns)}catch{continue}
  if(!row||typeof row!=='object'||Array.isArray(row))continue;
  examined++;
  if(decimalId(row.itemid)!==item)continue;
  const ids=productIds(row.product_link);
  if(!ids||ids.itemId!==item||ids.shopId!==shop){unverified++;continue}
  matched++;
  for(const u of feedPhotos(row))images.add(u);
 }
 return reply({source:'Shopee',id:shop+':'+item,images:[...images].slice(0,8),examined,matched,unverified,hasMore:result.pageInfo?.hasMore===true&&input.offset+GALLERY_PAGE_SIZE<1000000});
}


// Catalogue-first discovery: return only items with multiple distinct allowed
// image URLs and consistent product/shop identity. No unverified affiliate price.
async function discoverGallery(env,reply,input){
 if(!input||typeof input.catalogId!=='string'||!input.catalogId.length||input.catalogId.length>200||!Number.isInteger(input.offset)||input.offset<0||input.offset>=1000000||input.offset%GALLERY_PAGE_SIZE!==0)return reply({error:'Consulta de catálogo inválida.'},400);
 const r=await feedQuery(env,GALLERY_FEED,{id:input.catalogId,offset:input.offset});
 if(r.error)return reply({error:r.error},502);
 const result=r.data?.getItemFeedData;
 if(!Array.isArray(result?.rows))return reply({error:'Dados do catálogo não reconhecidos.'},502);
 const candidates=new Map();let examined=0,multi=0,unverified=0;
 for(const entry of result.rows.slice(0,GALLERY_PAGE_SIZE)){
  let row;try{row=JSON.parse(entry.columns)}catch{continue}
  if(!row||typeof row!=='object'||Array.isArray(row))continue;
  examined++;
  const images=feedPhotos(row);
  if(images.length<2)continue;
  multi++;
  const ids=productIds(row.product_link);
  const item=decimalId(row.itemid);
  if(!ids||!item||ids.itemId!==item){unverified++;continue}
  if(typeof row.title!=='string'||!row.title.trim())continue;
  const id=ids.shopId+':'+item;
  if(!candidates.has(id))candidates.set(id,{id,name:row.title.slice(0,300),productLink:allowedURL(row.product_link),images});
 }
 // Bound rendered results, but keep the page scan statistics explicit.
 return reply({source:'Shopee',examined,multi,unverified,candidates:[...candidates.values()].slice(0,12),omitted:Math.max(0,candidates.size-12),hasMore:result.pageInfo?.hasMore===true&&input.offset+GALLERY_PAGE_SIZE<1000000});
}
async function verifyGalleryOffer(env,reply,input){
 const shop=decimalId(input?.shopId),item=decimalId(input?.itemId);
 if(!shop||!item||BigInt(shop)>9223372036854775807n||BigInt(item)>9223372036854775807n)return reply({error:'Identificador inválido.'},400);
 // IDs are strictly decimal integers; no arbitrary caller-supplied GraphQL.
 const query=`query { productOfferV2(shopId: ${shop}, itemId: ${item}, page: 1, limit: 10) { nodes { itemId shopId productName shopName priceMin priceMax commissionRate sales imageUrl offerLink } } }`;
 const r=await feedQuery(env,query);
 if(r.error)return reply({error:r.error},502);
 const nodes=r.data?.productOfferV2?.nodes;
 if(!Array.isArray(nodes))return reply({error:'Oferta não reconhecida.'},502);
 const exact=nodes.filter(n=>decimalId(n.itemId)===item&&decimalId(n.shopId)===shop).map(normalize).find(p=>p?.offerLink);
 return reply({source:'Shopee',id:shop+':'+item,product:exact||null});
}

const sorts = { relevance: 1, sales: 2, commission: 5 };
const enc = new TextEncoder();
// Report only bounded error codes; never disclose raw upstream messages,
// credential values, request signatures, or vendor responses.
function shopeeDiagnostic(data) {
  const safeNames = new Set(['UNAUTHENTICATED','FORBIDDEN','GRAPHQL_VALIDATION_FAILED','BAD_USER_INPUT','INTERNAL_SERVER_ERROR','RATE_LIMITED','TOO_MANY_REQUESTS']);
  const codes = new Set();
  for (const err of Array.isArray(data?.errors) ? data.errors.slice(0, 5) : []) {
    for (const candidate of [err?.extensions?.code, err?.code, err?.extensions?.errorCode]) {
      if (typeof candidate !== 'number' && typeof candidate !== 'string') continue;
      const code = String(candidate);
      if (/^[0-9]{1,6}$/.test(code) || safeNames.has(code)) codes.add(code);
    }
  }
  if (codes.size) return [...codes].slice(0, 3).join(', ');
  return Array.isArray(data?.errors) && data.errors.length ? 'GRAPHQL-SEM-CODIGO' : 'RESPOSTA-INESPERADA';
}
async function sha256(s) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function tokenOK(given, expected) {
  if (!expected || expected.length < 32 || !given || given.length > 512) return false;
  const [a,b] = await Promise.all([sha256(given),sha256(expected)]);
  let diff=0; for(let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
function allowedURL(s, image=false) {
  try {
    const u=new URL(s), h=u.hostname;
    const domains=image?['shopee.com.br','shopee.com','susercontent.com','shopeemobile.com','shopeeusercontent.com']:['shopee.com.br','shopee.com','shope.ee'];
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&domains.some(d=>h===d||h.endsWith('.'+d))?u.href:null;
  } catch { return null; }
}
function num(v,max=Number.MAX_SAFE_INTEGER) {
  if((typeof v!=='string'&&typeof v!=='number')||String(v).trim()==='') return null;
  const n=Number(v); return Number.isFinite(n)&&n>=0&&n<=max?n:null;
}
function normalize(n) {
  if(!n||!n.productName||!n.itemId||!n.shopId) return null;
  const rate=num(n.commissionRate,1), sales=num(n.sales);
  return {id:String(n.shopId)+':'+String(n.itemId),name:String(n.productName).slice(0,300),
    shop:String(n.shopName||'').slice(0,150),priceMin:num(n.priceMin),priceMax:num(n.priceMax),
    commissionPercent:rate===null?null:Math.round(rate*10000)/100,
    sales:Number.isInteger(sales)?sales:null,imageUrl:allowedURL(n.imageUrl,true),offerLink:allowedURL(n.offerLink)};
}
function response(body,status=200,origin=ORIGIN) {
  return new Response(JSON.stringify(body),{status,headers:{
    'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Headers':'Authorization, Content-Type',
    'Access-Control-Allow-Methods':'POST, OPTIONS'}});
}
export default {
  async fetch(req,env) {
    let allowedOrigin=ORIGIN;
    if(env.RADAR_ALLOWED_ORIGIN){
      try{const u=new URL(env.RADAR_ALLOWED_ORIGIN);if(u.protocol!=='https:'||u.origin!==env.RADAR_ALLOWED_ORIGIN)throw Error();allowedOrigin=u.origin}
      catch{return response({error:'Origem do LAB inválida na configuração.'},503);}
    }
    const reply=(body,status=200)=>response(body,status,allowedOrigin);
    if(req.headers.get('Origin')!==allowedOrigin) return reply({error:'Origem não autorizada.'},403);
    const path=new URL(req.url).pathname;
    if(!['/api/v1/offers','/api/v1/feed-diagnostic','/api/v1/gallery-catalogs','/api/v1/gallery-page','/api/v1/gallery-discovery','/api/v1/gallery-offer'].includes(path)) return reply({error:'Rota inexistente.'},404);
    if(req.method==='OPTIONS') return new Response(null,{status:204,headers:reply({}).headers});
    if(req.method!=='POST') return reply({error:'Método inválido.'},405);
    if(!env.SHOPEE_APP_ID||!env.SHOPEE_SECRET||!env.RADAR_ACCESS_TOKEN||!env.RADAR_LIMIT) return reply({error:'Servidor aguardando configuração.'},503);
    if(!await tokenOK((req.headers.get('Authorization')||'').replace(/^Bearer /,''),env.RADAR_ACCESS_TOKEN)) return reply({error:'Senha do Radar inválida.'},401);
    try {
      if(!(await env.RADAR_LIMIT.limit({key:'radar-global'})).success) return reply({error:'Limite temporário. Aguarde um minuto.'},429);
      if(!req.headers.get('Content-Type')?.startsWith('application/json')) return reply({error:'Formato inválido.'},415);
      const reader=req.body?.getReader(); if(!reader) return reply({error:'Corpo obrigatório.'},400);
      let size=0;const chunks=[];for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2048){await reader.cancel();return reply({error:'Consulta muito grande.'},413)}chunks.push(value);}
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      let input;try{input=JSON.parse(new TextDecoder().decode(bytes));}catch{return reply({error:'JSON inválido.'},400);}
      if(path==='/api/v1/gallery-catalogs'){if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).length!==0)return reply({error:'Consulta inválida.'},400);return await galleryCatalogs(env,reply);}
      if(path==='/api/v1/gallery-discovery')return await discoverGallery(env,reply,input);
      if(path==='/api/v1/gallery-offer')return await verifyGalleryOffer(env,reply,input);
      if(path==='/api/v1/gallery-page'){if(!input||typeof input!=='object'||Array.isArray(input))return reply({error:'Consulta inválida.'},400);return await galleryPage(env,reply,input);}
      if(path==='/api/v1/feed-diagnostic'){if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).length!==0)return reply({error:'Diagnóstico inválido.'},400);return await probeFeed(env,reply);}
      if(!input||typeof input.keyword!=='string'||input.keyword.trim().length<2||input.keyword.length>100||!Object.hasOwn(sorts,input.sort)||!Number.isInteger(input.page)||input.page<1||input.page>10) return reply({error:'Consulta inválida.'},400);
      const payload=JSON.stringify({query:QUERY,variables:{keyword:input.keyword.trim(),sortType:sorts[input.sort],page:input.page,limit:20}});
      const timestamp=String(Math.floor(Date.now()/1000)),appId=env.SHOPEE_APP_ID.trim();
      if(!/^\d+$/.test(appId)) return reply({error:'AppID inválido na configuração.'},503);
      const signature=await sha256(appId+timestamp+payload+env.SHOPEE_SECRET);
      const result=await fetch(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json','Authorization':`SHA256 Credential=${appId}, Timestamp=${timestamp}, Signature=${signature}`},body:payload});
      if(!result.ok) return reply({error:'Shopee recusou a consulta (HTTP '+result.status+').'},502);
      let data;
      try { data=await result.json(); } catch { return reply({error:'Shopee retornou resposta inválida (JSON).'},502); }
      const resultSet=data?.data?.productOfferV2;
      if(data?.errors?.length||!Array.isArray(resultSet?.nodes)) return reply({error:'Shopee recusou a consulta. Código de diagnóstico: '+shopeeDiagnostic(data)+'.'},502);
      const products=resultSet.nodes.slice(0,20).map(normalize).filter(Boolean);
      return reply({products,hasNextPage:input.page<10&&resultSet.pageInfo?.hasNextPage===true,source:'Shopee',queriedAt:new Date().toISOString()});
    }catch { return reply({error:'Não foi possível consultar a Shopee agora.'},502); }
  }
};
