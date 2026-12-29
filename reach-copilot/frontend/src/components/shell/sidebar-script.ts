export const SIDEBAR_STORAGE_KEY = "reach-sidebar";

/** Runs in <head> before the first paint, so a collapsed sidebar never starts out wide. */
export const sidebarScript = `try{if(localStorage.getItem("${SIDEBAR_STORAGE_KEY}")==="collapsed")document.documentElement.dataset.sidebar="collapsed"}catch{}`;
