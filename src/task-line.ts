/**
 * Pure text logic for one task line: recognizing it, and working out what it
 * should become. Shared by Live Preview, Reading mode and the commands.
 */

/** Prefix (indent, quote markers, list marker), symbol, and the rest. As in Obsidian,
 *  the checkbox must be the first thing in the list item and be followed by whitespace,
 *  so a link such as "- [a](url)" is not a task. */
const TASK_LINE_REGEX = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([^\r\n])(\](?=\s|$)[^\r\n]*)(\r?)$/;

/** The narrower form the Tasks plugin parses; it mangles task lines it doesn't recognize */
const TASKS_PLUGIN_LINE_REGEX = /^[\s>]*(?:[-*+]|\d+[.)]) +\[.\]/;

const DELETE_ON_COMPLETION_REGEX = /🏁\s*delete|\bonCompletion::\s*delete/iu;

/** Tasks' own toggle: takes a task line and returns its replacement line(s) */
export type TasksToggle = (line: string) => unknown;

/** The task's symbol and that symbol's offset in the line, or null if it isn't a task */
export function parseTaskLine(line: string): { symbol: string; offset: number } | null {
    const match = TASK_LINE_REGEX.exec(line);
    return match ? { symbol: match[2], offset: match[1].length } : null;
}

export function setTaskSymbol(line: string, symbol: string): string | null {
    const match = TASK_LINE_REGEX.exec(line);
    return match ? match[1] + symbol + match[3] + match[4] : null;
}

/**
 * Returns the text that should replace `line` (no line ending) once the task has
 * `symbol`: several lines when a recurring task was completed, '' when the line should
 * be deleted, null when it isn't a task.
 *
 * With `toggle`, Tasks gets to update its dates and recurrence. Where Tasks' toggle
 * leads depends on the user's status settings, so its answer is only used when it
 * really has the requested symbol; otherwise just the symbol changes.
 */
export function changeTaskLine(line: string, symbol: string, toggle: TasksToggle | null): string | null {
    const plain = setTaskSymbol(line, symbol);
    const current = parseTaskLine(line)?.symbol;
    if (plain === null || current === undefined || !toggle || current === symbol) return plain;
    if ((symbol !== 'x' && symbol !== ' ') || !TASKS_PLUGIN_LINE_REGEX.test(line)) return plain;

    // If toggling from the current status leads elsewhere, try the statuses that normally
    // lead to the requested one. Tasks recalculates the dates from the line either way.
    const startingPoints = symbol === 'x' ? [current, ' ', '/'] : [current, 'x'];
    for (const start of startingPoints) {
        const input = setTaskSymbol(line, start);
        if (input === null || start === symbol) continue;
        let result: unknown;
        try { result = toggle(input); } catch { return plain; }
        if (typeof result !== 'string') return plain;
        if (isRequestedResult(input, result, symbol)) {
            const onlySpacingDiffers = result.replace(/\s/g, '') === plain.replace(/\s/g, '');
            return onlySpacingDiffers ? plain : result;
        }
    }
    return plain;
}

function isRequestedResult(input: string, result: string, symbol: string): boolean {
    const symbols = result.split('\n').map(line => parseTaskLine(line)?.symbol);
    if (symbol === ' ') return symbols.length === 1 && symbols[0] === ' ';
    if (symbols.includes('x')) return true;

    // The completed task is gone: either nothing is left, or just its next occurrence,
    // which (unlike a plain status change) has new dates.
    if (!DELETE_ON_COMPLETION_REGEX.test(input)) return false;
    if (result === '') return true;
    const resultSymbol = symbols[0];
    return symbols.length === 1 && resultSymbol !== undefined && setTaskSymbol(input, resultSymbol) !== result;
}

/** The smallest single replacement that turns `before` into `after` */
export function minimalEdit(before: string, after: string): { from: number; to: number; insert: string } {
    const shortest = Math.min(before.length, after.length);
    let start = 0;
    while (start < shortest && before[start] === after[start]) start++;
    let end = 0;
    while (end < shortest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
