const API = "https://v3.football.api-sports.io";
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

async function api(path, env, cacheSeconds=300) {
  const cache = caches.default;
  const key = new Request("https://football-intelligence-cache.invalid/" + path);
  const cached = await cache.match(key);
  if (cached) return cached.json();

  const response = await fetch(API + path, {
    headers: { "x-apisports-key": env.API_FOOTBALL_KEY }
  });
  if (!response.ok) throw new Error("Penyedia data merespons HTTP " + response.status);
  const body = await response.json();
  if (body.errors && Object.keys(body.errors).length) {
    throw new Error("API error: " + JSON.stringify(body.errors));
  }
  const stored = new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=" + cacheSeconds }
  });
  await cache.put(key, stored);
  return body;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return json({});
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    if (!env.API_FOOTBALL_KEY) return json({ error: "API key belum dipasang sebagai secret API_FOOTBALL_KEY." }, 503);

    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "/health") {
        return json({ ok: true, service: "Football Intelligence API", endpoints: ["/fixtures?date=YYYY-MM-DD", "/analysis?fixture=ID"] });
      }
      if (url.pathname === "/fixtures") {
        const date = url.searchParams.get("date");
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return json({ error: "Parameter date wajib berformat YYYY-MM-DD." }, 400);
        }
        const data = await api("/fixtures?date=" + date, env, 300);
        const fixtures = (data.response || []).map(item => ({
          id: item.fixture.id,
          date: item.fixture.date,
          status: item.fixture.status.short,
          league: item.league.name,
          country: item.league.country,
          leagueId: item.league.id,
          season: item.league.season,
          home: { id: item.teams.home.id, name: item.teams.home.name },
          away: { id: item.teams.away.id, name: item.teams.away.name }
        }));
        return json({ fixtures, count: fixtures.length });
      }

      if (url.pathname === "/analysis") {
        const fixtureId = url.searchParams.get("fixture");
        if (!fixtureId || !/^\d+$/.test(fixtureId)) return json({ error: "ID fixture tidak valid." }, 400);
        const fixtureData = await api("/fixtures?id=" + fixtureId, env, 3600);
        const fixture = (fixtureData.response || [])[0];
        if (!fixture) return json({ error: "Pertandingan tidak ditemukan." }, 404);

        const league = fixture.league.id;
        const season = fixture.league.season;
        const homeId = fixture.teams.home.id;
        const awayId = fixture.teams.away.id;
        const [homeData, awayData] = await Promise.all([
          api("/teams/statistics?league=" + league + "&season=" + season + "&team=" + homeId, env, 21600),
          api("/teams/statistics?league=" + league + "&season=" + season + "&team=" + awayId, env, 21600)
        ]);
        const hs = homeData.response || {};
        const as = awayData.response || {};
        const number = value => {
          const parsed = Number(String(value || "").replace(",", "."));
          return Number.isFinite(parsed) ? parsed : null;
        };
        const homeScored = number(hs.goals?.for?.average?.home);
        const awayConceded = number(as.goals?.against?.average?.away);
        const awayScored = number(as.goals?.for?.average?.away);
        const homeConceded = number(hs.goals?.against?.average?.home);
        if ([homeScored, awayConceded, awayScored, homeConceded].some(v => v === null)) {
          return json({ error: "Statistik kandang/tandang belum cukup tersedia untuk menghitung model." }, 422);
        }
        const homeLambda = Math.max(0.15, (homeScored + awayConceded) / 2);
        const awayLambda = Math.max(0.15, (awayScored + homeConceded) / 2);
        return json({
          fixture: {
            id: fixture.fixture.id,
            date: fixture.fixture.date,
            league: fixture.league.name,
            home: fixture.teams.home.name,
            away: fixture.teams.away.name
          },
          xg: { home: Number(homeLambda.toFixed(2)), away: Number(awayLambda.toFixed(2)) },
          basis: "Rata-rata gol cetak kandang/tandang dan gol kebobolan lawan dari statistik musim berjalan; ini estimasi gol, bukan xG optik.",
          matches: { homePlayed: hs.fixtures?.played?.home ?? null, awayPlayed: as.fixtures?.played?.away ?? null }
        });
      }
      return json({ error: "Endpoint tidak tersedia. Gunakan /fixtures?date=YYYY-MM-DD atau /analysis?fixture=ID." }, 404);
    } catch (error) {
      return json({ error: error.message || "Gagal mengambil data." }, 502);
    }
  }
};