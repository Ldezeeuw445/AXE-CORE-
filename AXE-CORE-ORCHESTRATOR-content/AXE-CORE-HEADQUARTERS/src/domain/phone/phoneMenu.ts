/**
 * Het telefoonmenu: dezelfde zes primaire deuren als desktop (fase 1),
 * plus Devices — die opent in de Android-schil de native device manager
 * (Kotlin), niet de webroute: /device is een adb-remote bedoeld om de
 * telefoon vanaf een Mac te besturen, op de telefoon zelf is die pagina
 * de verkeerde kant op. nativeTabVoorMenuPad is de pure beslissing, de
 * menu-component voert hem uit via de __AXE_ANDROID__-bridge.
 */
export interface PhoneMenuItem {
  path: string;
  label: string;
}

export const PHONE_MENU: readonly PhoneMenuItem[] = [
  { path: '/mobile', label: 'Home' },
  { path: '/managers', label: 'Managers' },
  { path: '/northsea', label: 'NorthSea' },
  { path: '/trading', label: 'Trading' },
  { path: '/bouwen', label: 'Build' },
  { path: '/systeem', label: 'System' },
  { path: '/devices', label: 'Devices' },
];

/**
 * Menupaden die in de Android-schil een native tab openen in plaats van een
 * webroute. Sleutel is het menupad, waarde de TabBus-naam in de schil.
 */
const PHONE_NATIVE_TAB: Readonly<Record<string, string>> = {
  '/devices': 'DEVICES',
  '/device': 'DEVICES',
};

/** De native tab voor dit menupad, of null als het een gewone webroute is. */
export function nativeTabVoorMenuPad(path: string): string | null {
  return PHONE_NATIVE_TAB[path] ?? null;
}

export function phoneMenuActief(pathname: string, path: string): boolean {
  if (path === '/mobile') return pathname === '/mobile' || pathname === '/';
  if (path === '/northsea') return pathname === '/northsea' || pathname === '/maps-3d';
  if (path === '/managers') return pathname === '/managers' || pathname === '/agents' || pathname === '/ai-core';
  if (path === '/devices') return pathname === '/devices' || pathname === '/device';
  if (path === '/bouwen') {
    return ['/bouwen', '/browser', '/code-editor', '/terminals', '/computer-use', '/apps', '/control-plane', '/developer'].some(
      (p) => pathname === p || pathname.startsWith(`${p}/`),
    );
  }
  if (path === '/systeem') {
    return ['/systeem', '/settings', '/memory', '/tasks', '/infrastructure', '/cron-manager'].some(
      (p) => pathname === p || pathname.startsWith(`${p}/`),
    );
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

/** App-balk met hamburger + titel op élke tab behalve Home en lock. */
export function phoneHeeftAppBar(path: string): boolean {
  if (path === '/mobile' || path === '/' || path === '/lock' || path === '/lock/pin') return false;
  return true;
}

export function phoneAppBarTitel(path: string): { title: string; extra?: string } {
  const hit = PHONE_MENU.find((i) => phoneMenuActief(path, i.path));
  if (path === '/trading' || path.startsWith('/trading')) return { title: 'Trading', extra: 'Demo only' };
  if (path === '/northsea' || path === '/maps-3d') return { title: 'NorthSea', extra: 'Never send' };
  if (path === '/bouwen' || path === '/code-editor') return { title: hit?.label ?? 'Build' };
  if (hit) return { title: hit.label };
  const stuk = path.split('/').filter(Boolean)[0] ?? 'AXE';
  return { title: stuk.replace(/-/g, ' ') };
}
