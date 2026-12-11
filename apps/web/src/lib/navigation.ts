/**
 * A full page load, on purpose. After signing out, deleting the account or
 * losing the session, every in-memory cache (queries, live answers, uploads)
 * has to go; reloading is the only way to be sure nothing from the old
 * session survives. Also usable outside React, where there is no router.
 */
export function hardNavigate(path: string): void {
  window.location.assign(path);
}
