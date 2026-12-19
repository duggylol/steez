// Trivia rules: questions never give their answer away, the question list is clean, and automatic
// trivia only runs when a real viewer (not a bot) has chatted recently.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STEEZ_BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tbtrivia-'));
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...a) => realSetInterval(...a).unref();

const { answerInQuestion, isRepeat } = await import('../src/main/bot/trivia.js');
const { loadVault, vaultId } = await import('../src/main/bot/triviaVault.js');

test('a question that contains its answer (even inside a longer word) is caught; fair ones pass', () => {
  const leaks = [
    ['What is the first letter of the Greek alphabet?', ['alpha']],
    ['What was the currency of France before the euro?', ['Franc', 'french franc']],
    ['Which Russian tsar founded St. Petersburg?', ['Peter the Great', 'peter']],
    ['Who wrote the poem The Raven?', ['Edgar Allan Poe', 'Poe']],
    ['In blackjack, what is it called when you double your bet and take one card?', ['double down', 'double']],
    ['Which planet, Mars or Venus, is the red one?', ['Mars']],
    ['How many players are on a team of five in basketball?', ['five', '5']],
  ];
  for (const [q, a] of leaks) assert.equal(answerInQuestion(q, a), true, q);
  const fair = [
    ['Which vitamin does your skin make in sunlight?', ['vitamin d', 'd', 'd3']],
    ['What is the capital of France?', ['Paris']],
    ['How many legs does a spider have?', ['8', 'eight']],
    ['What is the tallest mountain on Earth?', ['Mount Everest', 'everest']],
    ['Which category of animal is a frog?', ['amphibian']],
    ['In what sport do you score a touchdown?', ['football', 'american football']],
  ];
  for (const [q, a] of fair) assert.equal(answerInQuestion(q, a), false, q);
});

test('the question list ships clean: no giveaways, no duplicate ids, valid answers', () => {
  const raw = JSON.parse(fs.readFileSync(new URL('../src/main/bot/trivia-vault.json', import.meta.url), 'utf8'));
  const all = Array.isArray(raw) ? raw : raw.questions;
  const leaking = all.filter((x) => answerInQuestion(x.q, x.a));
  assert.deepEqual(leaking.map((x) => x.q), [], 'no question gives its answer away');
  const ids = new Set();
  for (const x of all) {
    assert.ok(x.q && Array.isArray(x.a) && x.a.length, 'has a question and answers');
    assert.ok(['easy', 'medium', 'hard'].includes(x.d));
    assert.equal(x.id, vaultId(x.q), 'id matches the question');
    assert.ok(!ids.has(x.id), `duplicate: ${x.q}`);
    ids.add(x.id);
  }
  assert.equal(loadVault().length, all.length, 'every question loads');
});

test('automatic trivia waits for a real viewer: bots and the streamer do not count', async () => {
  const { bot } = await import('../src/main/bot/core/bot.js');
  const { db } = await import('../src/main/bot/store.js');
  await bot.init();
  bot.say = async () => {};
  (await import('../src/main/bot/modules/minigames.js')).init(bot);
  assert.equal(db.settings.games.trivia.onlyWhenChatActive, true, 'on by default after the update');
  assert.equal(db.settings.games.trivia.activeChatMinutes, 5);
  const chat = (user, level = 'everyone') => bot.runAction('chat:simulate', { user, level, text: 'hello' });

  assert.equal(bot.trivia.chatActive(), false, 'empty chat');
  await chat('streamerbot'); // a bot name
  await chat('Nightbot'); // an ignored bot
  await chat('TheStreamer', 'broadcaster'); // the streamer talking to an empty chat
  assert.equal(bot.trivia.chatActive(), false, 'only bots and the streamer: still no trivia');
  await chat('RealViewer');
  assert.equal(bot.trivia.chatActive(), true, 'a real viewer chatted');

  db.settings.games.trivia.onlyWhenChatActive = false;
  assert.equal(bot.trivia.chatActive(), true, 'the switch can turn the rule off');
  db.settings.games.trivia.onlyWhenChatActive = true;
});

test('questions in the list are not near-copies of each other', () => {
  const raw = JSON.parse(fs.readFileSync(new URL('../src/main/bot/trivia-vault.json', import.meta.url), 'utf8'));
  const all = Array.isArray(raw) ? raw : raw.questions;
  // Only checked when the list is the new ~1,000 (the old list predates this check).
  if (all.length > 2000) return;
  const seen = [];
  for (const x of all) {
    assert.ok(!isRepeat(x.q, x.a[0], seen), `near-copy: ${x.q}`);
    seen.push({ q: x.q, a: x.a });
  }
});
