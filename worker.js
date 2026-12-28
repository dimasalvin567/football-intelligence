const API = "https://v3.football.api-sports.io";
const ORIGIN = "https://dimasalvin567.github.io";

function parseExpectedGoals(value) {
  if (value === null || value === undefined) return null;
  const nums = String(value).match(/\\d+(?:\\.\\d+)?/g);
  if (!nums || !nums.length) return null;
  const values = nums.map(Number).filter(n => Number.isFinite(n) && n >= 0 && n <= 10);
  if (!values.length) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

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

        // Satu panggilan saja: endpoint predictions sudah menyertakan
        // probabilitas, saran, estimasi gol, dan perbandingan tim.
        const data = await api("/predictions?fixture=" + fixtureId, env, 3600);
        const item = (data.response || [])[0];
        if (!item) return json({
          error: "Prediksi belum tersedia untuk pertandingan ini. Coba pertandingan lain atau cek lagi nanti."
        }, 422);

        const p = item.predictions || {};
        const percent = p.percent || {};
        return json({
          fixture: {
            id: fixtureId,
            home: item.teams?.home?.name || "Tim kandang",
            away: item.teams?.away?.name || "Tim tandang"
          },
          prediction: {
            winner: p.winner?.name || null,
            winnerComment: p.winner?.comment || null,
            advice: p.advice || null,
            home: percent.home || null,
            draw: percent.draw || null,
            away: percent.away || null,
            goalsHome: p.goals?.home || null,
            goalsAway: p.goals?.away || null,
            underOver: p.under_over || null,
            winOrDraw: p.win_or_draw ?? null
          },
          comparison: item.comparison || null,
          basis: "Prediksi resmi dari endpoint API-Football; model penyedia menggabungkan performa tim, statistik, dan distribusi Poisson. Bukan jaminan hasil."
        });
      }
      return json({ error: "Endpoint tidak tersedia. Gunakan /fixtures?date=YYYY-MM-DD atau /analysis?fixture=ID." }, 404);
    } catch (error) {
      return json({ error: error.message || "Gagal mengambil data." }, 502);
    }
  }
};