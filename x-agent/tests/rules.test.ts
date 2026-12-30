import { describe, expect, it } from 'vitest';
import { cleanText, countChars, findDuplicate, findSlot, slotProblem, textProblem, mustReview } from '@/lib/rules';
import { local, toUtc, weekOf } from '@/lib/time';
import { isPublicIp, newsItems, normalizeUrl, readHtml, getPage } from '@/lib/site';
import { guard, merge, removedKey, type Profile } from '@/lib/profile';
import { parseJson } from '@/lib/ai';

describe('text rules', () => {
  it('removes hashtags but keeps words, #1 and C#', () => {
    expect(cleanText('We love #react and C# and being #1 #buildinpublic #saas')).toBe('We love react and C# and being #1');
    expect(cleanText('Hi\n\n#one #two')).toBe('Hi');
  });
  it('counts like X', () => { expect(countChars('hi https://example.com/a/very/long/path/that/goes/on')).toBe(26); expect(countChars('日本')).toBe(4); expect(countChars('👨‍👩‍👧')).toBe(2); });
  it('blocks long, empty, two-link and @-first posts', () => {
    expect(textProblem('a'.repeat(280))).toBeNull(); expect(textProblem('a'.repeat(281))).toMatch('281'); expect(textProblem(' ')).toBeTruthy();
    expect(textProblem('see a.com and b.com')).toMatch('one link'); expect(textProblem('@you hi')).toBeTruthy();
  });
  it('finds near copies, not merely related posts', () => {
    const a = 'We removed the settings page. Nobody noticed for a month.';
    expect(findDuplicate('We removed the settings page! Nobody noticed for a month', [a])).toBe(a);
    expect(findDuplicate('We removed our settings page. Nobody noticed for one month.', [a])).toBe(a);
    expect(findDuplicate('We rebuilt the settings page. Three people wrote to say thanks.', [a])).toBeNull();
  });
  it('marks numbers, money and names for review', () => { expect(mustReview('Up 40%')).toBe(true); expect(mustReview('ask @sam')).toBe(true); expect(mustReview('Plain words')).toBe(false); });
});
describe('time and slots', () => {
  const tz = 'America/New_York', at = (t: string, d = '2026-06-10') => toUtc(d, t, tz);
  it('handles zones and clock changes', () => {
    expect(toUtc('2026-06-10', '09:00', 'Asia/Kolkata').toISOString()).toBe('2026-06-10T03:30:00.000Z');
    expect(toUtc('2026-03-08', '09:00', tz).toISOString()).toBe('2026-03-08T13:00:00.000Z'); expect(toUtc('2026-11-01', '09:00', tz).toISOString()).toBe('2026-11-01T14:00:00.000Z');
    expect(local(new Date('2026-06-10T02:00:00Z'), tz)).toEqual({ date: '2026-06-09', time: '22:00' }); expect(weekOf('2026-06-14')).toBe('2026-06-08'); expect(weekOf('2026-06-08')).toBe('2026-06-08');
  });
  it('keeps 2 hours, the daily cap and one link a day', () => {
    const busy = [{ at: at('10:00'), hasLink: true }];
    expect(slotProblem(at('11:59'), false, busy, tz, 5)).toMatch('2 hours'); expect(slotProblem(at('12:00'), false, busy, tz, 5)).toBeNull();
    expect(slotProblem(at('15:00'), true, busy, tz, 5)).toMatch('link'); expect(slotProblem(at('15:00'), false, busy, tz, 1)).toMatch('limit');
    const five = ['07:00', '09:00', '11:00', '13:00', '15:00'].map(t => ({ at: at(t), hasLink: false })); expect(slotProblem(at('20:00'), false, five, tz, 99)).toMatch('5');
  });
  it('finds the next free time', () => {
    const now = at('08:00'); expect(findSlot(now, '09:30', false, [], tz, 3)).toEqual(at('09:30')); expect(findSlot(now, '09:30', false, [{ at: at('10:00'), hasLink: false }], tz, 3)).toEqual(at('12:00'));
    expect(findSlot(now, '09:30', false, [{ at: at('10:00'), hasLink: false }], tz, 1)).toEqual(at('09:30', '2026-06-11')); expect(findSlot(now, 'junk', false, [], tz, 3)).toEqual(at('10:00'));
  });
});
describe('site reader', () => {
  it('refuses private addresses', async () => {
    for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '172.20.0.1', '100.100.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0', '64:ff9b::7f00:1']) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ['1.1.1.1', '2606:4700::1111']) expect(isPublicIp(ip), ip).toBe(true);
    for (const u of ['localhost', 'file:///etc/passwd', 'http://a.com:22', 'http://u:p@a.com', 'javascript:alert(1)']) expect(() => normalizeUrl(u), u).toThrow();
    for (const u of ['http://127.0.0.1', 'http://2130706433', 'http://[::1]', 'http://localtest.me']) await expect(getPage(u), u).rejects.toThrow();
  });
  it('reads text and links, skips scripts, survives deep nesting', async () => {
    const p = await readHtml('<html><head><title>T</title><style>x</style><meta name="description" content="D"></head><body><script>bad()</script><h1>Hi</h1><p>One <b>two</b></p><a href="/blog/new-post">New <i>post</i></a></body></html>', 'https://a.com/blog');
    expect(p.title).toBe('T'); expect(p.text).toBe('D\nHi\nOne two\nNew post'); expect(newsItems(p)).toEqual([{ url: 'https://a.com/blog/new-post', title: 'New post' }]);
    const t = Date.now(); await readHtml('<div>'.repeat(200000), 'https://a.com'); expect(Date.now() - t).toBeLessThan(5000);
  });
});
describe('profile', () => {
  const f = (value: string, source = 'https://a.com/', x = {}) => ({ value, source, needs_review: false, ...x });
  const base = { one_line: null, audience: null, problem: null, result: null, difference: null, voice: null, features: [], pricing: [], proof: [], recent_news: [], topics: [], avoid: [], what_works: [], missing: [], optional_questions: [] } as unknown as Profile;
  it('flags risky facts even if the AI did not', () => {
    const p = guard({ ...base, one_line: f('Good', 'https://invented.com'), pricing: [f('Free')], features: [f('Fast'), f('10 themes'), f('9 seats', 'USER_NOTES')] }, ['https://a.com/']);
    expect([p.one_line!.needs_review, p.pricing[0].needs_review, ...p.features.map(x => x.needs_review)]).toEqual([true, true, false, true, false]);
  });
  it('keeps your edits, confirmations and removals after a refresh', () => {
    const old = { ...base, one_line: f('Mine', 'You', { by: 'edited' }), pricing: [f('$5', 'https://a.com/', { by: 'confirmed' })], features: [f('My feature', 'You', { by: 'edited' })] } as Profile;
    const p = merge(old, { ...base, one_line: f('Theirs'), pricing: [f('$9', 'x', { needs_review: true })], features: [f('Gone'), f('New')] }, [removedKey('features', 'gone')]);
    expect(p.one_line!.value).toBe('Mine'); expect(p.pricing).toMatchObject([{ value: '$9', needs_review: true }]); expect(p.features.map(x => x.value)).toEqual(['My feature', 'New']);
    expect(merge(old, { ...base, pricing: [f('$5', 'x', { needs_review: true })] }, []).pricing[0].needs_review).toBe(false);
  });
  it('finds JSON inside other text', () => { expect(parseJson('Sure!\n```json\n{"a":1}\n```')).toEqual({ a: 1 }); });
});
