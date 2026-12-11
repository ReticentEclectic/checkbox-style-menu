import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CHECKBOX_REGEX, CHECKBOX_SYMBOL_REGEX, resolveTaskLine, replaceTaskSymbol
} from '../src/reading-source.ts';

test('checkbox patterns share the supported list markers and require marker whitespace', () => {
    for (const marker of ['-', '*', '+', '1.', '12)']) {
        const line = `  ${marker}\t[/] task`;
        assert.equal(CHECKBOX_REGEX.exec(line)?.[1], '/');
        assert.equal(CHECKBOX_SYMBOL_REGEX.exec(line)?.[1], '/');
        assert.equal(CHECKBOX_REGEX.test(`${marker}[x] task`), false);
        assert.equal(CHECKBOX_SYMBOL_REGEX.test(`${marker}[x] task`), false);
    }
});

test('resolves nested tasks using only the section-relative offset', () => {
    const lines = ['heading', 'text', '- [ ] one', '  - [x] child', '- [ ] two'];
    const section = { lineStart: 2, lineEnd: 4 };
    assert.equal(resolveTaskLine(lines, section, '0', lines), 2);
    assert.equal(resolveTaskLine(lines, section, '1', lines), 3);
    assert.equal(resolveTaskLine(lines, section, '3', lines), null);
    for (const invalid of [null, '', '-1', '1.5', '1x']) {
        assert.equal(resolveTaskLine(lines, section, invalid, lines), null);
    }
});

test('resolves matching tasks independently across and within sections', () => {
    const lines = ['heading', '- [ ] same', '', '- [ ] same', '  - [ ] same'];
    assert.equal(resolveTaskLine(lines, { lineStart: 1, lineEnd: 1 }, '0', lines), 1);
    assert.equal(resolveTaskLine(lines, { lineStart: 3, lineEnd: 4 }, '0', lines), 3);
    assert.equal(resolveTaskLine(lines, { lineStart: 3, lineEnd: 4 }, '1', lines), 4);
});

test('rejects a changed task line during the atomic write', () => {
    const original = '- [ ] task';
    assert.equal(replaceTaskSymbol(original, 0, original, 'x'), '- [x] task');
    assert.equal(replaceTaskSymbol('- [ ] revised', 0, original, 'x'), '- [ ] revised');
    assert.equal(replaceTaskSymbol('- [x] task', 0, original, '/'), '- [x] task');
    assert.equal(replaceTaskSymbol('+ [ ] task', 0, '+ [ ] task', '!'), '+ [!] task');
    assert.equal(replaceTaskSymbol('1) [ ] task', 0, '1) [ ] task', 'x'), '1) [x] task');
});

test('resolves callout tasks and preserves quote markers and CRLF on write', () => {
    const header = '> [!note]';
    const original = '> > 1) [ ] task\r';
    assert.equal(resolveTaskLine([header, original], { lineStart: 0, lineEnd: 1 }, '1', [header, original]), 1);
    assert.equal(replaceTaskSymbol(`${header}\r\n${original}\n`, 1, original, '/'), `${header}\r\n> > 1) [/] task\r\n`);
});

test('maps formatted Reading mode tasks without comparing rendered labels', () => {
    const examples = [
        '**Bold**', '*italics*', '_italics_', '__bold__', '[[link]]', '[[target|alias]]',
        '[**label**](https://example.com/path_(1))', '`**code**`', '==highlight==',
        '==🟣test==', '**Bold** and ==🟣highlight== with `code`',
        '[brackets] {curly braces}', '\\*literal* and **open'
    ];
    const section = { lineStart: 1, lineEnd: 1 };
    for (const source of examples) {
        const original = `- [ ] Test ${source}`;
        const lines = ['heading', original];
        assert.equal(resolveTaskLine(lines, section, '0', lines), 1, source);
        assert.equal(resolveTaskLine(lines, section, '0', [original]), 1, source);
        assert.equal(replaceTaskSymbol(original, 0, original, 'x'), `- [x] Test ${source}`);
    }
    assert.equal(resolveTaskLine(['heading', '- [ ] ==new=='], section, '0', ['- [ ] ==old==']), null);
});
