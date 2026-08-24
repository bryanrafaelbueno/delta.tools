export type Route =
  | { name: 'home' }
  | { name: 'marketplace' }
  | { name: 'tools'; tab?: 'favorites' | 'manage' }
  | { name: 'settings' }
  | { name: 'auth' }
  | { name: 'profile' }
  | { name: 'moderation' }
  | { name: 'tool'; id: string }
  | { name: 'plugin'; id: string }
  | { name: 'recent'; id: string }
  | { name: 'browse'; category?: string };

function routeFromSegments(parts: string[]): Route {
  switch (parts[0]) {
    case undefined:
    case '':
      return { name: 'home' };
    case 'marketplace':
      return { name: 'marketplace' };
    case 'tools':
      return { name: 'tools', tab: parts[1] === 'manage' ? 'manage' : 'favorites' };
    case 'manage':
      return { name: 'tools', tab: 'manage' };
    case 'settings':
      return { name: 'settings' };
    case 'auth':
      return { name: 'auth' };
    case 'profile':
      return { name: 'profile' };
    case 'moderation':
      return { name: 'moderation' };
    case 'tool':
      return { name: 'tool', id: parts[1] ?? '' };
    case 'plugin':
      return { name: 'plugin', id: parts[1] ?? '' };
    case 'recent':
      return { name: 'recent', id: parts[1] ?? '' };
    case 'browse':
      return { name: 'browse', category: parts[1] };
    default:
      return { name: 'home' };
  }
}

/** Route for a hash path like "#/tool/img-png-jpg" (legacy URLs). */
export function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, '');
  return routeFromSegments(path.split('/').filter(Boolean));
}

/**
 * Current route from the URL path. Falls back to the legacy "#/..." fragment
 * so old shared links keep working; callers can then rewrite them to paths.
 */
export function currentRoute(loc: Location = window.location): { route: Route; legacyHash?: string } {
  if ((loc.pathname === '/' || loc.pathname === '') && loc.hash.startsWith('#/')) {
    return { route: parseHash(loc.hash), legacyHash: loc.hash };
  }
  return { route: routeFromSegments(loc.pathname.split('/').filter(Boolean)) };
}

/** Canonical path for a route, e.g. "/tool/img-png-jpg". */
export function routePath(route: Route): string {
  switch (route.name) {
    case 'home':
      return '/';
    case 'marketplace':
      return '/marketplace';
    case 'tools':
      return route.tab === 'manage' ? '/manage' : '/tools';
    case 'settings':
      return '/settings';
    case 'auth':
      return '/auth';
    case 'profile':
      return '/profile';
    case 'moderation':
      return '/moderation';
    case 'tool':
      return `/tool/${route.id}`;
    case 'plugin':
      return `/plugin/${route.id}`;
    case 'recent':
      return `/tool/${route.id}`;
    case 'browse':
      return route.category ? `/browse/${route.category}` : '/browse';
  }
}

const NAVIGATE_EVENT = 'delta:navigate';

export function navigate(path: string, replace = false): void {
  const clean = path.startsWith('/') ? path : `/${path}`;
  if (replace) history.replaceState({}, '', clean);
  else history.pushState({}, '', clean);
  window.dispatchEvent(new CustomEvent(NAVIGATE_EVENT));
}
