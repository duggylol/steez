// Pasting a subathon goal list ("5 subs: Spin the wheel", one per line).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { parseGoalList } = require('../src/main/subathon/lib/goalList.cjs');

const PASTED = `HAMATHON SUB GOALS
5 subs: Spin the punishment wheel
10 Subs: Cooking stream
25 Subs: 24 hours awake
50 Subs: One Chip Challenge
75 Subs: Eat an edible
100 Subs: Needle in haystack + 7 more days
150 Subs: $100 gambling segment
200 Subs:  24 hour IRL stream + mukbang of chats choice
250 Subs: Shave head + Platinum dye
300 Subs: Thrift what chat chooses
400 Subs: 24 hour camping stream in winter
500 Subs: Run 5 miles in extreme cold
1000 Subs: Tattoo on stream`;

test('a pasted list becomes a heading and sub goals', () => {
  const { title, goals } = parseGoalList(PASTED);
  assert.equal(title, 'HAMATHON SUB GOALS');
  assert.equal(goals.length, 13);
  assert.deepEqual(goals[0], { target: 5, metric: 'subs', title: 'Spin the punishment wheel' });
  assert.equal(goals[6].title, '$100 gambling segment');
  assert.equal(goals[7].title, '24 hour IRL stream + mukbang of chats choice');
  assert.equal(goals[9].title, 'Thrift what chat chooses');
  assert.equal(goals[12].target, 1000);
  assert.ok(goals.every((g) => g.metric === 'subs'));
});

test('other ways people write goals', () => {
  const { title, goals } = parseGoalList('\n• 1,000 subs - Tattoo\n- 20 - Karaoke\n2k bits: Dye beard\n$50 → Pizza\n3) Wheel spin\njust a note\n');
  assert.equal(title, '');
  assert.deepEqual(goals.map((g) => [g.target, g.metric, g.title]), [
    [3, 'subs', 'Wheel spin'],
    [20, 'subs', 'Karaoke'],
    [50, 'donations', 'Pizza'],
    [1000, 'subs', 'Tattoo'],
    [2000, 'bits', 'Dye beard'],
  ]);
});

test('the goal overlay page exists and reads the public socket', () => {
  const html = fs.readFileSync(new URL('../src/main/subathon/public/goals.html', import.meta.url), 'utf8');
  assert.match(html, /subathon\/public-ws/);
});

test('the countdown overlay page exists and follows the subathon clock', () => {
  const html = fs.readFileSync(new URL('../src/main/subathon/public/countdown.html', import.meta.url), 'utf8');
  assert.match(html, /subathon\/public-ws/);
  assert.match(html, /@property --hue/);
});
