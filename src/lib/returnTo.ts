/**
 * Visitors browse freely and make an account only when they act. This
 * remembers the page they acted on, so signup drops them back there.
 */
const KEY = 'thedraw.returnTo';

export function rememberPage(path = window.location.pathname + window.location.search) {
  try {
    localStorage.setItem(KEY, path);
  } catch {
    /* storage blocked: they land on the board instead */
  }
}

/** Read the remembered page once, then forget it. */
export function takeRememberedPage(): string | null {
  try {
    const dest = localStorage.getItem(KEY);
    localStorage.removeItem(KEY);
    return dest;
  } catch {
    return null;
  }
}
