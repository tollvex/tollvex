/** Inlined in <head>, before first paint: marks <html data-in> when the browser has a session. */
export const SESSION_SCRIPT = `if(/(^|; )tvx_in=1/.test(document.cookie))document.documentElement.dataset.in="1"`;
