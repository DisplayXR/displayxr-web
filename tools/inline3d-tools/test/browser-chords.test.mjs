// The browser-chords check: a page that claims the DisplayXR Browser's 2D/3D keys
// (Ctrl+Shift+1..4) gets a WARNING, never a failure (the SDK's rule: guidelines, not guardrails).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHORD_PROBE, chordCheck } from '../lib/check/run.mjs';

/** Run the in-page probe against a fake focused element whose keydown handler is `onKey`. */
function runProbe(onKey) {
  const target = { dispatchEvent: (ev) => { onKey(ev); return !ev.defaultPrevented; } };
  class KeyboardEvent {
    constructor(type, init) { Object.assign(this, init, { type, defaultPrevented: false }); }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  }
  // eslint-disable-next-line no-new-func
  return new Function('document', 'KeyboardEvent', `return ${CHORD_PROBE};`)({ activeElement: target }, KeyboardEvent);
}

test('probe: a page that preventDefaults Ctrl+Shift+1 and +3 is reported for both', () => {
  const claimed = runProbe((e) => {
    if (e.ctrlKey && e.shiftKey && (e.code === 'Digit1' || e.code === 'Digit3')) e.preventDefault();
  });
  assert.deepEqual(claimed, [1, 3]);
});

test('probe: a page that ignores the chords claims none', () => {
  assert.deepEqual(runProbe(() => {}), []);
});

test('chordCheck: warn on a claim, pass on none, skip when the probe did not run', () => {
  const w = chordCheck([4]);
  assert.equal(w.status, 'warn');
  assert.match(w.summary, /Ctrl\+Shift\+4/);
  assert.ok(w.hint);
  assert.equal(chordCheck([]).status, 'pass');
  assert.equal(chordCheck(null).status, 'skip');
  assert.equal(chordCheck([1]).id, 'browser-chords');
});
