export const env = {
  get appName() { return process.env.NEXT_PUBLIC_APP_NAME || 'Draftbird'; },
  get appUrl() { return (process.env.APP_URL || 'http://127.0.0.1:3400').replace(/\/$/, ''); },
  get xReady() { return !!(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET && process.env.ENCRYPTION_KEY); },
  // Overridable so tests can point at a fake X. Leave unset in real use.
  get xApi() { return process.env.X_API_BASE || 'https://api.x.com'; },
  get xAuthorize() { return process.env.X_AUTHORIZE_URL || 'https://x.com/i/oauth2/authorize'; },
};
