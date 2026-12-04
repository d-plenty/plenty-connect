// All-day events: Plenty Calendar 0.10 sends days as midnight UTC (the last day included); phones before it sent
// their own midnight (first day) and noon (last day). The .ics and Home Assistant read both as the same days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ics, allDayDay } from '../src/download.mjs';

const D = (s) => Date.parse(s);
const days = (e) => ics([{ id: 'x', data: { title: 't', allDay: true, ...e } }]).bytes.toString().match(/DT(?:START|END);VALUE=DATE:(\d+)/g).map((l) => l.slice(-8));

test('an all-day event shows on the same days whichever Calendar sent it', () => {
  // 5 and 6 December
  assert.deepEqual(days({ start: D('2026-12-05T00:00:00Z'), end: D('2026-12-06T00:00:00Z') }), ['20261205', '20261207']);
  // from Brisbane before 0.10: 5 Dec 00:00 local is 4 Dec 14:00 UTC (it showed a day early)
  assert.deepEqual(days({ start: D('2026-12-04T14:00:00Z'), end: D('2026-12-06T02:00:00Z'), tz: 'Australia/Brisbane' }), ['20261205', '20261207']);
  // from Perth, and from somewhere behind UTC
  assert.deepEqual(days({ start: D('2026-12-04T16:00:00Z'), end: D('2026-12-06T04:00:00Z'), tz: 'Australia/Perth' }), ['20261205', '20261207']);
  assert.deepEqual(days({ start: D('2026-12-05T08:00:00Z'), end: D('2026-12-06T20:00:00Z'), tz: 'America/Los_Angeles' }), ['20261205', '20261207']);
  // one day
  assert.deepEqual(days({ start: D('2026-12-05T00:00:00Z') }), ['20261205', '20261206']);
});

test('a day with an unknown time zone is read in UTC, and midnight UTC is left as it is', () => {
  assert.equal(allDayDay(D('2026-12-04T14:00:00Z'), 'Not/AZone'), D('2026-12-04T00:00:00Z'));
  assert.equal(allDayDay(D('2026-12-05T00:00:00Z'), 'Australia/Brisbane'), D('2026-12-05T00:00:00Z'));
});
