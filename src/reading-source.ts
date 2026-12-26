import { changeTaskLine, minimalEdit, parseTaskLine, type TasksToggle } from './task-line.ts';

/** What Obsidian reports about the rendered section an element belongs to */
export interface SectionSource { text: string; lineStart: number; lineEnd: number }

export interface TaskSource {
    line: number;
    original: string;
    /** The note's lines as they were rendered, when known */
    snapshot?: string[];
    /**
     * Set when only part of a note was rendered (![[note#Heading]]). `line` and `snapshot`
     * then count from the start of that part, which is at `start` in the note if known.
     */
    excerpt?: { start: number | null };
}

const withoutCR = (line: string) => line.replace(/\r$/, '');

/**
 * Finds a rendered task's source line. `offset` is the renderer's data-line value,
 * which counts from the start of the section.
 */
export function resolveTaskSource(section: SectionSource, offset: string | null): TaskSource | null {
    if (offset === null || !/^\d+$/.test(offset)) return null;
    const line = section.lineStart + Number(offset);
    if (line > section.lineEnd) return null;

    // `text` is normally the whole note, but may be just the section
    const lines = section.text.split('\n');
    const sectionOnly = lines.length === section.lineEnd - section.lineStart + 1;
    const original = lines[sectionOnly ? line - section.lineStart : line];
    if (original === undefined || !parseTaskLine(original)) return null;
    const source: TaskSource = { line, original: withoutCR(original) };
    if (!sectionOnly || section.lineStart === 0) source.snapshot = lines.map(withoutCR);
    return source;
}

/**
 * Finds a rendered task in the note's current lines, which may be newer than what was
 * rendered: typing in another pane reaches Reading mode (and the file) with a delay.
 * Returns null when it isn't certain which line is meant.
 */
export function locateTask(lines: string[], source: TaskSource): number | null {
    if (source.excerpt) return locateInExcerpt(lines, source);
    const { line, original, snapshot } = source;
    const isOriginal = (index: number) => lines[index] !== undefined && withoutCR(lines[index]) === original;
    if (!snapshot || snapshot.length === lines.length) {
        if (isOriginal(line)) return line;
        if (!snapshot) return null;
    }

    // Everything before `start` and in the last `end` lines is unchanged
    const shortest = Math.min(snapshot.length, lines.length);
    const same = (before: number, after: number) => snapshot[before] === withoutCR(lines[after]);
    let start = 0;
    while (start < shortest && same(start, start)) start++;
    let end = 0;
    while (end < shortest - start && same(snapshot.length - 1 - end, lines.length - 1 - end)) end++;

    if (line < start) return line;
    const moved = line + lines.length - snapshot.length;
    if (line >= snapshot.length - end) return moved;

    // The task's own line changed: accept typing or deleting in its text, nothing more
    if (snapshot.length !== lines.length) return null;
    const current = withoutCR(lines[line]);
    const task = parseTaskLine(original);
    if (!task || parseTaskLine(current)?.symbol !== task.symbol) return null;
    const edit = minimalEdit(original, current);
    return edit.from > task.offset + 1 && (edit.from === edit.to || edit.insert === '') ? line : null;
}

/** Finds the whole excerpt first, as its lines alone don't tell apart identical tasks elsewhere */
function locateInExcerpt(lines: string[], { line, snapshot, excerpt }: TaskSource): number | null {
    if (!snapshot) return null;
    // An excerpt that ends in a line break has an empty last line that isn't the note's
    const part = snapshot[snapshot.length - 1] === '' ? snapshot.slice(0, -1) : snapshot;
    if (line >= part.length) return null;
    // Obsidian removes the indentation of an embedded nested block
    const isAt = (start: number) => part.every((text, i) =>
        lines[start + i] !== undefined && withoutCR(lines[start + i]).trimStart() === text.trimStart());

    const start = excerpt?.start ?? null;
    if (start !== null && isAt(start)) return start + line;
    const matches = lines.flatMap((_, index) => isAt(index) ? [index] : []);
    return matches.length === 1 ? matches[0] + line : null;
}

/**
 * Sets a task's symbol in the note's text. Returns null, changing nothing, if the
 * rendered task can't be found in it with certainty.
 */
export function replaceTaskInSource(
    data: string, source: TaskSource, symbol: string, toggle: TasksToggle | null
): { data: string; replacement: string } | null {
    const lines = data.split('\n');
    const line = locateTask(lines, source);
    if (line === null) return null;
    const current = lines[line];

    const replacement = changeTaskLine(withoutCR(current), symbol, toggle);
    if (replacement === null) return null;
    const lineEnding = current.endsWith('\r') ? '\r' : '';
    const newLines = replacement === '' ? [] : replacement.split('\n').map(line => line + lineEnding);
    lines.splice(line, 1, ...newLines);
    return { data: lines.join('\n'), replacement };
}
