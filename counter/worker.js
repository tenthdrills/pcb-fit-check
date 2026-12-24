// The counter behind https://tally.pcbfitcheck.com/, a Cloudflare Worker.
// The page sends it one word when a check of a visitor's own files finishes (count() in site/app.js).
// It adds one to that day's total for that word in a small database and stores nothing else:
// no IP address, no browser type, no time of day. Request logs are switched off for this Worker.
// The table is in schema.sql. The Worker reaches it through a D1 binding named DB.

export default {
  async fetch(request, env) {
    const words = ['clash', 'clear', 'unsure'];
    const headers = { 'Access-Control-Allow-Origin': 'https://pcbfitcheck.com', 'Cache-Control': 'no-store' };
    if (request.method !== 'POST') return new Response('PCB Fit Check counter. For each finished check it keeps one word and the date, nothing else. https://pcbfitcheck.com/privacy.html', { headers });
    const outcome = new URLSearchParams(await request.text()).get('outcome');
    if (request.headers.get('Origin') === 'https://pcbfitcheck.com' && words.includes(outcome))
      await env.DB.prepare('INSERT INTO tally (day, outcome, n) VALUES (?1, ?2, 1) ON CONFLICT (day, outcome) DO UPDATE SET n = n + 1').bind(new Date().toISOString().slice(0, 10), outcome).run();
    return new Response(null, { status: 204, headers });
  }
};
