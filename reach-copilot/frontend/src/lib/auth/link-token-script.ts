/**
 * Email links carry a private token after "#". This runs in <head>, before anything else can
 * see the address: it moves the token out of the address bar and history into memory.
 */
export const linkTokenScript = `if(location.hash.startsWith("#token=")){window.reachLinkToken=location.hash.slice(7);history.replaceState(null,"",location.pathname+location.search)}`;
