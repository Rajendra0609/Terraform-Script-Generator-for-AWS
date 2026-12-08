import React, { createContext, useContext, useEffect, useState } from 'react';

const ThemeContext = createContext();

const LIGHT_THEME = {
  bg:          '#FFFFFF',
  bg2:         '#F0F4FB',
  bg3:         '#E4EAF6',
  bg4:         '#D8E2F2',
  bd:          '#C5D2E8',
  bd2:         '#B0C2DC',
  fg:          '#0F1E3A',
  fg2:         '#4A6080',
  fg3:         '#8A9EB8',
  accent:      '#00A87C',
  accentHover: '#009070',
  accentSoft:  '#00A87C15',
  accentBd:    '#00A87C40',
  ok:          '#00A87C',
  okBg:        '#00A87C10',
  err:         '#E53E52',
  errBg:       '#E53E5210',
  warn:        '#D97706',
  warnBg:      '#D9770610',
  info:        '#2563EB',
  infoBg:      '#2563EB10',
  inputBg:     '#FFFFFF',
  catCompute:  '#4F46E5',
  catStorage:  '#059669',
  catNetwork:  '#0284C7',
  catDatabase: '#7C3AED',
  catSecurity: '#DC2626',
  catMonitor:  '#16A34A',
  catContain:  '#0891B2',
  catCICD:     '#B45309',
  catAdmin:    '#6D28D9',
};

const DARK_THEME = {
  bg:          '#0B1220',
  bg2:         '#111827',
  bg3:         '#1F2937',
  bg4:         '#263244',
  bd:          '#334155',
  bd2:         '#475569',
  fg:          '#E5EEF8',
  fg2:         '#BCC8D8',
  fg3:         '#8795A8',
  accent:      '#34D399',
  accentHover: '#10B981',
  accentSoft:  '#34D39920',
  accentBd:    '#34D39955',
  ok:          '#34D399',
  okBg:        '#34D39912',
  err:         '#FB7185',
  errBg:       '#FB718512',
  warn:        '#FBBF24',
  warnBg:      '#FBBF2412',
  info:        '#60A5FA',
  infoBg:      '#60A5FA12',
  inputBg:     '#111827',
  catCompute:  '#818CF8',
  catStorage:  '#34D399',
  catNetwork:  '#38BDF8',
  catDatabase: '#A78BFA',
  catSecurity: '#F87171',
  catMonitor:  '#4ADE80',
  catContain:  '#22D3EE',
  catCICD:     '#F59E0B',
  catAdmin:    '#A78BFA',
};

export function ThemeProvider({ children }) {
  const [isDark, setIsDark] = useState(() => {
    try {
      return localStorage.getItem('tfgen.theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const themeName = isDark ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', themeName);
    try {
      localStorage.setItem('tfgen.theme', themeName);
    } catch {}
  }, [isDark]);

  const toggle = () => setIsDark(value => !value);
  const c = isDark ? DARK_THEME : LIGHT_THEME;

  return (
    <ThemeContext.Provider value={{ isDark, toggle, c }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
