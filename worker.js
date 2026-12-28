const API = "https://api.football-data.org/v4";
const ORIGIN = "https://dimasalvin567.github.io";

function json(data, status=200) {
  return new Response(JSON.stringify(data), {status,headers:{
    "content-type":"application/json; charset=utf-8",
    "access-control-allow-origin":ORIGIN,
    "access-control-allow-methods":"GET, OPTIONS",
    "access-control-allow-headers":"Content-Type",
    "cache-control":"public, max-age=60"
  }});
}
async function api(path,env,cacheSeconds=1800) {
  const cache=caches.default;
  const key=new Request("https://football-intelligence-cache.invalid/fd/"+path);
  const cached=await cache.match(key);
  if(cached)return cached.json();
  const response=await fetch(API+path,{headers:{"X-Auth-Token":env.FOOTBALL_DATA_TOKEN}});
  if(!response.ok){
    if(response.status===429)throw new Error("Batas 10 permintaan per menit Football-Data.org tercapai. Tunggu sebentar.");
    if(response.status===403)throw new Error("Kompetisi ini tidak termasuk cakupan paket gratis Football-Data.org.");
    throw new Error("Football-Data.org merespons HTTP "+response.status);
  }
  const body=await response.json();
  await cache.put(key,new Response(JSON.stringify(body),{headers:{"content-type":"application/json","cache-control":"public, max-age="+cacheSeconds}}));
  return body;
}
function avg(a){return a.length?a.reduce((s,n)=>s+n,0)/a.length:null}
function poisson(k,l){let f=1;for(let i=2;i<=k;i++)f*=i;return Math.exp(-l)*Math.pow(l,k)/f}
function pct(n){return Number((n*100).toFixed(1))}
function marketLabel(p){return p>=60?"lebih kuat":p>=50?"sedikit unggul":"belum dominan"}
function calculateMarkets(hg,ag){
  const hp=Array.from({length:16},(_,i)=>poisson(i,hg));
  const ap=Array.from({length:16},(_,i)=>poisson(i,ag));
  let home=0,draw=0,away=0,bttsYes=0;
  const totals=Array(16).fill(0),diff=Array(31).fill(0);
  const scores=[];
  for(let i=0;i<16;i++)for(let j=0;j<16;j++){
    const p=hp[i]*ap[j],d=i-j,t=i+j;
    if(i>j)home+=p;else if(i===j)draw+=p;else away+=p;
    if(i>0&&j>0)bttsYes+=p;
    if(t<totals.length)totals[t]+=p;
    diff[d+15]+=p;
    scores.push({home:i,away:j,probability:pct(p)});
  }
  const overUnder=[1.5,2.5,3.5].map(line=>{
    const over=totals.reduce((s,p,g)=>s+(g>line?p:0),0);
    return {line,over:pct(over),under:pct(1-over)};
  });
  // Asian handicap home side: positive line adds goals to home; integer lines include push.
  const handicaps=[-1.5,-1,-0.5,0,0.5,1,1.5].map(line=>{
    let win=0,push=0,lose=0;
    for(let d=-15;d<=15;d++){
      const p=diff[d+15],adjusted=d+line;
      if(adjusted>0)win+=p;else if(Math.abs(adjusted)<1e-9)push+=p;else lose+=p;
    }
    return {homeLine:line,awayLine:-line,homeWin:pct(win),push:pct(push),homeLose:pct(lose)};
  });
  scores.sort((a,b)=>b.probability-a.probability);
  const topScores=scores.slice(0,5).map(x=>({score:x.home+"-"+x.away,probability:x.probability}));
  return {oneXtwo:{home:pct(home),draw:pct(draw),away:pct(away)},
    btts:{yes:pct(bttsYes),no:pct(1-bttsYes)},overUnder,handicaps,topScores,
    expectedTotal:Number((hg+ag).toFixed(2)),
    expectedGoalDiff:Number((hg-ag).toFixed(2))};
}
export default {
 async fetch(request,env){
  if(request.method==="OPTIONS")return json({});
  if(request.method!=="GET")return json({error:"Method not allowed"},405);
  if(!env.FOOTBALL_DATA_TOKEN)return json({error:"Token Football-Data.org belum dipasang sebagai secret FOOTBALL_DATA_TOKEN."},503);
  const url=new URL(request.url);
  try{
   if(url.pathname==="/"||url.pathname==="/health")return json({ok:true,service:"Football Intelligence API",provider:"Football-Data.org",endpoints:["/fixtures?date=YYYY-MM-DD","/analysis?fixture=ID"]});
   if(url.pathname==="/fixtures"){
    const date=url.searchParams.get("date");
    if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date))return json({error:"Parameter date wajib berformat YYYY-MM-DD."},400);
    const data=await api("/matches?date="+encodeURIComponent(date),env,1800);
    const fixtures=(data.matches||[]).map(m=>({id:m.id,date:m.utcDate,status:m.status,league:m.competition?.name||"Kompetisi",country:m.area?.name||"",competition:m.competition?.code||"",season:m.season?.startDate?.slice(0,4)||String(new Date(m.utcDate).getUTCFullYear()),home:{id:m.homeTeam?.id,name:m.homeTeam?.name||m.homeTeam?.shortName},away:{id:m.awayTeam?.id,name:m.awayTeam?.name||m.awayTeam?.shortName}}));
    return json({fixtures,count:fixtures.length,provider:"Football-Data.org"});
   }
   if(url.pathname==="/analysis"){
    const fixture=url.searchParams.get("fixture");
    if(!/^\d+$/.test(fixture||""))return json({error:"ID pertandingan tidak valid."},400);
    const match=await api("/matches/"+fixture,env,3600);
    const competition=match.competition?.code;
    const season=String(match.season?.startDate||match.utcDate||"").slice(0,4);
    const homeId=match.homeTeam?.id,awayId=match.awayTeam?.id;
    if(!competition||!/^[A-Z0-9]{2,5}$/.test(competition)||!/^\d{4}$/.test(season)||!homeId||!awayId)
      return json({error:"Metadata pertandingan tidak lengkap dari penyedia data. Pilih pertandingan liga lain."},422);
    const data=await api("/competitions/"+competition+"/matches?season="+season+"&status=FINISHED",env,3600);
    const all=(data.matches||[]).filter(m=>m.status==="FINISHED"&&m.score?.fullTime?.home!==null&&m.score?.fullTime?.away!==null);
    const homeGames=all.filter(m=>m.homeTeam?.id===homeId).sort((a,b)=>new Date(b.utcDate)-new Date(a.utcDate)).slice(0,10);
    const awayGames=all.filter(m=>m.awayTeam?.id===awayId).sort((a,b)=>new Date(b.utcDate)-new Date(a.utcDate)).slice(0,10);
    if(homeGames.length<3||awayGames.length<3)return json({error:"Sampel belum cukup: minimal 3 pertandingan kandang untuk tim kandang dan 3 pertandingan tandang untuk tim tandang. Data saat ini: "+homeGames.length+" dan "+awayGames.length+"."},422);
    const recentForTeam=(teamId)=>all.filter(m=>m.homeTeam?.id===teamId||m.awayTeam?.id===teamId)
      .sort((a,b)=>new Date(b.utcDate)-new Date(a.utcDate)).slice(0,5).map(m=>{
        const isHome=m.homeTeam?.id===teamId;
        const gf=m.score.fullTime[isHome?"home":"away"];
        const ga=m.score.fullTime[isHome?"away":"home"];
        return {date:m.utcDate,opponent:isHome?(m.awayTeam?.name||"Lawan"):(m.homeTeam?.name||"Lawan"),
          venue:isHome?"Kandang":"Tandang",goalsFor:gf,goalsAgainst:ga,result:gf>ga?"W":gf===ga?"D":"L"};
      });
    const homeRecent=recentForTeam(homeId),awayRecent=recentForTeam(awayId);
    const h2h=all.filter(m=>(m.homeTeam?.id===homeId&&m.awayTeam?.id===awayId)||(m.homeTeam?.id===awayId&&m.awayTeam?.id===homeId))
      .sort((a,b)=>new Date(b.utcDate)-new Date(a.utcDate)).slice(0,5).map(m=>({
        date:m.utcDate,home:m.homeTeam?.name||"Kandang",away:m.awayTeam?.name||"Tandang",
        score:m.score.fullTime.home+"-"+m.score.fullTime.away,
        result:m.homeTeam?.id===homeId
          ?(m.score.fullTime.home>m.score.fullTime.away?"Tim kandang menang":m.score.fullTime.home===m.score.fullTime.away?"Seri":"Tim tandang menang")
          :(m.score.fullTime.away>m.score.fullTime.home?"Tim kandang menang":m.score.fullTime.home===m.score.fullTime.away?"Seri":"Tim tandang menang")
      }));
    const homeScored=avg(homeGames.map(m=>m.score.fullTime.home));
    const homeConceded=avg(homeGames.map(m=>m.score.fullTime.away));
    const awayScored=avg(awayGames.map(m=>m.score.fullTime.away));
    const awayConceded=avg(awayGames.map(m=>m.score.fullTime.home));
    const hg=Number(Math.max(0.2,Math.min(4.5,(homeScored+awayConceded)/2)).toFixed(2));
    const ag=Number(Math.max(0.2,Math.min(4.5,(awayScored+homeConceded)/2)).toFixed(2));
    const markets=calculateMarkets(hg,ag);
    const homeName=match.homeTeam?.name||"Tim kandang",awayName=match.awayTeam?.name||"Tim tandang";
    const one=markets.oneXtwo;
    const winner=one.home>=one.draw&&one.home>=one.away?homeName:one.away>=one.draw?awayName:"Hasil seri";
    const bestOU=markets.overUnder.reduce((best,x)=>Math.abs(x.over-50)<Math.abs(best.over-50)?x:best,markets.overUnder[0]);
    const rationale=[
      homeName+" mencetak rata-rata "+homeScored.toFixed(2)+" gol dan kebobolan "+homeConceded.toFixed(2)+" gol pada "+homeGames.length+" laga kandang terakhir yang tersedia.",
      awayName+" mencetak rata-rata "+awayScored.toFixed(2)+" gol dan kebobolan "+awayConceded.toFixed(2)+" gol pada "+awayGames.length+" laga tandang terakhir yang tersedia.",
      "Estimasi gol model: "+homeName+" "+hg.toFixed(2)+" — "+awayName+" "+ag.toFixed(2)+"."
    ];
    return json({fixture:{id:fixture,home:homeName,away:awayName,competition:match.competition?.name||competition,date:match.utcDate},
      prediction:{winner,goalsHome:hg,goalsAway:ag,oneXtwo:markets.oneXtwo,btts:markets.btts,overUnder:markets.overUnder,handicaps:markets.handicaps,topScores:markets.topScores,expectedTotal:markets.expectedTotal,expectedGoalDiff:markets.expectedGoalDiff,
        headline:"Hasil 1X2 dengan probabilitas tertinggi: "+winner+". Pasar total gol yang paling dekat ke 50:50 adalah garis "+bestOU.line+".",
        rationale},
      form:{home:homeRecent,away:awayRecent},
      headToHead:{matches:h2h,count:h2h.length,scope:"Hanya pertemuan yang ditemukan di kompetisi dan musim data yang sama."},
      availability:{injuries:"Tidak tersedia dari Football-Data.org pada integrasi ini.",suspensions:"Tidak tersedia dari Football-Data.org pada integrasi ini.",confirmedLineups:"Tidak tersedia atau belum diumumkan oleh sumber data."},
      sample:{homeMatches:homeGames.length,awayMatches:awayGames.length,homeRecent:homeRecent.length,awayRecent:awayRecent.length,window:"maksimal 10 laga kandang/tandang dan 5 laga terbaru dalam kompetisi/musim yang sama"},
      basis:"Model Poisson independen memakai rata-rata gol cetak/kebobolan pada venue yang sama. Form 5 laga dan H2H ditampilkan sebagai konteks, belum menjadi penyesuaian matematis model. H2H dibatasi data kompetisi/musim ini. Cedera, skorsing, susunan pemain, xG optik, jadwal padat, dan kekuatan lawan secara eksplisit belum tersedia. Probabilitas adalah estimasi model, bukan kepastian."});
   }
   return json({error:"Endpoint tidak tersedia."},404);
  }catch(error){return json({error:error.message||"Gagal mengambil data."},502)}
 }
};