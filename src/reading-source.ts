export const CHECKBOX_REGEX = /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]\s*(.*)$/;
export const CHECKBOX_SYMBOL_REGEX = /(?:[-*+]|\d+[.)])\s+\[(.)\]/;

const TASK_SOURCE_REGEX = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)(\])([^\r\n]*)(\r?)$/;

/** Resolve a section-relative offset only when the task text still matches. */
export function resolveTaskLine(
    lines: string[], section: { lineStart: number; lineEnd: number },
    renderedLine: string | null, renderedText: string
): number | null {
    if (renderedLine === null || !/^\d+$/.test(renderedLine)) return null;
    const line = section.lineStart + Number(renderedLine);
    if (line > section.lineEnd) return null;
    const match = lines[line]?.match(TASK_SOURCE_REGEX);
    return match && match[4].trim() === renderedText.trim() ? line : null;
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
