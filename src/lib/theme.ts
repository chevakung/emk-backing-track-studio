export type AppTheme = 'light' | 'dark';

const THEME_KEY = 'emk-theme-v1';

export function loadTheme(): AppTheme {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch { /* ignore */ }
  return 'light';
}

export function applyTheme(theme: AppTheme) {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch { /* ignore */ }
}

export function toggleTheme(current: AppTheme): AppTheme {
  const next: AppTheme = current === 'light' ? 'dark' : 'light';
  applyTheme(next);
  return next;
}
