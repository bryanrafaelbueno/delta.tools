import './styles/base.css';
import './styles/layout.css';
import './styles/components.css';
import { renderSidebar, updateSidebarAuth, updateSidebarFavorites } from './ui/shell';
import { currentRoute, navigate, routePath, type Route } from './router';
import { applySeo } from './seo';
import { registerBuiltinConverters } from './converters';
import { registry } from './converters/registry';
import { state } from './state';
import { api } from './api';
import { icon, logo } from './ui/icons';
import { renderDashboard } from './views/dashboard';
import { renderMarketplace } from './views/marketplace';
import { renderMyPlugins } from './views/myplugins';
import { renderSettings } from './views/settings';
import { renderAuth } from './views/auth';
import { renderProfile } from './views/profile';
import { renderModeration } from './views/moderation';
import { renderTool } from './views/tool';
import { renderPlugin } from './views/plugin';
import { renderBrowse } from './views/browse';
import { pluginManager } from './plugins/manager';

const app = document.getElementById('app')!;

function renderShell(): void {
  app.innerHTML = '';
  // Mobile-only top bar (hidden on desktop via CSS). On small screens the
  // sidebar becomes a drawer opened from here, so navigation stays usable.
  const topbar = document.createElement('div');
  topbar.className = 'mobile-topbar';
  topbar.innerHTML = `
    <button class="menu-btn" id="menu-btn" aria-label="Open menu">${icon('menu')}</button>
    <a class="mobile-logo" href="/"> ${logo()}<span>Delta.tools</span></a>
    <span style="flex:1"></span>
    <button class="menu-btn" id="menu-theme" aria-label="Toggle theme">${icon('sun')}</button>
  `;
  const sidebar = renderSidebar();
  const backdrop = document.createElement('div');
  backdrop.className = 'mobile-backdrop';
  backdrop.hidden = true;
  const main = document.createElement('div');
  main.className = 'main';
  const content = document.createElement('div');
  content.className = 'content';
  content.id = 'content';
  main.appendChild(content);
  app.appendChild(topbar);
  app.appendChild(sidebar);
  app.appendChild(backdrop);
  app.appendChild(main);

  const openMenu = (): void => {
    sidebar.classList.add('open');
    backdrop.hidden = false;
  };
  const closeMenu = (): void => {
    sidebar.classList.remove('open');
    backdrop.hidden = true;
  };
  topbar.querySelector('#menu-btn')!.addEventListener('click', openMenu);
  topbar.querySelector('.mobile-logo')?.addEventListener('click', (e) => {
    e.preventDefault();
    navigate('/');
  });
  topbar.querySelector('#menu-theme')!.addEventListener('click', () => {
    state.setTheme(state.theme === 'dark' ? 'light' : 'dark');
  });
  // Navigating re-renders the shell (fresh sidebar without .open), so the
  // drawer closes by itself on every route change.
  backdrop.addEventListener('click', closeMenu);
}

function routeContent(route: Route): HTMLElement {
  switch (route.name) {
    case 'home':
      return renderDashboard();
    case 'marketplace':
      return renderMarketplace();
    case 'tools':
      return renderMyPlugins(route.tab ?? 'favorites');
    case 'settings':
      return renderSettings();
    case 'auth':
      return renderAuth();
    case 'profile':
      return renderProfile();
    case 'moderation':
      return renderModeration();
    case 'tool':
      return renderTool(route.id);
    case 'plugin':
      return renderPlugin(route.id);
    case 'recent':
      return renderTool(route.id);
    case 'browse':
      return renderBrowse(route.category);
  }
}

async function loadFavorites(): Promise<void> {
  if (!state.token) return;
  try {
    const res = await api.listFavorites();
    state.setFavorites(res.favorites);
  } catch {
    // offline / server down: keep whatever we have
  }
}

async function boot(): Promise<void> {
  document.documentElement.dataset.theme = state.theme;
  registerBuiltinConverters();

  // Render the shell BEFORE any async work. Awaiting IndexedDB (plugins) or a
  // network call before the first paint left #app empty on a black background
  // whenever a restore or cache hiccup delayed/blocked boot (black screen that
  // only a hard reload could fix). The app must always paint immediately.
  state.subscribe(() => {
    updateSidebarAuth();
    updateSidebarFavorites();
  });

  window.addEventListener('popstate', render);
  // navigate() pushes a path and fires this; popstate covers back/forward.
  window.addEventListener('delta:navigate', render);

  // Internal <a href> links become SPA navigations (no full reload), while
  // keeping real crawlable hrefs for search engines and middle-click.
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const anchor = (e.target as HTMLElement | null)?.closest?.('a');
    if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    const url = new URL(anchor.href, location.href);
    if (url.origin !== location.origin) return;
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });

  render();

  // Plugins live in IndexedDB and load after the first paint. If this page was
  // opened directly on a plugin tool (shared link or reload), the first render
  // cannot find it yet — re-render once plugins are ready, as long as the user
  // is still on that same route.
  const bootRoute = currentRoute().route;
  const bootToolId = bootRoute.name === 'tool' ? bootRoute.id : null;
  const awaitingPluginTool = bootToolId !== null && !registry.get(bootToolId);

  // Rewrite legacy "#/..." URLs (pre-SEO routing) to clean paths.
  const first = currentRoute();
  if (first.legacyHash) history.replaceState({}, '', routePath(first.route));

  // Chrome may restore cross-origin-isolated pages from bfcache after a
  // reload/navigation; the frozen DOM stays but event handlers are gone, so
  // re-render to rebuild a live shell.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) render();
  });

  try {
    await pluginManager.loadAll();
  } catch (err) {
    console.error('Failed to load installed plugins:', err);
  }

  if (awaitingPluginTool && bootToolId && registry.get(bootToolId)) {
    const route = currentRoute().route;
    if (route.name === 'tool' && route.id === bootToolId) render();
  }

  if (state.token) {
    api
      .me()
      .then((res) => state.setUser(res.user as never))
      .catch(() => state.setAuth(null, null));
    loadFavorites();
  }

  window.addEventListener('delta:auth', () => {
    loadFavorites();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === '/') {
      const input = document.getElementById('hero-search-input') as HTMLInputElement | null;
      if (input && document.activeElement !== input) {
        e.preventDefault();
        input.focus();
      }
    }
  });

  window.addEventListener('delta:recent', ((e: CustomEvent) => {
    navigate(`/tool/recent-${e.detail}`);
  }) as EventListener);
}

function render(): void {
  const { route, legacyHash } = currentRoute();
  // Someone landed on or clicked a legacy "#/..." link: normalize to a path.
  if (legacyHash) history.replaceState({}, '', routePath(route));
  applySeo(route);
  renderShell();
  const content = document.getElementById('content')!;
  const node = routeContent(route);
  content.appendChild(node);

  // highlight active nav
  const active = route.name === 'home' ? '/' : `/${route.name}`;
  document.querySelectorAll('.nav-item[href]').forEach((n) => {
    const href = n.getAttribute('href');
    let isActive: boolean;
    if (route.name === 'tools') {
      // one page with two tabs: only the matching sidebar item is highlighted
      isActive = route.tab === 'manage' ? href === '/manage' : href === '/tools';
    } else if (route.name === 'tool') {
      isActive = href === '/tools' || href === '/manage';
    } else {
      isActive = href === active;
    }
    n.classList.toggle('active', isActive);
  });
}

boot();

// Last-resort guard: if anything throws before the first render, show a
// recoverable screen instead of a black page (only fixable with shift+F5).
window.addEventListener('error', () => {
  if (!document.getElementById('content')?.children.length && !app.children.length) {
    app.innerHTML = `
      <div style="margin:auto;max-width:420px;text-align:center;display:flex;flex-direction:column;gap:12px;padding:24px">
        <div class="page-title">Delta.tools failed to start</div>
        <div class="page-sub">Something went wrong while loading the app. Try reloading — your files are never uploaded, so nothing is lost.</div>
        <button class="btn btn-primary" style="margin:auto" onclick="window.location.reload()">Reload</button>
      </div>
    `;
  }
});
