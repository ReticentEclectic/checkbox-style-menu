/**
 * PLUGIN COMPATIBILITY MODULE
 *
 * Everything that knows about other plugins lives here, so the main plugin code
 * stays focused on core functionality.
 *
 * Currently supports:
 * - Tasks: lets Tasks update done dates, cancelled dates and recurrence
 */

import { App, Notice } from 'obsidian';
import type { TasksToggle } from './task-line.ts';

/** The part of Tasks' public API we use:
 *  https://publish.obsidian.md/tasks/Advanced/Tasks+Api */
interface TasksPlugin {
    apiV1?: {
        executeToggleTaskDoneCommand?: (line: string, path: string) => string;
    };
}

/**
 * Obsidian's public `App` type doesn't expose the plugin registry. This narrow
 * interface documents exactly the undocumented shape we rely on, so the rest of
 * `app` stays fully type-checked.
 */
interface AppWithPlugins extends App {
    plugins?: { plugins?: Record<string, unknown> };
}

const TASKS_PLUGIN_URL = 'https://github.com/obsidian-tasks-group/obsidian-tasks';

/** Information for rendering compatibility UI in settings */
export interface CompatibilityUIInfo {
    isInstalled: boolean;            // Whether Tasks is enabled right now (the toggle is only offered then)
    statusMessage: string;           // Status indicator text
    detailMessage: DocumentFragment; // Description for the info row (contains a link)
}

function getTasksPlugin(app: App): TasksPlugin | undefined {
    return (app as AppWithPlugins).plugins?.plugins?.['obsidian-tasks-plugin'] as TasksPlugin | undefined;
}

export function isTasksPluginInstalled(app: App): boolean {
    return getTasksPlugin(app) !== undefined;
}

/**
 * Tasks' own "toggle done" for lines of the given note, or null when Tasks isn't
 * available. Looked up on every use: Tasks may load after this plugin, or be turned
 * off and on at any time.
 */
export function getTasksToggle(app: App, path: string): TasksToggle | null {
    const api = getTasksPlugin(app)?.apiV1;
    if (typeof api?.executeToggleTaskDoneCommand !== 'function') return null;
    return line => api.executeToggleTaskDoneCommand?.(line, path);
}

export function getTasksCompatibilityUIInfo(app: App): CompatibilityUIInfo {
    const isInstalled = isTasksPluginInstalled(app);
    const link = (frag: DocumentFragment) => frag.createEl('a', { text: 'Tasks plugin', href: TASKS_PLUGIN_URL });

    return {
        isInstalled,
        statusMessage: isInstalled ? '🟢 Tasks plugin detected' : '🟡 Tasks plugin not detected',
        detailMessage: createFragment(frag => {
            if (isInstalled) {
                frag.appendText('Enable ');
                link(frag);
                frag.appendText(' integration below to add done dates when marking checkboxes complete using this plugin.');
            } else {
                frag.appendText('It looks like you don\'t have the Tasks plugin, so you can ignore this setting. If you install the ');
                link(frag);
                frag.appendText(', you\'ll be able to enable compatibility with Tasks\' done dates feature here.');
            }
        })
    };
}

/**
 * Whether to show the one-time notice about Tasks integration: Tasks is installed,
 * integration is off, and the user is marking a task complete.
 */
export function shouldShowTasksNotice(
    app: App, symbol: string,
    settings: { enableTasksCompatibility: boolean; hasShownTasksNotice: boolean }
): boolean {
    return symbol === 'x' && !settings.hasShownTasksNotice &&
        !settings.enableTasksCompatibility && isTasksPluginInstalled(app);
}

export function showTasksNotice(): void {
    new Notice(
        'Tasks plugin detected! Enable integration in Checkbox Style Menu settings for compatibility with Tasks\' done dates feature.',
        10000  // Long enough to read
    );
}
