import test from 'node:test';
import assert from 'node:assert/strict';
import { locateTask, resolveTaskSource, replaceTaskInSource } from '../src/reading-source.ts';

const section = (lines, lineStart, lineEnd) => ({ text: lines.join('\n'), lineStart, lineEnd });
// The found line, without the snapshot of the note that comes with it
const resolve = (...args) => {
    const source = resolveTaskSource(...args);
    return source && { line: source.line, original: source.original };
};
const change = (data, line, original, symbol, toggle = null) =>
    replaceTaskInSource(data, { line, original }, symbol, toggle)?.data ?? null;

test('resolves nested tasks using only the section-relative offset', () => {
    const tasks = section(['heading', 'text', '- [ ] one', '  - [x] child', '- [ ] two'], 2, 4);
    assert.deepEqual(resolve(tasks, '0'), { line: 2, original: '- [ ] one' });
    assert.deepEqual(resolve(tasks, '1'), { line: 3, original: '  - [x] child' });
    for (const invalid of ['3', null, '', '-1', '1.5', '1x']) assert.equal(resolveTaskSource(tasks, invalid), null);
});

test('resolves matching tasks independently across and within sections', () => {
    const lines = ['heading', '- [ ] same', '', '- [ ] same', '  - [ ] same'];
    assert.equal(resolveTaskSource(section(lines, 1, 1), '0').line, 1);
    assert.equal(resolveTaskSource(section(lines, 3, 4), '0').line, 3);
    assert.equal(resolveTaskSource(section(lines, 3, 4), '1').line, 4);
});

test('resolves tasks when only the section text is available', () => {
    assert.deepEqual(resolve({ text: '- [ ] a\n- [ ] b', lineStart: 7, lineEnd: 8 }, '1'), { line: 8, original: '- [ ] b' });
});

test('rejects a changed task line during the atomic write', () => {
    assert.equal(change('- [ ] task', 0, '- [ ] task', 'x'), '- [x] task');
    assert.equal(change('- [ ] revised', 0, '- [ ] task', 'x'), null);
    assert.equal(change('- [x] task', 0, '- [ ] task', '/'), null);
    assert.equal(change('', 4, '- [ ] task', '/'), null);
    assert.equal(change('1) [ ] task', 0, '1) [ ] task', 'x'), '1) [x] task');
});

test('resolves callout tasks and preserves quote markers and CRLF on write', () => {
    const lines = ['> [!note]\r', '> > 1) [ ] task\r', ''];
    const source = resolve(section(lines, 0, 1), '1');
    assert.deepEqual(source, { line: 1, original: '> > 1) [ ] task' });
    assert.equal(change(lines.join('\n'), 1, source.original, '/'), '> [!note]\r\n> > 1) [/] task\r\n');
});

test('writes and removes whole lines for Tasks, keeping CRLF', () => {
    const data = 'a\r\n- [ ] t\r\nb';
    assert.equal(change(data, 1, '- [ ] t', 'x', () => '- [ ] t next\n- [x] t'), 'a\r\n- [ ] t next\r\n- [x] t\r\nb');
    assert.equal(change('a\n- [ ] t 🏁 delete\nb', 1, '- [ ] t 🏁 delete', 'x', () => ''), 'a\nb');
});

test('maps formatted Reading mode tasks without comparing rendered labels', () => {
    const examples = [
        '**Bold**', '_italics_', '[[target|alias]]', '[**label**](https://example.com/path_(1))',
        '`**code**`', '==🟣test==', '[brackets] {curly braces}', '\\*literal* and **open'
    ];
    for (const example of examples) {
        const original = `- [ ] Test ${example}`;
        assert.deepEqual(resolve(section(['heading', original], 1, 1), '0'), { line: 1, original }, example);
        assert.equal(change(original, 0, original, 'x'), `- [x] Test ${example}`);
    }
});

test('finds a task again after the note changed around it', () => {
    const before = ['intro', '- [ ] a', '- [ ] b', 'end'];
    const find = (line, after) => locateTask(after, resolveTaskSource(section(before, 1, 2), String(line - 1)));
    assert.equal(find(1, before), 1);
    assert.equal(find(1, ['typed', ...before]), 2, 'line added above');
    assert.equal(find(2, ['intro', '- [ ] a', 'x', 'y', '- [ ] b', 'end']), 4, 'lines added between');
    assert.equal(find(1, ['intro', '- [ ] a', '- [ ] b', 'end typed']), 1, 'typing below');
    assert.equal(find(1, ['intro', '- [ ] a typed', '- [ ] b', 'end']), 1, 'typing in the task');
    assert.equal(find(2, ['intro!', '- [ ] a', '- [ ] b', 'end!']), 2, 'edits on both sides');
});

test('gives up rather than guess which task was meant', () => {
    const before = ['- [ ] a', '- [ ] b', 'end'];
    const find = (line, after) => locateTask(after, resolveTaskSource(section(before, 0, 1), String(line)));
    assert.equal(find(0, ['- [ ] b', 'end']), null, 'the task was deleted');
    assert.equal(find(0, ['- [ ] z', '- [ ] b', 'end']), null, 'replaced by another task');
    assert.equal(find(0, ['- [x] a', '- [ ] b', 'end']), null, 'its status changed');
    assert.equal(find(0, ['a', '- [ ] b', 'end']), null, 'no longer a task');
    assert.equal(find(1, ['- [ ] b', '- [ ] a', 'end']), null, 'reordered');
});

test('writes to the moved line, keeping text typed into it', () => {
    const before = ['- [ ] a', 'end'];
    const source = resolveTaskSource(section(before, 0, 0), '0');
    assert.equal(replaceTaskInSource('new\n- [ ] a\nend', source, 'x', null).data, 'new\n- [x] a\nend');
    assert.equal(replaceTaskInSource('- [ ] a typed\nend', source, 'x', null).data, '- [x] a typed\nend');
});

test('finds a task shown in an embed of part of a note', () => {
    const note = ['- [ ] same', '# A', '- [ ] same', '# B', '- [ ] same', '- [ ] two'];
    const find = (text, line, start, lines = note) => {
        const source = resolveTaskSource({ text, lineStart: 1, lineEnd: 2 }, String(line - 1));
        return locateTask(lines, { ...source, excerpt: { start } });
    };
    assert.equal(find('# A\n- [ ] same\n', 1, 1), 2);
    assert.equal(find('# B\n- [ ] same\n- [ ] two', 2, 3), 5);
    assert.equal(find('# B\n- [ ] same\n- [ ] two', 1, null), 4, 'unknown start');
    assert.equal(find('# B\n- [ ] same\n- [ ] two', 1, 3, ['new', ...note]), 5, 'outdated start');
    assert.equal(find('# B\n- [ ] same\n- [ ] two', 1, 3, [...note.slice(0, 5), '- [ ] 2']), null, 'excerpt changed');
    const nested = ['- [ ] p', '    - [ ] kid', '        - [ ] deep'];
    const kid = resolveTaskSource({ text: '- [ ] kid\n    - [ ] deep', lineStart: 0, lineEnd: 1 }, '1');
    assert.equal(locateTask(nested, { ...kid, excerpt: { start: 1 } }), 2, 'indentation removed');
    const twice = ['# A', '- [ ] same', '', '# A', '- [ ] same', ''];
    assert.equal(find('# A\n- [ ] same\n', 1, 3, twice), 4);
    assert.equal(find('# A\n- [ ] same\n', 1, null, twice), null, 'ambiguous');
});
