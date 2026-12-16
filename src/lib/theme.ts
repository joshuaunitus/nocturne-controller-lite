/**
 * Theme plumbing shared by the root layout (a Server Component) and the toggle
 * (a Client Component). It lives in a plain module because a constant exported
 * from a "use client" file reaches a Server Component as a client reference,
 * not as the string itself.
 */

/** localStorage key for an explicit choice. No key means "follow the system". */
export const THEME_KEY = "mcc-theme";

/**
 * Runs in <head> during HTML parsing, before first paint, so a saved dark
 * choice never flashes the light palette first. Dependency-free on purpose:
 * it runs before React exists.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
  THEME_KEY,
)});if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}})();`;
