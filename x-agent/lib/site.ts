// Reads the public pages of a product site. Every connection is checked against
// private address ranges at the moment it is made, including after redirects.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { SAXParser } from 'parse5-sax-parser';
import { Friendly } from './ai';

const blocked = new net.BlockList();
for (const [ip, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(ip, n, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, n] of [['2001:db8::', 32], ['2002::', 16], ['2001::', 32]] as const) blocked.addSubnet(ip, n, 'ipv6');

export function isPublicIp(ip: string) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  return net.isIPv6(ip) && publicV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

export function normalizeUrl(input: string): URL {
  let u: URL;
  const s = input.trim();
  try { u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : 'https://' + s); } catch { throw new Friendly('That does not look like a link. Try something like yourproduct.com.'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && !['80', '443'].includes(u.port)) || !u.hostname.includes('.') && !u.hostname.startsWith('['))
    throw new Friendly('Use the public web address of your product, like yourproduct.com.');
  u.hash = '';
  return u;
}

const lookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { ...opts, all: true }, (err, found) => {
    if (err) return cb(err, '', 4);
    const list = found as dns.LookupAddress[];
    if (!list.length || list.some(a => !isPublicIp(a.address))) return cb(Object.assign(new Error('private address'), { code: 'EPRIVATE' }), '', 4);
    if (opts.all) (cb as any)(null, list); else cb(null, list[0].address, list[0].family);
  });
};

const MAX_BYTES = 3_000_000;
function getOnce(u: URL): Promise<{ status: number; location?: string; body: string; type: string }> {
  return new Promise((resolve, reject) => {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicIp(host)) return reject(new Error('private address'));
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      lookup, signal: AbortSignal.timeout(12_000),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; ProductReader/1.0)', accept: 'text/html,application/xhtml+xml', 'accept-encoding': 'gzip, br, deflate', 'accept-language': 'en' },
    }, res => {
      const status = res.statusCode || 0, type = String(res.headers['content-type'] || '');
      if (status >= 300 && status < 400 && res.headers.location) { res.destroy(); return resolve({ status, location: res.headers.location, body: '', type }); }
      const enc = res.headers['content-encoding'];
      const unzip = enc === 'gzip' ? zlib.createGunzip() : enc === 'br' ? zlib.createBrotliDecompress() : enc === 'deflate' ? zlib.createInflate() : null;
      const stream = unzip ? res.pipe(unzip) : res;
      const parts: Buffer[] = [];
      let size = 0, over = false;
      const done = () => resolve({ status, body: Buffer.concat(parts).toString('utf8'), type });
      stream.on('data', (b: Buffer) => {
        if (over) return;
        parts.push(b); size += b.length;
        if (size > MAX_BYTES) { over = true; done(); req.destroy(); }
      });
      stream.on('end', done);
      stream.on('error', reject); res.on('error', reject);
    });
    req.on('error', reject);
  });
}

export type Page = { url: string; title: string; text: string; links: { url: string; label: string }[] };

const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'head']);
const BLOCK = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'br', 'tr', 'td', 'th', 'header', 'footer', 'nav', 'main', 'button', 'dt', 'dd', 'blockquote']);
/** Text and links from HTML, read as a stream so odd nesting cannot blow up memory. */
export function readHtml(html: string, base: string): Promise<Page> {
  return new Promise((resolve, reject) => {
    const p = new SAXParser();
    const out: string[] = [], links: Page['links'] = [];
    let skip: string | null = null, depth = 0, title = '', inTitle = false, desc = '', a: { url: string; label: string } | null = null;
    p.on('startTag', t => {
      const n = t.tagName, attr = (k: string) => t.attrs.find(x => x.name === k)?.value;
      if (n === 'title') inTitle = !title;
      if (n === 'meta' && /^(og:)?description$/.test(attr('name') || attr('property') || '')) desc ||= attr('content') || '';
      if (n === 'body') { skip = null; depth = 0; }
      if (skip) { if (n === skip && !t.selfClosing) depth++; return; }
      if (SKIP.has(n) && !t.selfClosing) { skip = n; depth = 1; return; }
      if (BLOCK.has(n)) out.push('\n');
      if (n === 'a' && attr('href')) { try { const u = new URL(attr('href')!, base); u.hash = ''; a = { url: u.href, label: '' }; } catch {} }
    });
    p.on('endTag', t => {
      const n = t.tagName;
      if (n === 'title') inTitle = false;
      if (skip) { if (n === skip && --depth <= 0) skip = null; return; }
      if (BLOCK.has(n)) out.push('\n');
      if (n === 'a' && a) { a.label = a.label.replace(/\s+/g, ' ').trim(); links.push(a); a = null; }
    });
    p.on('text', t => {
      if (inTitle) title += t.text;
      if (skip) return;
      out.push(t.text);
      if (a) a.label += ' ' + t.text;
    });
    p.on('error', reject);
    p.on('end', () => {
      const text = [desc, out.join('')].join('\n').replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
      resolve({ url: base, title: title.replace(/\s+/g, ' ').trim(), text, links });
    });
    p.resume();
    p.end(html);
  });
}

export async function getPage(url: string): Promise<Page> {
  let u = normalizeUrl(url);
  for (let i = 0; i < 6; i++) {
    const r = await getOnce(u);
    if (r.location) { u = normalizeUrl(new URL(r.location, u).href); continue; }
    if (r.status !== 200) throw new Error(`${u.href} answered ${r.status}`);
    if (r.type && !/html|text\/plain/.test(r.type)) throw new Error(`${u.href} is not a web page`);
    return readHtml(r.body, u.href);
  }
  throw new Error('too many redirects');
}

const site = (h: string) => h.replace(/^www\./, '');
const WANT: [string, RegExp][] = [
  ['pricing', /\/(pricing|plans?)\/?$/i], ['features', /\/(features?|product|how-it-works)\/?$/i], ['about', /\/(about|about-us|company)\/?$/i],
  ['changelog', /\/(changelog|updates|releases|whats-new|release-notes)\/?$/i], ['blog', /\/(blogs?|news|articles)\/?$/i],
];
const TOTAL = 30_000;

export async function readSite(url: string) {
  let home: Page;
  try { home = await getPage(url); } catch (e) {
    if (e instanceof Friendly) throw e;
    console.warn('[site]', (e as Error).message);
    throw new Friendly('We could not open that link. Check the address, and that the page is public.');
  }
  const host = site(new URL(home.url).hostname);
  const internal = home.links.map(l => new URL(l.url)).filter(u => /^https?:$/.test(u.protocol) && (site(u.hostname) === host || u.hostname.endsWith('.' + host)));
  const picks = WANT.map(([kind, re]) => [kind, internal.find(u => re.test(u.pathname))?.href] as const).filter(x => x[1]);
  const more = await Promise.allSettled(picks.map(([, u]) => getPage(u!)));
  const pages = [{ kind: 'home', ...home }];
  more.forEach((r, i) => { if (r.status === 'fulfilled' && !pages.some(p => p.url === r.value.url)) pages.push({ kind: picks[i][0], ...r.value }); });
  const share = Math.floor(TOTAL / pages.length);
  let spare = pages.reduce((n, p) => n + Math.max(0, share - p.text.length), 0);
  const text = pages.map(p => {
    const extra = Math.min(spare, Math.max(0, p.text.length - share)); spare -= extra;
    return { url: p.url, title: p.title.slice(0, 200), text: p.text.slice(0, share + extra) };
  });
  return { text, newsPages: pages.filter(p => p.kind === 'blog' || p.kind === 'changelog').map(p => p.url), items: pages.filter(p => p.kind === 'blog' || p.kind === 'changelog').flatMap(newsItems) };
}

/** Article links on a blog or changelog page: pages deeper inside the same section. */
export function newsItems(p: Page) {
  const base = new URL(p.url), root = base.pathname.replace(/\/$/, '') + '/';
  const seen = new Map<string, string>();
  for (const l of p.links) {
    const u = new URL(l.url);
    if (u.hostname !== base.hostname || !u.pathname.startsWith(root) || u.pathname.length <= root.length || /\/(page|tag|category|author)\//.test(u.pathname)) continue;
    u.search = '';
    if ((l.label || '').length > (seen.get(u.href) || '').length || !seen.has(u.href)) seen.set(u.href, l.label.slice(0, 200));
  }
  return [...seen].slice(0, 60).map(([url, title]) => ({ url, title }));
}
