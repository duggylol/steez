// AI tools for Twitch's own chat features (what /poll, /prediction, /raid, /commercial, /marker,
// /mod, /vip, /warn, /ban, /timeout, /unban, /clear, /shield, /slow, /followers, /subscribers,
// /emoteonly and /uniquechat do), run through the Twitch API as the streamer. See twitch/native.js.
import * as tw from '../twitch/native.js';
import { normLogin } from '../util.js';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const list = (description, min, max) => ({ type: 'array', items: { type: 'string' }, minItems: min, maxItems: max, description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const NOT_AFFILIATE = /Affiliates and Partners/;

export function createTwitchTools(bot) {
  const run = (name, args) => bot.runAction(name, args);
  const protectedLogins = () => [bot.state?.channel, bot.state?.botLogin, bot.relay?.info?.login].filter(Boolean);
  const target = (username) => {
    const login = normLogin(username);
    if (!login) throw new Error('Which user?');
    if (protectedLogins().includes(login)) throw new Error('Not allowed on the streamer or the bot.');
    return login;
  };

  return [
    {
      name: 'twitch_poll',
      level: 'moderator',
      category: 'twitch',
      description:
        "Twitch's built-in poll (the /poll command): start one, end it, or check the votes. Use this whenever someone asks for a poll. " +
        "Fill in everything yourself: if they didn't give choices, pick 2-5 short, sensible ones from the question and the stream; default to 2 minutes. " +
        "Limits: question 60 characters, choices 25 characters each. If the channel can't run Twitch polls, a Steez chat poll (!vote) starts instead.",
      input: obj(
        {
          action: str('start, end or status', { enum: ['start', 'end', 'status'] }),
          question: str('The question (start)'),
          choices: list('2-5 choices (start)', 2, 5),
          seconds: num('How long voting stays open, 15-1800 (start; default 120)'),
          channel_points_per_vote: num('Optional: let viewers spend this many channel points for extra votes'),
          show_result: bool('end: keep the result on screen (default true)'),
        },
        ['action'],
      ),
      run: async ({ action, question, choices, seconds, channel_points_per_vote, show_result }) => {
        if (action === 'status') return (await tw.currentPoll()) || { poll: 'none' };
        if (action === 'end') return tw.endPoll({ show: show_result !== false });
        try {
          return await tw.startPoll({ title: question, choices, seconds, pointsPerVote: channel_points_per_vote });
        } catch (e) {
          if (!NOT_AFFILIATE.test(e.message)) throw e;
          await run('poll:start', { question, options: choices, seconds });
          return { started: 'Steez chat poll (viewers type !vote <number>)', why: e.message };
        }
      },
    },
    {
      name: 'twitch_prediction',
      level: 'moderator',
      category: 'twitch',
      description:
        "Twitch's built-in channel-points prediction (the /prediction command): start, lock, resolve (pick the winner), cancel (refunds everyone) or check it. " +
        'Fill in the outcomes yourself when not given (e.g. "Yes"/"No" or the likely results); default window 2 minutes. Limits: question 45 characters, 2-10 outcomes of 25 characters. ' +
        "Only resolve or cancel when explicitly asked. If the channel can't run predictions, Steez points bets (!bet) open instead.",
      input: obj(
        {
          action: str('start, lock, resolve, cancel or status', { enum: ['start', 'lock', 'resolve', 'cancel', 'status'] }),
          question: str('The question (start)'),
          outcomes: list('2-10 outcomes (start)', 2, 10),
          seconds: num('How long viewers can predict, 30-1800 (start; default 120)'),
          winner: str('resolve: the winning outcome, by number (1-based) or name'),
        },
        ['action'],
      ),
      run: async ({ action, question, outcomes, seconds, winner }) => {
        if (action === 'status') return (await tw.currentPrediction()) || { prediction: 'none' };
        if (action !== 'start') return tw.settlePrediction({ action, winner });
        try {
          return await tw.startPrediction({ title: question, outcomes, seconds });
        } catch (e) {
          if (!NOT_AFFILIATE.test(e.message)) throw e;
          await run('bets:open', { question, options: outcomes });
          return { started: `Steez points bets (viewers type !bet <option> <amount>)`, why: e.message };
        }
      },
    },
    {
      name: 'twitch_chat_modes',
      level: 'moderator',
      category: 'twitch',
      description:
        'Change Twitch chat modes like the /slow, /followers, /subscribers, /emoteonly, /uniquechat commands. Only send the modes to change. ' +
        'slow_seconds 0 turns slow mode off; followers_minutes -1 turns followers-only off (0 = any follower); chat_delay_seconds 0, 2, 4 or 6.',
      input: obj({
        slow_seconds: num('Slow mode seconds between messages (0 = off)'),
        followers_minutes: num('Followers-only: minimum minutes followed (-1 = off)'),
        subscribers_only: bool('Subscribers-only chat'),
        emote_only: bool('Emote-only chat'),
        unique_chat: bool('Unique chat (no repeated messages)'),
        chat_delay_seconds: num('Delay non-mod messages: 0, 2, 4 or 6 seconds'),
      }),
      run: (a) =>
        tw.setChatModes({
          slowSeconds: a.slow_seconds,
          followersMinutes: a.followers_minutes,
          subscribersOnly: a.subscribers_only,
          emoteOnly: a.emote_only,
          uniqueChat: a.unique_chat,
          chatDelaySeconds: a.chat_delay_seconds,
        }),
    },
    {
      name: 'twitch_shield_mode',
      level: 'moderator',
      category: 'twitch',
      description: "Turn Twitch's Shield Mode on or off (the /shield command) during a hate raid or spam attack.",
      input: obj({ on: bool('true = on, false = off') }, ['on']),
      run: ({ on }) => tw.setShieldMode(on),
    },
    {
      name: 'twitch_moderation',
      level: 'moderator',
      category: 'twitch',
      description:
        'Moderate a viewer like /timeout, /ban, /unban and /warn, or clear all of chat (/clear). Only when the requester explicitly asks, about a specific viewer. ' +
        'Never on the streamer or the bot. Give a short reason. Timeouts default to 10 minutes (max 2 weeks).',
      input: obj(
        {
          action: str('timeout, ban, unban, warn or clear_chat', { enum: ['timeout', 'ban', 'unban', 'warn', 'clear_chat'] }),
          username: str('The viewer (not needed for clear_chat)'),
          seconds: num('timeout: how long, in seconds (default 600)'),
          reason: str('Why (shown to the viewer for warn)'),
        },
        ['action'],
      ),
      run: async ({ action, username, seconds, reason }) => {
        if (action === 'clear_chat') return tw.deleteChat();
        const login = target(username);
        if (action === 'timeout') return tw.ban(login, { seconds: seconds || 600, reason: reason || 'Timed out by the Steez AI' });
        if (action === 'ban') return tw.ban(login, { reason: reason || 'Banned by the Steez AI' });
        if (action === 'unban') return tw.unban(login);
        return tw.warn(login, reason || 'Please follow the chat rules.');
      },
    },
    {
      name: 'twitch_roles',
      level: 'broadcaster',
      category: 'twitch',
      description: 'Make a viewer a moderator or VIP, or take it away (/mod, /unmod, /vip, /unvip). Only when the streamer explicitly asks.',
      input: obj({ action: str('mod, unmod, vip or unvip', { enum: ['mod', 'unmod', 'vip', 'unvip'] }), username: str('The viewer') }, ['action', 'username']),
      run: ({ action, username }) => tw.setRole(action.includes('mod') ? 'mod' : 'vip', target(username), !action.startsWith('un')),
    },
    {
      name: 'twitch_raid',
      level: 'broadcaster',
      category: 'twitch',
      description: 'Raid another channel (/raid) or cancel a raid that is counting down (/unraid). Only when the streamer explicitly asks.',
      input: obj({ action: str('start or cancel', { enum: ['start', 'cancel'] }), channel: str('Channel to raid (start)') }, ['action']),
      run: ({ action, channel }) => (action === 'cancel' ? tw.cancelRaid() : tw.startRaid(normLogin(channel))),
    },
    {
      name: 'twitch_ad',
      level: 'broadcaster',
      category: 'twitch',
      description: 'Run an ad break now (/commercial), 30-180 seconds, only while live and only when the streamer explicitly asks.',
      input: obj({ seconds: num('Ad length: 30, 60, 90, 120, 150 or 180') }, ['seconds']),
      run: ({ seconds }) => tw.runAd(Number(seconds) || 30),
    },
    {
      name: 'twitch_marker',
      level: 'moderator',
      category: 'twitch',
      description: 'Add a stream marker (/marker) at this moment of the live stream, with a short note, so it is easy to find in the VOD.',
      input: obj({ description: str('What happened (up to 140 characters)') }),
      run: ({ description }) => tw.addMarker(description),
    },
  ];
}
