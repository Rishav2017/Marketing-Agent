export const emailReady = () => !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
export async function sendEmail(to: string, subject: string, text: string) {
  if (!emailReady()) {
    // While developing, print the whole email so links can be used. A live server's log should not hold them.
    console.log(`[email not sent, no email keys] ${subject}${process.env.NODE_ENV === 'production' ? '' : '\n' + text}`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, text }),
  });
  if (!res.ok) console.error('[email]', res.status, (await res.text()).slice(0, 200));
}
