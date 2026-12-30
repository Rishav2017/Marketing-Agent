// A pretend AI service and a pretend X, for tests and for clicking around without keys.
import http from 'node:http';
import { createHash } from 'node:crypto';

const fact = (value, source, needs_review = false) => ({ value, source, needs_review });
export async function startFake(port = 0) {
  const st = { ai: [], aiQueue: [], posts: [], tweets: [], idem: new Map(), postStatus: [], refreshes: 0, refresh: 'r0', access: 'a0', challenge: '', calls: [], tweetFieldsOnly: false, revoked: 0, media: [], alts: [], mediaStatus: [], n: 0, delay: 0 };
  const T = [
    ['Our export button got 3 clicks last month.\n\nThe weekly email with the same file got opened every time.\n\nWe stopped polishing the button.', 'data'],
    ['Most onboarding tours get skipped on the second screen.\n\nWe cut ours down to one question: what are you trying to finish today?', 'insight'],
    ['Shipped today: you can rename a project without leaving the board.\n\nSmall change. It was the oldest request in our inbox.', 'update'],
    ['I used to think fast support meant fast answers.\n\nNow I think it means the person never has to ask twice. What would you add?', 'question'],
  ];
  const words = ['harbor', 'violet', 'copper', 'meadow', 'signal', 'lantern', 'granite', 'pepper', 'sail', 'winter', 'compass', 'orchid'];
  const ai = body => {
    st.ai.push(body);
    if (st.aiQueue.length) return st.aiQueue.shift();
    const sys = body.messages[0].content, input = JSON.parse(body.messages[1].content);
    if (sys.startsWith('You are a product researcher')) {
      const u = input.WEBSITE_TEXT[0].url;
      return JSON.stringify({ one_line: fact('A simple board for small teams to plan their week.', u), audience: fact('Teams of 2 to 10 people without a project manager.', u), problem: fact('Plans live in chat and get lost.', u), result: fact('Everyone knows what to do on Monday morning.', u),
        features: [fact('Drag and drop weekly board', u), fact('Email summary every Friday', u)], pricing: [fact('Free for 3 people, then $8 a month each', u)], proof: null, difference: fact('One page per week, and nothing else to set up.', 'https://made-up.example/'),
        recent_news: null, topics: [fact('Planning a week', u), fact('Fewer meetings', u)], avoid: [fact('Do not promise time saved in hours', u)], voice: fact('Short, plain and a little dry.', input.PAST_POSTS.length ? 'PAST_POSTS' : u), what_works: null, missing: ['customer names', 'reviews'], optional_questions: ['Do you have a customer we may name?'] });
    }
    if (input.REQUEST === 'REPLY') return JSON.stringify({ replies: ['We saw the same thing. The Friday email beat the dashboard for every team we asked.', 'Curious whether that holds once the team grows. Does the habit survive the fifth person?'] });
    if (input.REQUEST === 'REWRITE') return JSON.stringify({ learned: null, posts: [{ text: 'Nobody reads the plan.\n\nThey read the first line of the plan. So we made the first line the plan.', type: 'opinion', has_link: false, media_idea: 'A photo of the board', suggested_time: '11:00', needs_review: false, why: 'Shorter, with one idea' }] });
    const run = st.n++, tag = run ? ' ' + Array.from({ length: 9 }, (_, i) => words[(run * 5 + i * 7) % 12]).join(' ') : '';
    return '```json\n' + JSON.stringify({ learned: input.STATS ? 'Short stories did better than your average. Link posts did worse.' : null, posts: T.map(([text, type], i) => ({ text: run ? `${tag} ${words[i]} ${words[i + 4]} ${text.slice(0, 40)}`.trim() : text, type, has_link: false, media_idea: i % 2 ? 'Screenshot of the board on a phone' : '', suggested_time: ['09:30', '12:00', '15:30', '18:00'][i], needs_review: false, why: 'Specific and easy to answer' })) }) + '\n```';
  };
  const server = http.createServer(async (req, res) => {
    const parts = []; for await (const c of req) parts.push(c); const raw = Buffer.concat(parts).toString('latin1');
    const u = new URL(req.url, 'http://x'), send = (s, b, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
    if (u.pathname.endsWith('/chat/completions')) { await new Promise(r => setTimeout(r, st.delay)); return send(200, { choices: [{ message: { content: ai(JSON.parse(Buffer.concat(parts).toString())) } }] }); }
    st.calls.push(req.method + ' ' + u.pathname);
    if (u.pathname === '/authorize') { st.challenge = u.searchParams.get('code_challenge'); res.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=good&state=${u.searchParams.get('state')}` }); return res.end(); }
    if (u.pathname === '/2/oauth2/revoke') { st.revoked++; return send(200, { revoked: true }); }
    if (u.pathname === '/2/oauth2/token') {
      const f = new URLSearchParams(raw);
      if (!req.headers.authorization?.startsWith('Basic ')) return send(401, { error: 'unauthorized_client' });
      if (f.get('grant_type') === 'authorization_code' && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== st.challenge) return send(400, { error: 'invalid_request' });
      if (f.get('grant_type') === 'refresh_token') { if (f.get('refresh_token') !== st.refresh) return send(400, { error: 'invalid_grant' }); st.refreshes++; }
      st.refresh = 'r' + Math.random(); st.access = 'a' + Math.random();
      return send(200, { access_token: st.access, refresh_token: st.refresh, expires_in: 7200 });
    }
    if (req.headers.authorization !== 'Bearer ' + st.access) return send(401, { title: 'Unauthorized' });
    if (u.pathname === '/2/users/me') return send(200, { data: { id: '42', username: 'weekboard', name: 'Weekboard', description: 'Plan your week' } });
    if (u.pathname === '/2/tweets' && req.method === 'POST') {
      const s = st.postStatus.shift(); if (s) return send(s, { detail: 'fake error ' + s }, s === 429 ? { 'retry-after': '1800' } : {});
      const k = req.headers['idempotency-key'], body = JSON.parse(Buffer.concat(parts).toString());
      if (!st.idem.has(k)) { st.idem.set(k, String(9000000 + st.posts.length)); st.posts.push(body); }
      return send(201, { data: { id: st.idem.get(k), text: body.text } });
    }
    if (u.pathname === '/2/media/upload') { const s = st.mediaStatus.shift(); if (s) return send(s, { detail: 'no media' }); if (!/name="media"; filename/.test(raw) || !/name="media_category"\r\n\r\ntweet_image/.test(raw)) return send(400, { detail: 'bad form' }); st.media.push(raw.length); return send(200, { data: { id: '77' + st.media.length } }); }
    if (u.pathname === '/2/media/metadata') { st.alts.push(JSON.parse(raw)); return send(200, { data: {} }); }
    const field = st.tweetFieldsOnly ? 'tweet.fields' : 'post.fields';
    if (!u.searchParams.has(field)) return send(400, { detail: 'unknown parameter' });
    const m = { impression_count: 500, like_count: 12, reply_count: 3, retweet_count: 1, quote_count: 0, bookmark_count: 2 };
    if (u.pathname === '/2/users/42/tweets') return send(200, { data: st.tweets.filter(t => !u.searchParams.get('since_id') || BigInt(t.id) > BigInt(u.searchParams.get('since_id'))), meta: {} });
    if (u.pathname === '/2/tweets') return send(200, { data: u.searchParams.get('ids').split(',').filter(i => i !== '666').map(id => ({ id, text: '', public_metrics: m, non_public_metrics: { url_link_clicks: 4, user_profile_clicks: 5 } })) });
    send(404, {});
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}
if (process.argv[1]?.endsWith('fake.mjs')) { const f = await startFake(Number(process.env.PORT) || 3499); f.st.delay = 1500; f.st.tweets = [{ id: '1001', text: 'We removed the settings page. Nobody noticed for a month.', created_at: new Date(Date.now() - 20 * 864e5).toISOString(), public_metrics: { impression_count: 1840, like_count: 31, reply_count: 9, retweet_count: 4 } }]; console.log('Fake AI and X on', f.url); }
