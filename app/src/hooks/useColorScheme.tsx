import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  colorScheme as nativewindColorScheme,
  useColorScheme as useNativewindColorScheme,
} from 'nativewind';
import { useCallback, useEffect } from 'react';
import { Platform } from 'react-native';

const COLOR_SCHEME_STORAGE_KEY = 'qcard_color_scheme';

function applyWebDarkClass(isDark: boolean) {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', isDark);
}

function readStoredWebScheme(): 'light' | 'dark' | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(COLOR_SCHEME_STORAGE_KEY);
    return raw === 'dark' || raw === 'light' ? raw : null;
  } catch {
    return null;
  }
}

const initialWebScheme = readStoredWebScheme();
if (initialWebScheme) {
  try {
    nativewindColorScheme.set(initialWebScheme);
  } catch {
    // ignore outside browser runtime
  }
  applyWebDarkClass(initialWebScheme === 'dark');
}

function persistColorScheme(next: 'light' | 'dark') {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    return;
  }
  void AsyncStorage.setItem(COLOR_SCHEME_STORAGE_KEY, next).catch(() => {});
}

export function useHydrateColorScheme() {
  const { setColorScheme } = useNativewindColorScheme();

  useEffect(() => {
    if (Platform.OS === 'web') {
      const saved = readStoredWebScheme();
      if (saved) {
        setColorScheme(saved);
        applyWebDarkClass(saved === 'dark');
      }
      return;
    }

    let cancelled = false;
    void AsyncStorage.getItem(COLOR_SCHEME_STORAGE_KEY)
      .then((saved) => {
        if (cancelled) return;
        if (saved === 'dark' || saved === 'light') {
          setColorScheme(saved);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setColorScheme]);
}

export function useColorScheme() {
  const { colorScheme, setColorScheme: rawSetColorScheme } = useNativewindColorScheme();

  const setColorScheme = useCallback(
    (next: 'light' | 'dark' | 'system') => {
      rawSetColorScheme(next);
      if (next === 'dark' || next === 'light') {
        applyWebDarkClass(next === 'dark');
        persistColorScheme(next);
      }
    },
    [rawSetColorScheme]
  );

  const toggleColorScheme = useCallback(() => {
    const next = colorScheme === 'dark' ? 'light' : 'dark';
    setColorScheme(next);
  }, [colorScheme, setColorScheme]);

  return {
    colorScheme: colorScheme ?? 'light',
    isDarkColorScheme: colorScheme === 'dark',
    setColorScheme,
    toggleColorScheme,
  };
}
