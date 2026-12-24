export const CHECKBOX_REGEX = /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s*(.*)$/;
export const CHECKBOX_SYMBOL_REGEX = /(?:[-*+]|\d+[.)])\s+\[(.)\]/;

const TASK_MARKER_REGEX = /^([\t ]*(?:>[\t ]*)*(?:[-+*]|\d+[.)])[\t ]+\[)([^\]\r\n])(\])(?=[\t ]|\r?$)/;
const TASK_SOURCE_REGEX = /^([\t ]*(?:>[\t ]*)*(?:[-*+]|\d+[.)])[\t ]+\[)([^\]\r\n])(\])((?:[\t ][^\r\n]*)?)(\r?)$/;

/** Match only a real task marker at the start of a line (never brackets in task descriptions). */
export function taskMarker(line: string): { symbol: string; offset: number } | null {
    const match = TASK_MARKER_REGEX.exec(line);
    return match ? { symbol: match[2], offset: match[1].length } : null;
}

/** Map a task using renderer coordinates and verify the original source. */
export function resolveTaskLine(
    lines: string[], section: { lineStart: number; lineEnd: number },
    renderedLine: string | null, snapshot: string[]
): number | null {
    if (renderedLine === null || !/^\d+$/.test(renderedLine)) return null;
    const line = section.lineStart + Number(renderedLine);
    if (line > section.lineEnd) return null;
    if (!TASK_SOURCE_REGEX.test(lines[line] ?? '')) return null;
    const original = snapshot.length === section.lineEnd - section.lineStart + 1
        ? snapshot[line - section.lineStart] : snapshot[line];
    return original?.replace(/\r$/, '') === lines[line].replace(/\r$/, '') ? line : null;
}

/** Replace a symbol only while the rendered source line is still identical. */
export function replaceTaskSymbol(data: string, lineNumber: number, original: string, symbol: string): string {
    const lines = data.split('\n');
    if (lines[lineNumber] !== original) return data;
    const match = original.match(TASK_SOURCE_REGEX);
    if (!match) return data;
    lines[lineNumber] = match[1] + symbol + match[3] + match[4] + match[5];
    return lines.join('\n');
}
