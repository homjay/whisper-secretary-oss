import { useState, useEffect } from 'react';
import { listen } from "@tauri-apps/api/event";
import { saveConfig, loadConfig } from '../services/providers';

export type ThemeMode = 'auto' | 'light' | 'dark';

/**
 * Applies the given theme mode to the document root.
 */
export const applyThemeToDocument = (mode: ThemeMode) => {
    const root = document.documentElement;
    if (mode === 'dark') {
        root.setAttribute('data-theme', 'dark');
        root.classList.add('dark-theme');
        root.classList.remove('light-theme');
    } else if (mode === 'light') {
        root.setAttribute('data-theme', 'light');
        root.classList.add('light-theme');
        root.classList.remove('dark-theme');
    } else {
        // Auto mode
        const systemIsDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        if (systemIsDark) {
            root.setAttribute('data-theme', 'dark');
            root.classList.add('dark-theme');
            root.classList.remove('light-theme');
        } else {
            root.setAttribute('data-theme', 'light');
            root.classList.add('light-theme');
            root.classList.remove('dark-theme');
        }
    }
};

export function useTheme() {
    const [theme, setTheme] = useState<ThemeMode>('auto');

    // Load theme from config on startup and listen for updates
    useEffect(() => {
        const fetchTheme = async () => {
            const config = await loadConfig();
            if (config && config.theme) {
                setTheme(config.theme);
            }
        };

        fetchTheme();

        // Listen for config changes from other windows or settings
        const unlistenPromise = listen("config-updated", fetchTheme);

        return () => {
            unlistenPromise.then(unlisten => unlisten());
        };
    }, []);

    // Apply theme to document
    useEffect(() => {
        applyThemeToDocument(theme);

        // Listener for system preference changes in auto mode
        if (theme === 'auto') {
            const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
            const handleChange = () => applyThemeToDocument('auto');
            mediaQuery.addEventListener('change', handleChange);
            return () => mediaQuery.removeEventListener('change', handleChange);
        }

    }, [theme]);

    const setThemeAndSave = async (newTheme: ThemeMode) => {
        setTheme(newTheme);
        try {
            const config = await loadConfig();
            if (config) {
                await saveConfig({ ...config, theme: newTheme });
            }
        } catch (e) {
            console.error('Failed to save theme:', e);
        }
    };

    return { theme, setTheme: setThemeAndSave };
}
