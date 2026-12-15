'use strict';
const fs = require('node:fs/promises');
const {randomUUID} = require('node:crypto');
const {dateOnly} = require('./assistant-schedule.cjs');

const collectionName = {type:'string', description:'Exact collection name only if typed by the user.'};
const useSelectedCollection = {type:'boolean', description:'True only when the user asks for the current or selected collection.'};
const tool = (name, description, properties, required) => ({type:'function', function:{
  name, description, parameters:{type:'object', properties, required, additionalProperties:false},
}});
const tools = [
  tool('pending_publications', 'Look up pending publications for one calendar day.', {
    date:{type:'string', description:'YYYY-MM-DD'}, collectionName,
    useSelectedCollection,
  }, ['date']),
  tool('preview_collection_schedule', 'Preview rescheduling the pending posts of one collection in post-number order.', {
    start:{type:'string', description:'YYYY-MM-DD for the first post'}, collectionName,
    intervalDays:{type:'integer', description:'Days between posts. Skipping one day means 2. Daily means 1.'},
  }, ['start','intervalDays']),
  tool('preview_unschedule', 'Preview moving scheduled publications of one collection back to Draft and removing their planned dates. Set overdueOnly true when the user names overdue, missed, or past-due posts only. Use for requests like "scheduled posts ko unschedule kar do", "overdue posts ko draft me daal do", or "draft me daal do".', {
    collectionName, useSelectedCollection,
    overdueOnly:{type:'boolean', description:'True only when the user asks to unschedule past-due, missed, or overdue posts only.'},
  }, []),
  tool('list_overdue_publications', 'List all past-due unpublished publications (planned date before today) across collections, optionally for one collection. Use for questions like "kaunsi posts overdue hain" or "kya miss ho gaya".', {
    collectionName, useSelectedCollection,
  }, []),
  tool('preview_overdue_schedule', 'Preview rescheduling only the past-due unpublished posts (planned date before today) of one collection, in post-number order, starting from a date (default today). Use for requests like "miss ho gayi posts aaj se schedule karo" or "overdue posts ko every other day set karo".', {
    start:{type:'string', description:'YYYY-MM-DD for the first overdue post. Default to today.'},
    intervalDays:{type:'integer', description:'Days between posts. Skipping one day means 2. Daily means 1.'},
    collectionName,
  }, ['start','intervalDays']),
  tool('preview_move_date', 'Preview moving already scheduled publications from one calendar day to another, keeping their times. Use for requests like "17 tareekh ki posts 18 pe set kar do" or "move scheduled posts from 17 to 18".', {
    from:{type:'string', description:'YYYY-MM-DD of the day the posts are currently scheduled on.'},
    to:{type:'string', description:'YYYY-MM-DD of the new day.'},
    collectionName, useSelectedCollection,
  }, ['from','to']),
  tool('latest_publication', 'Find the latest published post on a destination and show the other destinations on the same post. Use for questions like "LinkedIn pe last post kab ki thi aur us ke saath aur konsa platform tha?"', {
    destination:{type:'string', description:'Platform type or destination name, e.g. LinkedIn, Facebook, Pinterest, or a named website.'},
    collectionName, useSelectedCollection,
  }, ['destination']),
];
const keyPattern = /^sk-or-[A-Za-z0-9_-]{12,240}$/;

function providerError(code) {
  if (code === 401 || code === 403) return new Error('OpenRouter rejected the key. Check it in Settings.');
  if (code === 429) return new Error('OpenRouter is rate limiting requests. Try again later.');
  return new Error('OpenRouter is temporarily unavailable. Try again later.');
}

async function rewriteKey(file, safeStorage, key) {
  const staged = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(staged, await safeStorage.encryptStringAsync(key), {flag:'wx', mode:0o600});
    await fs.rename(staged, file);
  } catch { /* Keep the old key file if the re-encryption fails. */ }
  finally { await fs.rm(staged, {force:true}).catch(() => {}); }
}

function assistantProvider(file, safeStorage, request = fetch) {
  const canEncrypt = async () => await safeStorage.isAsyncEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text','unknown'].includes(safeStorage.getSelectedStorageBackend()));
  async function readKey() {
    const encrypted = await fs.readFile(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!encrypted) throw new Error('Add your OpenRouter key in Settings to send a message.');
    if (!await canEncrypt()) throw new Error('Secure key storage is unavailable. Unlock your system key store and try again.');
    try {
      const {result:key, shouldReEncrypt} = await safeStorage.decryptStringAsync(encrypted);
      if (shouldReEncrypt) await rewriteKey(file, safeStorage, key);
      if (keyPattern.test(key)) return key;
    } catch { /* Let Settings replace a key that can no longer be read. */ }
    throw new Error('Open Settings and replace the saved OpenRouter key.');
  }
  return {
    async settings() {
      const configured = await fs.stat(file).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
      return {configured, secureStorage:await canEncrypt()};
    },
    async saveKey(value) {
      if (value === '') return fs.rm(file, {force:true});
      const key = typeof value === 'string' ? value.trim() : '';
      if (!keyPattern.test(key)) throw new Error('Enter a valid OpenRouter API key.');
      if (!await canEncrypt()) throw new Error('Secure key storage is unavailable on this device.');
      const staged = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(staged, await safeStorage.encryptStringAsync(key), {flag:'wx', mode:0o600});
        await fs.rename(staged, file);
      } finally { await fs.rm(staged, {force:true}).catch(() => {}); }
    },
    async interpret(messages, currentDay) {
      if (!Array.isArray(messages) || !messages.length || messages.length > 6 ||
          messages.some(message => typeof message !== 'string' || !message.trim() || message.length > 1200 || /sk-or-[a-z0-9_-]{12,}/i.test(message))) {
        throw new Error('Use messages up to 1,200 characters and enter API keys only in Settings.');
      }
      const key = await readKey();
      const body = JSON.stringify({
        model:'openrouter/free', max_tokens:700, tools,
        messages:[{role:'system', content:`You interpret Poster Studio schedule requests. The local date is ${currentDay}.
Understand English and Roman Urdu. "Aaj" is today, "kal" in a future schedule is tomorrow, "parson" in a future schedule is two days from today. "Aik din chor ke" means every other day.
Interpret the latest message. Use earlier user messages to resolve follow-ups such as a correction to the start date.
Call exactly one tool for supported requests. Default to today when no date was given. For rescheduling, default to one post per day when no interval was given. Use preview_unschedule when the user asks to unschedule, unplan, or move scheduled posts back to draft. Set overdueOnly true when they limit the request to overdue, missed, or past-due posts. Use list_overdue_publications when the user asks which posts are past-due, missed, or overdue. Use preview_overdue_schedule only when the user asks to reschedule them; otherwise use preview_collection_schedule.
Use preview_move_date when the user asks to move or set already scheduled posts from one date to another (for example "17 tareekh wali posts 18 pe set kar do"). Resolve day-of-month numbers such as "17 tareekh" with the local date and pass YYYY-MM-DD values.
Omit the collection name unless the user actually typed a specific name. If the user typed a collection name, pass it in collectionName as written, even when a collection is selected in the picker. If a request is unsupported or ambiguous, respond without calling a tool.`},
        ...messages.map(content => ({role:'user',content}))],
      });
      let payload;
      let attempts = 0;
      while (attempts < 3) {
        if (attempts) await new Promise(resolve => setTimeout(resolve, 400 * attempts));
        attempts++;
        let response;
        try {
          response = await request('https://openrouter.ai/api/v1/chat/completions', {
            method:'POST', redirect:'error', signal:AbortSignal.timeout(25000),
            headers:{Authorization:'Bearer ' + key, 'Content-Type':'application/json'}, body,
          });
        } catch { throw new Error('Could not reach OpenRouter. Check your connection and try again.'); }
        if (!response.ok) throw providerError(response.status);
        let parsed;
        try { parsed = await response.json(); }
        catch { parsed = null; }
        const entry = parsed?.choices?.[0];
        const error = parsed?.error ?? entry?.error;
        if (error) throw providerError(error.code);
        if (entry?.message) { payload = parsed; break; }
      }
      const choice = payload?.choices?.[0];
      if (!choice?.message) {
        const error = new Error('Could not read the OpenRouter response. Try again.');
        error.code = 'ASSISTANT_UNREADABLE';
        throw error;
      }
      const calls = choice.message.tool_calls;
      if (!Array.isArray(calls) || calls.length !== 1) return null;
      try {
        const call = calls[0].function;
        const args = JSON.parse(call.arguments);
        if (args.collectionName !== undefined && (typeof args.collectionName !== 'string' || args.collectionName.length > 150)) return null;
        const collection = args.collectionName?.trim() || '';
        if (call.name === 'pending_publications') {
          return {type:'agenda', date:dateOnly(args.date), collection, useSelectedCollection:args.useSelectedCollection === true};
        }
        if (call.name === 'preview_collection_schedule' && Number.isInteger(args.intervalDays)) {
          return {type:'schedule', start:dateOnly(args.start), intervalDays:args.intervalDays, collection};
        }
        if (call.name === 'preview_unschedule') {
          return {type:'unschedule', collection, useSelectedCollection:args.useSelectedCollection === true, overdue:args.overdueOnly === true};
        }
        if (call.name === 'list_overdue_publications') {
          return {type:'overdueList', collection, useSelectedCollection:args.useSelectedCollection === true};
        }
        if (call.name === 'preview_overdue_schedule' && Number.isInteger(args.intervalDays)) {
          return {type:'overdue', start:dateOnly(args.start), intervalDays:args.intervalDays, collection};
        }
        if (call.name === 'preview_move_date') {
          return {type:'moveDate', from:dateOnly(args.from), to:dateOnly(args.to), collection,
            useSelectedCollection:args.useSelectedCollection === true};
        }
        if (call.name === 'latest_publication' && typeof args.destination === 'string' &&
            args.destination.trim() && args.destination.length <= 150) {
          return {type:'history', destination:args.destination.trim(), collection, useSelectedCollection:args.useSelectedCollection === true};
        }
      } catch { /* Unexpected arguments cannot trigger an action. */ }
      return null;
    },
  };
}

module.exports = {assistantProvider};
