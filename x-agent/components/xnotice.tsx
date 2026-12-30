const TEXT: Record<string, [string, string]> = {
  connected: ['good', 'X is connected.'], denied: ['warn', 'X was not connected, because access was not given.'], expired: ['bad', 'That sign-in took too long. Please try again.'],
  taken: ['bad', 'That X account is already connected to another account here.'], failed: ['bad', 'X did not accept the sign-in. Please try again.'],
};
export function XNotice({ code }: { code?: string }) { const t = code && Object.hasOwn(TEXT, code) ? TEXT[code] : null; return t && <p className={'msg ' + t[0]} role="status">{t[1]}</p>; }
