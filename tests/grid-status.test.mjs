import test from 'node:test';
import assert from 'node:assert/strict';
import { bindGridStatus, gridStatus } from '../src/grid-status.ts';

const todo = { symbol: ' ', description: 'To-do' };
const done = { symbol: 'x', description: 'Done' };
const important = { symbol: '!', description: 'Important' };
const registry = [todo, done, important];

test('only the preview defaults to the first enabled style', () => {
    assert.equal(gridStatus(null, done, registry), done);
    assert.equal(gridStatus(' ', done, registry), todo);
    assert.equal(gridStatus('!', todo, registry), important);
    assert.deepEqual(gridStatus('X', todo, registry), { symbol: 'X', description: '' });
});

test('leaving a hovered item restores focus, then the original task', () => {
    let status;
    const bind = bindGridStatus(important, style => { status = style; });
    const a = new EventTarget();
    const b = new EventTarget();
    bind(a, done);
    bind(b, todo);
    assert.equal(status, important);
    a.dispatchEvent(new Event('focusin'));
    assert.equal(status, done);
    b.dispatchEvent(new Event('mouseenter'));
    assert.equal(status, todo);
    b.dispatchEvent(new Event('mouseleave'));
    assert.equal(status, done);
    a.dispatchEvent(new Event('focusout'));
    assert.equal(status, important);
});

test('leaving keyboard focus restores the hovered item', () => {
    let status;
    const bind = bindGridStatus(important, style => { status = style; });
    const a = new EventTarget();
    const b = new EventTarget();
    bind(a, done);
    bind(b, todo);
    a.dispatchEvent(new Event('mouseenter'));
    b.dispatchEvent(new Event('focusin'));
    assert.equal(status, todo);
    b.dispatchEvent(new Event('focusout'));
    assert.equal(status, done);
    a.dispatchEvent(new Event('mouseleave'));
    assert.equal(status, important);
});
