import { navigate } from '../router';
import { state } from '../state';
import { icon, logo } from './icons';
import { registry } from '../converters/registry';
import { renderIcon, hydrateSvgIconsAsync } from './icon-render';
import { escapeHtml } from './escape';
import type { ConverterDef } from '../types';

export function renderSidebar(): HTMLElement {
  const el = document.createElement('aside');
  el.className = 'sidebar';

  const favorites = validFavorites().slice(0, 8);

  el.innerHTML = `
    <div class="sidebar-section">
      <a class="sidebar-logo" href="/">
        ${logo()}
        <span>Delta.tools</span>
      </a>
      <a class="sidebar-search" href="/" id="sidebar-search" title="Search">
        ${icon('search')}
        <span>Search</span>
        <span class="slash">/</span>
      </a>
      <a class="nav-item" href="/"> ${icon('home')} <span>Dashboard</span></a>
      <a class="nav-item" href="/marketplace">${icon('store')} <span>Marketplace</span></a>
      <a class="nav-item" id="nav-moderation" href="/moderation" style="display:${state.user?.role === 'Developer' ? '' : 'none'}"><span class="nav-icon-alert">${icon('alert')}</span> <span>Moderation</span></a>
      <div class="nav-separator"></div>
      <a class="nav-item" href="/manage">${icon('wrench')} <span>Manage plugins</span></a>
      <a class="nav-item" href="/tools">${icon('star')} <span>Favorite Tools</span>
        <span class="badge accent" id="favorites-count">${favorites.length}</span>
      </a>
      <div id="sidebar-favorites">
        ${
          state.token
            ? favorites.length
              ? favorites
                  .map((d) => `<a class="nav-item nested" data-tool="${escapeHtml(d.id)}" href="/tool/${escapeHtml(d.id)}"><span class="fav-icon">${renderIcon(d.icon, d.iconColor, 14)}</span> <span>${escapeHtml(d.name)}</span></a>`)
                  .join('')
              : '<div class="nav-item nested muted" href="/tools">No favorites yet — star a tool</div>'
            : '<div class="nav-item nested muted" href="/auth">Sign in to save favorites</div>'
        }
      </div>
    </div>
    <div class="sidebar-section">
      <div class="nav-item" data-action="theme">${icon('sun')} <span>Theme</span></div>
      <a class="nav-item" href="/settings">${icon('settings')} <span>Settings</span></a>
      <div class="nav-separator"></div>
      <div class="nav-profile" id="profile" data-route="${state.token ? '/profile' : '/auth'}">
        <div class="avatar" id="profile-avatar">${state.user ? escapeHtml(state.user.username[0].toUpperCase()) : '?'}</div>
        <div class="who">
          <div class="name" id="profile-name">${state.user ? escapeHtml(state.user.username) : 'Sign in'}</div>
          <div class="role" id="profile-role" style="${state.user && state.user.role ? '' : 'display:none'}">${state.user && state.user.role ? escapeHtml(state.user.role) : ''}</div>
        </div>
      </div>
    </div>
  `;

  // The search entry doubles as a link home; its real job is focusing the
  // dashboard search field. preventDefault so the interceptor skips it.
  el.querySelector('#sidebar-search')!.addEventListener('click', (e) => {
    e.preventDefault();
    navigate('/');
    setTimeout(() => {
      const input = document.getElementById('hero-search-input') as HTMLInputElement | null;
      input?.focus();
    }, 0);
  });

  el.querySelectorAll('[data-tool]').forEach((node) => {
    node.addEventListener('click', (e) => {
      // Unknown ids fall back to the dashboard instead of a dead tool page.
      const tool = (node as HTMLElement).dataset.tool!;
      if (!registry.get(tool)) e.preventDefault();
      else return;
      navigate('/');
    });
  });

  el.querySelector('[data-action="theme"]')!.addEventListener('click', () => {
    state.setTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  hydrateSvgIconsAsync(el);

  return el;
}

export function updateSidebarAuth(): void {
  const avatar = document.getElementById('profile-avatar');
  const name = document.getElementById('profile-name');
  const role = document.getElementById('profile-role');
  const profile = document.getElementById('profile');
  if (avatar && name && role && profile) {
    if (state.user) {
      avatar.textContent = state.user.username[0].toUpperCase();
      name.textContent = state.user.username;
      role.textContent = state.user.role || '';
      role.style.display = state.user.role ? '' : 'none';
    } else {
      avatar.textContent = '?';
      name.textContent = 'Sign in';
      role.textContent = '';
      role.style.display = 'none';
    }
    profile.dataset.route = state.token ? '/profile' : '/auth';
  }
  // toggle moderation nav item for admins
  const mod = document.getElementById('nav-moderation');
  if (mod) mod.style.display = state.user?.role === 'Developer' ? '' : 'none';
}

export function updateSidebarFavorites(): void {
  const favorites = validFavorites().slice(0, 8);
  const badge = document.getElementById('favorites-count');
  if (badge) badge.textContent = String(favorites.length);
  const list = document.getElementById('sidebar-favorites');
  if (!list) return;
  list.innerHTML = favorites.length
    ? favorites
        .map((d) => `<a class="nav-item nested" data-tool="${escapeHtml(d.id)}" href="/tool/${escapeHtml(d.id)}"><span class="fav-icon">${renderIcon(d.icon, d.iconColor, 14)}</span> <span>${escapeHtml(d.name)}</span></a>`)
        .join('')
    : '<div class="nav-item nested muted">No favorites yet — star a tool</div>';
  hydrateSvgIconsAsync(list);
  list.querySelectorAll('[data-tool]').forEach((node) => {
    node.addEventListener('click', (e) => {
      const tool = (node as HTMLElement).dataset.tool!;
      if (!registry.get(tool)) {
        e.preventDefault();
        navigate('/');
      }
    });
  });
}

// Favorites whose tool still exists in the registry. The badge must match the
// visible list — stale ids (removed converters, uninstalled plugins) are
// dropped from both, otherwise a phantom "1" appears with no favorites shown.
function validFavorites(): ConverterDef[] {
  return state.favorites
    .map((id) => registry.get(id))
    .filter((c) => c !== undefined)
    .map((c) => c.def);
}

export function isLoggedIn(): boolean {
  return state.token !== null;
}
