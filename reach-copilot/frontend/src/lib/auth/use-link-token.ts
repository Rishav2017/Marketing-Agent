import { useEffect, useState } from "react";

declare global {
  interface Window {
    /** Set by link-token-script.ts. */
    reachLinkToken?: string;
  }
}

function takeLinkToken() {
  const token = window.reachLinkToken;
  delete window.reachLinkToken;
  return token || null;
}

/** Another link opened in the same tab changes only the hash, which does not load the page. */
function reloadForNewLink() {
  if (window.location.hash.startsWith("#token=")) window.location.reload();
}

/**
 * The token of the email link that opened this page. It is undefined until known, and null
 * when there is none, for example after reloading the page.
 */
export function useLinkToken() {
  const [token, setToken] = useState<string | null>();

  useEffect(() => {
    const found = takeLinkToken();
    // The server cannot see what comes after "#", so this is known only in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setToken((current) => found ?? current ?? null);
    window.addEventListener("hashchange", reloadForNewLink);
    return () => window.removeEventListener("hashchange", reloadForNewLink);
  }, []);

  return [token, () => setToken(null)] as const;
}
