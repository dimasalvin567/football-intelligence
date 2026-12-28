const API = "https://api.football-data.org/v4";
const ORIGIN = "https://dimasalvin567.github.io";

function json(data, status=200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": ORIGIN,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "Content-Type",
      "cache-control": "public, max-age=60"
    }
  });
}

async function api(path, env, cacheSeconds=1800) {
  const cache = caches.default;
  const key = new Request("https://football-intelligence-cache.invalid/fd/" + path);
  const cached = await cache.match(key);
  if (cached) return cached.json();
  const response = await fetch(API + path, {
    headers: { "X-Auth-Token": env.FOOTBALL_DATA_TOKEN }
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error("Batas 10 permintaan per menit Football-Data.org tercapai. Tunggu sebentar.");
    if (response.status === 403) throw new Error("Kompetisi ini tidak termasuk cakupan paket gratis Football-Data.org.");
    throw new Error("Football-Data.org merespons HTTP " + response.status);
  }
  const body = await response.json();
  const stored = new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=" + cacheSeconds }
  });
  await cache.put(key, stored);
  return body;
}

function avg(values) {
  return values.length ? values.reduce((a,b)=>a+b,0)/values.length : null;
}
function poisson(k, lambda) {
  let f=1; for(let i=2;i<=k;i++) f*=i;
  return Math.exp(-lambda)*Math.pow(lambda,k)/f;
}
function percent(n) { return (n*100).toFixed(1)+"%"; }

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return json({});
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    if (!env.FOOTBALL_DATA_TOKEN) return json({ error: "Token Football-Data.org belum dipasang sebagai secret FOOTBALL_DATA_TOKEN." }, 503);
    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "/health") {
        return json({ ok:true, service:"Football Intelligence API", provider:"Football-Data.org", endpoints:["/fixtures?date=YYYY-MM-DD","/analysis?fixture=ID&competition=PL&season=2026&home=ID&away=ID"] });
      }
      if (url.pathname === "/fixtures") {
        const date=url.searchParams.get("date");
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({error:"Parameter date wajib berformat YYYY-MM-DD."},400);
        const data=await api("/matches?date="+encodeURIComponent(date),env,1800);
        const fixtures=(data.matches||[]).map(m=>({
          id:m.id, date:m.utcDate, status:m.status,
          league:m.competition?.name||"Kompetisi",
          country:m.area?.name||"",
          competition:m.competition?.code||"",
          season:m.season?.startDate?.slice(0,4)||String(new Date(m.utcDate).getUTCFullYear()),
          home:{id:m.homeTeam?.id,name:m.homeTeam?.name||m.homeTeam?.shortName},
          away:{id:m.awayTeam?.id,name:m.awayTeam?.name||m.awayTeam?.shortName}
        }));
        return json({fixtures,count:fixtures.length,provider:"Football-Data.org"});
      }
      if (url.pathname === "/analysis") {
        const fixture=url.searchParams.get("fixture");
        if(!/^\\d+$/.test(fixture||"")) return json({error:"ID pertandingan tidak valid."},400);

        // Ambil metadata pertandingan langsung dari ID agar dashboard tidak perlu
        // mengirim competition, season, dan ID tim secara manual.
        const match=await api("/matches/"+fixture,env,3600);
        const competition=match.competition?.code;
        const season=String(match.season?.startDate||match.utcDate||"").slice(0,4);
        const homeId=match.homeTeam?.id;
        const awayId=match.awayTeam?.id;
        if(!competition||!/^[A-Z0-9]{2,5}$/.test(competition)||!/^\\d{4}$/.test(season)||!homeId||!awayId) {
          return json({error:"Metadata pertandingan tidak lengkap dari penyedia data. Pilih pertandingan liga lain."},422);
        }

        const data=await api("/competitions/"+competition+"/matches?season="+season+"&status=FINISHED",env,3600);
        const all=(data.matches||[]).filter(m=>m.status==="FINISHED"&&m.score?.fullTime?.home!==null&&m.score?.fullTime?.away!==null);
        const homeGames=all.filter(m=>m.homeTeam?.id===homeId).sort((a,b)=>new Date(b.utcDate)-new Date(a.utcDate)).slice(0,10);
        const awayGames=all.filter(m=>m.awayTeam?.id===awayId).sort((a,b)=>new Date(b.utcDate)-new Date(a.utcDate)).slice(0,10);
        const homeScored=avg(homeGames.map(m=>m.score.fullTime.home));
        const homeConceded=avg(homeGames.map(m=>m.score.fullTime.away));
        const awayScored=avg(awayGames.map(m=>m.score.fullTime.away));
        const awayConceded=avg(awayGames.map(m=>m.score.fullTime.home));
        if(homeScored===null||awayScored===null) return json({error:"Data hasil kandang/tandang belum cukup untuk menghitung estimasi. Coba pertandingan lain."},422);
        const hg=Number(Math.max(0.2,Math.min(4.5,(homeScored+(awayConceded??1.2))/2)).toFixed(2));
        const ag=Number(Math.max(0.2,Math.min(4.5,(awayScored+(homeConceded??1.2))/2)).toFixed(2));
        const hp=Array.from({length:11},(_,i)=>poisson(i,hg));
        const ap=Array.from({length:11},(_,i)=>poisson(i,ag));
        let win=0,draw=0,loss=0,over=0;
        for(let i=0;i<11;i++) for(let j=0;j<11;j++) {
          const p=hp[i]*ap[j];
          if(i>j)win+=p; else if(i===j)draw+=p; else loss+=p;
          if(i+j>=3)over+=p;
        }
        const winner=win>=draw&&win>=loss?"home":loss>=draw?"away":"draw";
        const homeName=match.homeTeam?.name||"Tim kandang";
        const awayName=match.awayTeam?.name||"Tim tandang";
        return json({
          fixture:{id:fixture,home:homeName,away:awayName},
          prediction:{
            winner:winner==="home"?homeName:winner==="away"?awayName:null,
            winnerComment:"Estimasi model dari rata-rata 10 laga kandang/tandang terakhir yang tersedia.",
            advice:winner==="draw"?"Potensi hasil imbang":("Keunggulan probabilitas: "+(winner==="home"?homeName:awayName)),
            home:percent(win),draw:percent(draw),away:percent(loss),
            goalsHome:hg,goalsAway:ag,underOver:over>=0.5?"Over 2.5":"Under 2.5",
            winOrDraw:null
          },
          sample:{homeMatches:homeGames.length,awayMatches:awayGames.length},
          basis:"Estimasi gol dihitung dari rata-rata gol cetak/kebobolan pada hingga 10 laga kandang terakhir tim kandang dan 10 laga tandang terakhir tim tandang. Bukan xG optik dan bukan jaminan hasil."
        });
      }
      return json({error:"Endpoint tidak tersedia."},404);
    } catch(error) {
      return json({error:error.message||"Gagal mengambil data."},502);
    }
  }
};