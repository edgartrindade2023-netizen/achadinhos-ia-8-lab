const ENDPOINT = 'https://open-api.affiliate.shopee.com.br/graphql';
const ORIGIN = 'https://edgartrindade2023-netizen.github.io';
const QUERY = `query ProductOfferV2($keyword: String, $sortType: Int, $page: Int, $limit: Int) {
  productOfferV2(keyword: $keyword, sortType: $sortType, page: $page, limit: $limit) {
    nodes { itemId shopId productName shopName priceMin priceMax commissionRate sales imageUrl offerLink }
    pageInfo { hasNextPage }
  }
}`;
const sorts = { relevance: 1, sales: 2, commission: 5 };
const enc = new TextEncoder();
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
    if(path!=='/api/v1/offers') return reply({error:'Rota inexistente.'},404);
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
      if(!input||typeof input.keyword!=='string'||input.keyword.trim().length<2||input.keyword.length>100||!Object.hasOwn(sorts,input.sort)||!Number.isInteger(input.page)||input.page<1||input.page>10) return reply({error:'Consulta inválida.'},400);
      const payload=JSON.stringify({query:QUERY,variables:{keyword:input.keyword.trim(),sortType:sorts[input.sort],page:input.page,limit:20}});
      const timestamp=String(Math.floor(Date.now()/1000)),appId=env.SHOPEE_APP_ID.trim();
      if(!/^\d+$/.test(appId)) return reply({error:'AppID inválido na configuração.'},503);
      const signature=await sha256(appId+timestamp+payload+env.SHOPEE_SECRET);
      const result=await fetch(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json','Authorization':`SHA256 Credential=${appId}, Timestamp=${timestamp}, Signature=${signature}`},body:payload});
      if(!result.ok) return reply({error:'Shopee indisponível ou recusou a consulta.'},502);
      const data=await result.json(), resultSet=data?.data?.productOfferV2;
      if(data?.errors?.length||!Array.isArray(resultSet?.nodes)) return reply({error:'Shopee recusou a consulta. Confira o acesso e a documentação da API.'},502);
      const products=resultSet.nodes.slice(0,20).map(normalize).filter(Boolean);
      return reply({products,hasNextPage:input.page<10&&resultSet.pageInfo?.hasNextPage===true,source:'Shopee',queriedAt:new Date().toISOString()});
    }catch { return reply({error:'Não foi possível consultar a Shopee agora.'},502); }
  }
};
