// 0.9.7: an all-day event keeps the day it ends on (the way phones and Home Assistant's are kept), so a one-day event
// from a calendar link isn't shown as two days, and a calendar file written for it says the day after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ics } from '../src/download.mjs';

const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));

test('a one-day all-day event is written with DTEND the day after', () => {
  const out = ics([{ id: 'e1', data: { title: 'Term 4 ends', start: day('20261216'), end: day('20261216'), allDay: true } }]).bytes.toString();
  assert.match(out, /DTSTART;VALUE=DATE:20261216/);
  assert.match(out, /DTEND;VALUE=DATE:20261217/);
});

test('a three-day all-day event ends the day after its last day; no end means one day', () => {
  const out = ics([{ id: 'e2', data: { title: 'Camping', start: day('20261227'), end: day('20261229'), allDay: true } }]).bytes.toString();
  assert.match(out, /DTEND;VALUE=DATE:20261230/);
  const one = ics([{ id: 'e3', data: { title: 'Bins', start: day('20261201'), end: null, allDay: true } }]).bytes.toString();
  assert.match(one, /DTEND;VALUE=DATE:20261202/);
});
