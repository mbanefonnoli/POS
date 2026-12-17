/**
 * Rule 20: every user-facing string comes from here.
 *
 * Romanian is the default and the source of truth — English is typed against
 * it, so a key added to one and forgotten in the other fails to compile
 * rather than showing a blank label to a barista mid-rush.
 */
import { ro } from './ro.js';
import { en } from './en.js';
export type { Strings } from './ro.js';

export type Lang = 'ro' | 'en';
export const CATALOGUES = { ro, en } as const;
export const DEFAULT_LANG: Lang = 'ro';

const KEY = 'pos.lang';

export function loadLang(): Lang {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'ro' || v === 'en') return v;
  } catch { /* private window, blocked storage — fall through */ }
  return DEFAULT_LANG;
}

export function saveLang(l: Lang): void {
  try { localStorage.setItem(KEY, l); } catch { /* not fatal */ }
}

export const t = (l: Lang) => CATALOGUES[l];
