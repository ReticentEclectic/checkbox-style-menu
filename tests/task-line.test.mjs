import test from 'node:test';
import assert from 'node:assert/strict';
import { changeTaskLine, minimalEdit, parseTaskLine, setTaskSymbol } from '../src/task-line.ts';

const DONE = ' ✅ 2026-12-26';

/** A stand-in for Tasks' executeToggleTaskDoneCommand, with a configurable status order. */
const tasksToggle = (next = { ' ': 'x', '/': 'x', 'x': ' ', '-': ' ' }) => line => {
    const match = /^([\s>]*(?:[-*+]|\d+[.)]) +\[)(.)(\] ?)(.*)$/u.exec(line);
    const to = next[match[2]] ?? 'x';
    let rest = match[4].replace(/ [✅❌] [\d-]+/gu, '');
    if (to !== 'x') return match[1] + to + match[3] + rest;
    if (rest.includes('🏁 delete') && !rest.includes('🔁')) return '';
    const done = match[1] + to + match[3] + rest + DONE;
    if (!rest.includes('🔁')) return done;
    const following = match[1] + ' ' + match[3] + rest.replace('12-26', '12-27');
    return rest.includes('🏁 delete') ? following : `${following}\n${done}`;
};

test('recognizes tasks only where Obsidian does', () => {
    for (const line of ['- [ ] a', '\t* [/] a', '12) [x] a', '> - [!] a', '> > + [-] a', '-\t[x] a', '- [ ]']) {
        assert.ok(parseTaskLine(line), line);
    }
    for (const line of ['- [a](https://x.y)', '- [x]foo', '- see 1. [a] x', 'text - [ ] a', '-[ ] a', '> [!note] a', '- [[x]] a']) {
        assert.equal(parseTaskLine(line), null, line);
    }
    assert.equal(parseTaskLine('> - [!] a').symbol, '!');
    assert.equal(setTaskSymbol('> - [ ] [x] a', '/'), '> - [/] [x] a');
    assert.equal(setTaskSymbol('- [x](u)', '/'), null);
});

test('without Tasks only the symbol changes', () => {
    assert.equal(changeTaskLine('-\t[ ]  a ', 'x', null), '-\t[x]  a ');
    assert.equal(changeTaskLine('- [ ] a', '!', tasksToggle()), '- [!] a');
});

test('Tasks adds and removes dates for complete and incomplete', () => {
    for (const from of [' ', '/', '!', '-']) {
        assert.equal(changeTaskLine(`- [${from}] a`, 'x', tasksToggle()), `- [x] a${DONE}`, from);
    }
    assert.equal(changeTaskLine('- [-] a ❌ 2026-12-01', 'x', tasksToggle()), `- [x] a${DONE}`);
    assert.equal(changeTaskLine('- [x] a ✅ 2026-12-01', ' ', tasksToggle()), '- [ ] a');
    assert.equal(changeTaskLine('- [!] a ✅ 2026-12-01', ' ', tasksToggle()), '- [ ] a');
});

test('a custom Tasks status order never changes which state was picked', () => {
    const toggle = tasksToggle({ ' ': '/', '/': 'x', 'x': '-', '-': ' ' });
    assert.equal(changeTaskLine('- [ ] a', 'x', toggle), `- [x] a${DONE}`);
    assert.equal(changeTaskLine('- [x] a', ' ', toggle), '- [ ] a');
    assert.equal(changeTaskLine('- [ ] a', 'x', tasksToggle({ ' ': '/', '/': '-', '-': ' ' })), '- [x] a');
});

test('recurring and delete-on-completion tasks follow Tasks', () => {
    assert.equal(changeTaskLine('- [ ] a 🔁 every day 📅 2026-12-26', 'x', tasksToggle()),
        `- [ ] a 🔁 every day 📅 2026-12-27\n- [x] a 🔁 every day 📅 2026-12-26${DONE}`);
    assert.equal(changeTaskLine('- [ ] a 🏁 delete', 'x', tasksToggle()), '');
    const recurring = '- [ ] a 🔁 every day 🏁 delete 📅 2026-12-26';
    assert.equal(changeTaskLine(recurring, 'x', tasksToggle()), '- [ ] a 🔁 every day 🏁 delete 📅 2026-12-27');
    // A status order that visits [/] first must not be mistaken for the next occurrence
    assert.equal(changeTaskLine(recurring, 'x', tasksToggle({ ' ': '/', '/': 'x' })), '- [ ] a 🔁 every day 🏁 delete 📅 2026-12-27');
});

test('unusable Tasks answers fall back to a plain change', () => {
    assert.equal(changeTaskLine('- [ ] a', 'x', () => { throw new Error('boom'); }), '- [x] a');
    assert.equal(changeTaskLine('- [ ] a', 'x', () => undefined), '- [x] a');
    assert.equal(changeTaskLine('- [ ] a', 'x', () => ''), '- [x] a');
    // Tasks does not parse a tab after the marker and would prepend a second checkbox
    assert.equal(changeTaskLine('-\t[x] a', ' ', () => '- [ ]\t[x] a'), '-\t[ ] a');
    // Lines without the global filter come back reformatted; keep the original spacing
    assert.equal(changeTaskLine('- [ ]  a', 'x', () => '- [x] a'), '- [x]  a');
});

test('minimalEdit touches only what differs', () => {
    assert.deepEqual(minimalEdit('- [ ] a', '- [x] a'), { from: 3, to: 4, insert: 'x' });
    for (const [a, b] of [['- [ ] a', `- [x] a${DONE}`], ['aaa', 'aa'], ['ab', 'ab'], ['- [ ] a', '- [ ] b\n- [x] a']]) {
        const { from, to, insert } = minimalEdit(a, b);
        assert.equal(a.slice(0, from) + insert + a.slice(to), b);
    }
});
