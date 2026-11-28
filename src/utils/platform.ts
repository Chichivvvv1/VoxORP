import type { PlatformKind, PttKeybinding } from '../types/ptt';

export interface DesktopUpdateStatus {
  state: 'downloading' | 'ready';
  version: string;
}

export interface DesktopBridge {
  isElectron: boolean;
  platform: PlatformKind;
  registerGlobalPtt: (accelerator: string) => Promise<boolean>;
  onGlobalPttPressed: (cb: () => void) => () => void;
  setAlwaysOnTop: (enabled: boolean) => Promise<void>;
  setMiniMode?: (enabled: boolean) => Promise<void>;
  installUpdate?: () => Promise<void>;
  onUpdateStatus?: (cb: (status: DesktopUpdateStatus) => void) => () => void;
}

declare global {
  const __APP_VERSION__: string;
  interface Window {
    voxlinkDesktop?: DesktopBridge;
    documentPictureInPicture?: {
      requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
    };
  }
}

export function isNewerSemver(candidate: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

export function detectPlatform(): PlatformKind {
  if (typeof window === 'undefined') return 'web';
  if (window.voxlinkDesktop?.platform) return window.voxlinkDesktop.platform;

  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('cros')) return 'chromeos';
  if (ua.includes('android')) return 'android';
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'web';
}

export function platformLabel(p: PlatformKind): string {
  switch (p) {
    case 'android':
      return 'Android / Samsung';
    case 'chromeos':
      return 'ChromeOS';
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'macOS';
    case 'linux':
      return 'Linux';
    default:
      return 'Navigateur';
  }
}

export function formatKeyCodeLabel(code: string, key?: string): string {
  if (code === 'Space') return 'Espace';
  if (code === 'CapsLock') return 'Verr. Maj';
  if (code === 'Backquote') return '² / ~';
  if (code === 'ControlRight') return 'Ctrl Droit';
  if (code === 'ControlLeft') return 'Ctrl Gauche';
  if (code === 'AltRight') return 'AltGr';
  if (code === 'ShiftRight') return 'Shift Droit';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Pavé ${code.slice(6)}`;
  if (key && key.length === 1) return key.toUpperCase();
  return code;
}

export function formatKeybinding(binding: PttKeybinding): string {
  if (binding.mouseButton !== undefined) {
    return binding.mouseButton === 3
      ? 'Souris Précédent (B4)'
      : binding.mouseButton === 4
      ? 'Souris Suivant (B5)'
      : `Bouton Souris ${binding.mouseButton + 1}`;
  }
  const parts: string[] = [];
  if (binding.ctrlKey) parts.push('Ctrl');
  if (binding.altKey) parts.push('Alt');
  if (binding.shiftKey) parts.push('Shift');
  if (binding.metaKey) parts.push('Super');
  parts.push(binding.label);
  return parts.join(' + ');
}

export function toElectronAccelerator(binding: PttKeybinding): string | null {
  if (binding.mouseButton !== undefined) return null;
  const parts: string[] = [];
  if (binding.ctrlKey) parts.push('CommandOrControl');
  if (binding.altKey) parts.push('Alt');
  if (binding.shiftKey) parts.push('Shift');
  if (binding.metaKey) parts.push('Super');

  const c = binding.code;
  let keyPart = c;
  if (c.startsWith('Key')) keyPart = c.slice(3);
  else if (c.startsWith('Digit')) keyPart = c.slice(5);
  else if (c === 'Space') keyPart = 'Space';
  else if (c === 'Backquote') keyPart = '`';
  else if (c === 'CapsLock') keyPart = 'Capslock';
  else if (/^F([1-9]|1[0-2])$/.test(c)) keyPart = c;
  else if (c === 'Insert' || c === 'Delete' || c === 'Home' || c === 'End' || c === 'PageUp' || c === 'PageDown') {
    keyPart = c;
  } else {
    return null;
  }

  parts.push(keyPart);
  return parts.join('+');
}

export function matchesKeybinding(e: KeyboardEvent, binding: PttKeybinding): boolean {
  if (binding.mouseButton !== undefined) return false;
  if (e.code !== binding.code) return false;
  // If the bound key itself is a modifier (like ControlRight), don't fail on its own modifier flag
  const isCtrlSelf = binding.code === 'ControlLeft' || binding.code === 'ControlRight';
  const isAltSelf = binding.code === 'AltLeft' || binding.code === 'AltRight';
  const isShiftSelf = binding.code === 'ShiftLeft' || binding.code === 'ShiftRight';
  const isMetaSelf = binding.code === 'MetaLeft' || binding.code === 'MetaRight';

  if (!isCtrlSelf && e.ctrlKey !== binding.ctrlKey) return false;
  if (!isAltSelf && e.altKey !== binding.altKey) return false;
  if (!isShiftSelf && e.shiftKey !== binding.shiftKey) return false;
  if (!isMetaSelf && e.metaKey !== binding.metaKey) return false;
  return true;
}

const DEFAULT_REMOTE_SERVER = 'https://ais-pre-nuz7ocjiqb7t6qpeztrjmg-999410027404.europe-west2.run.app';

export function resolveServerOrigin(): string {
  if (typeof window === 'undefined') return '';
  const { protocol, hostname, port, origin } = window.location;
  const isPackagedClient =
    protocol === 'file:' ||
    protocol === 'capacitor:' ||
    (hostname === 'localhost' && port !== '3000');

  if (isPackagedClient) {
    return DEFAULT_REMOTE_SERVER;
  }
  return origin;
}

export function resolveWsUrl(): string {
  const origin = resolveServerOrigin();
  const wsOrigin = origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
  return `${wsOrigin}/ws`;
}
