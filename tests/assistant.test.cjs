'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {Workspace} = require('../app/workspace.cjs');
const {schedulePreview, overduePreview, unschedulePreview, moveDatePreview, findCollection, latestPublication} = require('../app/assistant-schedule.cjs');
const {assistantProvider} = require('../app/assistant-provider.cjs');

async function temporaryDirectory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'poster-assistant-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  return root;
}

test('bulk preview follows post order, preserves times and skips a published destination', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null,{
    name:'Story posters', destinations:[{type:'facebook'},{type:'pinterest'}],
  })).collections;
  const [facebook, pinterest] = collection.destinations;
  const planned = id => ({id, selected:true, status:'scheduled', planned:'2026-11-27T09:30'});
  const [first] = (await store.saveItem(collection.id,{
    title:'First', records:[planned(facebook.id), planned(pinterest.id)],
  })).collections[0].items;
  await store.setPublication(collection.id, first.id, facebook.id, 'published', '2026-11-27T10:05');
  await store.saveItem(collection.id,{title:'Unscheduled draft', records:[{id:facebook.id, selected:true,status:'draft'}]});
  const [third] = (await store.saveItem(collection.id,{
    title:'Third', records:[planned(facebook.id),{id:pinterest.id,selected:true,status:'ready'}],
  })).collections[0].items;
  const options = {collectionId:collection.id, start:'2026-11-30', intervalDays:2};
  const original = store.state();
  const preview = schedulePreview(original, options);
  assert.equal(findCollection(original, '', 'story posters'), collection.id);
  assert.equal(preview.postCount, 2);
  assert.deepEqual(preview.rows.map(row => [row.number,row.destination,row.planned]),[
    [1,'Pinterest','2026-11-30T09:30'],
    [3,'Facebook','2026-12-02T09:30'],
    [3,'Pinterest','2026-12-02'],
  ]);
  assert.deepEqual(store.state(), original);
  const saved = await store.applyAssistantSchedule(options, preview);
  const items = saved.collections[0].items;
  assert.deepEqual(items.find(item => item.id === first.id).records[0],
    original.collections[0].items.find(item => item.id === first.id).records[0]);
  assert.equal(items.find(item => item.id === third.id).records[1].status, 'scheduled');
  assert.deepEqual(schedulePreview(saved, options).rows, []);
  await assert.rejects(store.applyAssistantSchedule(options, preview), /schedule changed/);
  const reopened = new Workspace(store.root);
  await reopened.init();
  assert.deepEqual(reopened.state(), saved);
});

test('a conflicting edit between preview and confirmation prevents the entire update', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {name:'Calendar', destinations:[{type:'facebook'}]})).collections;
  const [destination] = collection.destinations;
  for (const title of ['First','Second']) {
    await store.saveItem(collection.id, {title, records:[{id:destination.id,selected:true,status:'scheduled',planned:'2026-11-28'}]});
  }
  const options = {collectionId:collection.id,start:'2026-12-01',intervalDays:2};
  const before = store.state();
  const preview = schedulePreview(before, options);
  const [last] = before.collections[0].items;
  const current = await store.setPublication(collection.id,last.id,destination.id,'plan','2026-12-02');
  await assert.rejects(store.applyAssistantSchedule(options, preview), /schedule changed/);
  assert.deepEqual(store.state(), current);
});

test('overdue preview reschedules only past-due pending posts from the start date', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {
    name:'Story posters', destinations:[{type:'facebook'},{type:'pinterest'}],
  })).collections;
  const [facebook, pinterest] = collection.destinations;
  await store.saveItem(collection.id, {title:'Missed', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-10T09:30'},
    {id:pinterest.id, selected:true, status:'scheduled', planned:'2026-12-11'},
  ]});
  await store.saveItem(collection.id, {title:'Future', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-20T08:00'},
  ]});
  await store.saveItem(collection.id, {title:'Already published', records:[
    {id:facebook.id, selected:true, status:'published', planned:'2026-12-01T07:00', published:'2026-12-01T07:05'},
  ]});
  const options = {mode:'overdue', collectionId:collection.id, start:'2026-12-15', intervalDays:2, currentDay:'2026-12-15'};
  const original = store.state();
  const preview = overduePreview(original, options);
  assert.deepEqual(preview.rows.map(row => [row.title,row.destination,row.before,row.planned]), [
    ['Missed','Facebook','2026-12-10T09:30','2026-12-15T09:30'],
    ['Missed','Pinterest','2026-12-11','2026-12-15'],
  ]);
  assert.deepEqual(overduePreview({...original, collections:[{...collection,
    items:collection.items.map(item => item.title === 'Missed' ? {...item, archived:true} : item)}]}, options).rows, []);
  const saved = await store.applyAssistantSchedule(options, preview);
  const missed = saved.collections[0].items.find(item => item.title === 'Missed');
  assert.deepEqual(missed.records.map(record => [record.id,record.status,record.planned]), [
    [facebook.id,'scheduled','2026-12-15T09:30'],
    [pinterest.id,'scheduled','2026-12-15'],
  ]);
  const future = saved.collections[0].items.find(item => item.title === 'Future');
  assert.equal(future.records[0].planned, '2026-12-20T08:00');
  assert.deepEqual(overduePreview(saved, options).rows, []);
  await assert.rejects(store.applyAssistantSchedule(options, preview), /schedule changed/);
});

test('OpenRouter maps overdue reschedule requests to the overdue tool', async t => {
  const root = await temporaryDirectory(t);
  const file = path.join(root, 'openrouter-key.enc');
  const key = 'sk-or-test-' + 'b'.repeat(24);
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  let seen;
  const provider = assistantProvider(file, safeStorage, async (url, options) => {
    seen = JSON.parse(options.body).tools.map(tool => tool.function.name);
    return Response.json({choices:[{message:{tool_calls:[{function:{
      name:'preview_overdue_schedule',
      arguments:JSON.stringify({start:'2026-12-15', intervalDays:2, collectionName:'Stories'}),
    }}]}}]});
  });
  await provider.saveKey(key);
  assert.deepEqual(await provider.interpret(['miss ho gayi posts har doosre din lagao'], '2026-12-15'),
    {type:'overdue', start:'2026-12-15', intervalDays:2, collection:'Stories'});
  assert.ok(seen.includes('preview_overdue_schedule'));
});

test('OpenRouter maps overdue list questions to the overdue list tool', async t => {
  const root = await temporaryDirectory(t);
  const file = path.join(root, 'openrouter-key.enc');
  const key = 'sk-or-test-' + 'c'.repeat(24);
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  const provider = assistantProvider(file, safeStorage, async (url, options) => {
    const names = JSON.parse(options.body).tools.map(tool => tool.function.name);
    assert.ok(names.includes('list_overdue_publications'));
    return Response.json({choices:[{message:{tool_calls:[{function:{
      name:'list_overdue_publications', arguments:JSON.stringify({collectionName:'Stories'}),
    }}]}}]});
  });
  await provider.saveKey(key);
  assert.deepEqual(await provider.interpret(['kaunsi posts overdue hain'], '2026-12-15'),
    {type:'overdueList', collection:'Stories', useSelectedCollection:false});
});

test('unschedule preview moves scheduled posts to draft and clears their planned dates', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {
    name:'Story posters', destinations:[{type:'facebook'},{type:'pinterest'}],
  })).collections;
  const [facebook, pinterest] = collection.destinations;
  await store.saveItem(collection.id, {title:'Planned', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-15T09:30'},
    {id:pinterest.id, selected:true, status:'scheduled', planned:'2026-12-16'},
  ]});
  await store.saveItem(collection.id, {title:'Published', records:[
    {id:facebook.id, selected:true, status:'published', planned:'2026-12-01T07:00', published:'2026-12-01T07:05'},
  ]});
  const options = {collectionId:collection.id};
  const original = store.state();
  const preview = unschedulePreview(original, options);
  assert.deepEqual(preview.rows.map(row => [row.title,row.destination,row.before,row.planned]), [
    ['Planned','Facebook','2026-12-15T09:30',''],
    ['Planned','Pinterest','2026-12-16',''],
  ]);
  const saved = await store.applyAssistantUnschedule(options, preview);
  const planned = saved.collections[0].items.find(item => item.title === 'Planned');
  assert.deepEqual(planned.records.map(record => [record.id,record.status,record.planned]), [
    [facebook.id,'draft',''],
    [pinterest.id,'draft',''],
  ]);
  const published = saved.collections[0].items.find(item => item.title === 'Published');
  assert.equal(published.records[0].status, 'published');
  assert.equal(published.records[0].planned, '2026-12-01T07:00');
  assert.deepEqual(unschedulePreview(saved, options).rows, []);
  await assert.rejects(store.applyAssistantUnschedule(options, preview), /schedule changed/);
});

test('OpenRouter maps unschedule requests to the unschedule tool', async t => {
  const root = await temporaryDirectory(t);
  const file = path.join(root, 'openrouter-key.enc');
  const key = 'sk-or-test-' + 'd'.repeat(24);
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  const provider = assistantProvider(file, safeStorage, async (url, options) => {
    const body = JSON.parse(options.body);
    assert.ok(body.tools.some(tool => tool.function.name === 'preview_unschedule'));
    const overdue = body.messages.at(-1).content.includes('overdue');
    return Response.json({choices:[{message:{tool_calls:[{function:{
      name:'preview_unschedule', arguments:JSON.stringify(overdue ? {overdueOnly:true} : {}),
    }}]}}]});
  });
  await provider.saveKey(key);
  assert.deepEqual(await provider.interpret(['scheduled posts ko draft me daal do'], '2026-12-15'),
    {type:'unschedule', collection:'', useSelectedCollection:false, overdue:false});
  assert.deepEqual(await provider.interpret(['overdue posts ko unschedule kar do'], '2026-12-15'),
    {type:'unschedule', collection:'', useSelectedCollection:false, overdue:true});
});

test('unschedule preview with overdueOnly skips future scheduled posts', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {
    name:'Story posters', destinations:[{type:'facebook'}],
  })).collections;
  const [facebook] = collection.destinations;
  await store.saveItem(collection.id, {title:'Missed', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-10T09:30'},
  ]});
  await store.saveItem(collection.id, {title:'Future', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-20T08:00'},
  ]});
  await store.saveItem(collection.id, {title:'Today', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-15T10:00'},
  ]});
  const options = {collectionId:collection.id, overdueOnly:true, currentDay:'2026-12-15'};
  const preview = unschedulePreview(store.state(), options);
  assert.deepEqual(preview.rows.map(row => [row.title,row.before]), [['Missed','2026-12-10T09:30']]);
  const saved = await store.applyAssistantUnschedule(options, preview);
  const status = title => saved.collections[0].items.find(item => item.title === title).records[0];
  assert.deepEqual([status('Missed').status,status('Missed').planned], ['draft','']);
  assert.deepEqual([status('Future').status,status('Future').planned], ['scheduled','2026-12-20T08:00']);
  assert.deepEqual([status('Today').status,status('Today').planned], ['scheduled','2026-12-15T10:00']);
  await assert.rejects(store.applyAssistantUnschedule(options, preview), /schedule changed/);
});

test('latest platform publication uses publication dates and returns the same post’s other destinations', () => {
  const linkedin = {id:'linkedin', type:'linkedin', name:'LinkedIn Profile'};
  const site = {id:'site', type:'website', name:'HeyZain'};
  const entry = (id, status, published, planned = '') => ({id, selected:true, status, published, planned});
  const post = (id, records, archived = false) => ({id, title:id, records, archived});
  const data = {collections:[
    {id:'stories',name:'Stories',destinations:[site],items:[]},
    {id:'portfolio',name:'Portfolio',destinations:[linkedin,site],items:[
      post('Recent draft',[entry('linkedin','scheduled','','2026-12-09')]),
      post('Archived post',[entry('linkedin','published','2026-12-08')], true),
      post('Older post',[entry('linkedin','published','2026-11-26','2026-12-08')]),
      post('Last LinkedIn post',[entry('linkedin','published','2026-11-27T09:00'),entry('site','scheduled','','2026-11-29')]),
    ]},
  ]};
  const {post:latest} = latestPublication(data,'','LinkedIn');
  assert.equal(latest.title,'Last LinkedIn post');
  assert.equal(latest.date,'2026-11-27T09:00');
  assert.equal(latest.actual,true);
  assert.deepEqual(latest.others,[{id:'site',name:'HeyZain',status:'scheduled',published:''}]);
  assert.equal(latestPublication(data,'stories','LinkedIn').post,null);
  assert.deepEqual(latestPublication(data,'portfolio','LinkedIn Profile').post,latest);
});

test('OpenRouter interprets user messages without receiving stored workspace data', async t => {
  const root = await temporaryDirectory(t);
  const file = path.join(root, 'openrouter-key.enc');
  const key = 'sk-or-test-' + 'a'.repeat(24);
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  let requests = 0;
  const provider = assistantProvider(file, safeStorage, async (url, options) => {
    requests++;
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    assert.equal(options.redirect, 'error');
    const {messages,model} = JSON.parse(options.body);
    assert.equal(model, 'openrouter/free');
    if (requests === 3) return Response.json({error:{code:429,message:'Provider rate limit'}});
    const asksForHistory = requests === 2;
    assert.deepEqual(messages.slice(1), [{role:'user',content:asksForHistory ? 'LinkedIn pe last post kab ki thi?' : 'Aaj kya post karna hai?'}]);
    assert.match(messages[0].content, /2026-11-28/);
    return Response.json({choices:[{message:{tool_calls:[{function:{
      name:asksForHistory ? 'latest_publication' : 'pending_publications',
      arguments:JSON.stringify(asksForHistory ? {destination:'LinkedIn'} : {date:'2026-11-28'}),
    }}]}}]});
  });
  assert.deepEqual(await provider.settings(), {configured:false,secureStorage:true});
  await provider.saveKey(key);
  assert.deepEqual(await provider.settings(), {configured:true,secureStorage:true});
  assert.notEqual(await fs.readFile(file,'utf8'), key);
  assert.deepEqual(await provider.interpret(['Aaj kya post karna hai?'],'2026-11-28'),
    {type:'agenda',date:'2026-11-28',collection:'',useSelectedCollection:false});
  assert.deepEqual(await provider.interpret(['LinkedIn pe last post kab ki thi?'],'2026-11-28'),
    {type:'history',destination:'LinkedIn',collection:'',useSelectedCollection:false});
  await assert.rejects(provider.interpret(['Today?'], '2026-11-28'), /rate limiting/);
  await assert.rejects(provider.interpret([key], '2026-11-28'), /only in Settings/);
  await provider.saveKey('');
  await assert.rejects(provider.interpret(['Today?'], '2026-11-28'), /Add your OpenRouter key/);
  assert.equal(requests, 3);
});

test('findCollection uses the picker selection and tolerates name variants', () => {
  const data = {collections:[
    {id:'one', name:'Zavi, Mira and Pip', archived:false},
    {id:'two', name:'Ordinary in Ink', archived:false},
  ]};
  assert.equal(findCollection(data, 'one', ''), 'one');
  assert.equal(findCollection(data, '', 'Zavi, Mira and Pip'), 'one');
  assert.equal(findCollection(data, '', 'zavi mira and pip collection'), 'one');
  assert.equal(findCollection(data, '', 'Zavi, Mira & Pip'), 'one');
  assert.equal(findCollection(data, '', 'Ordinary'), 'two');
  assert.throws(() => findCollection(data, '', 'Missing'), /Could not find that collection/);
  assert.throws(() => findCollection(data, '', ''), /Choose a collection/);
});

test('OpenRouter retries once when a response has no message', async t => {
  const file = path.join(await temporaryDirectory(t), 'key.enc');
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  let requests = 0;
  const provider = assistantProvider(file, safeStorage, async () => {
    requests++;
    if (requests === 1) return Response.json({choices:[]});
    return Response.json({choices:[{message:{tool_calls:[{function:{
      name:'preview_unschedule', arguments:JSON.stringify({overdueOnly:true}),
    }}]}}]});
  });
  await provider.saveKey('sk-or-testkey1234567890');
  assert.deepEqual(await provider.interpret(['overdue posts unschedule kar do'], '2026-12-15'),
    {type:'unschedule', collection:'', useSelectedCollection:false, overdue:true});
  assert.equal(requests, 2);
});

test('localIntent handles unschedule requests when the model returns no tool call', () => {
  const {localIntent} = require('../app/assistant-schedule.cjs');
  assert.deepEqual(localIntent('unshedule kr do sari posts ko jo overdue hain'),
    {type:'unschedule', collection:'', useSelectedCollection:true, overdue:true});
  assert.deepEqual(localIntent('scheduled posts ko draft me daal do'),
    {type:'unschedule', collection:'', useSelectedCollection:true, overdue:false});
  assert.equal(localIntent('Aaj kya post karna hai?'), null);
  assert.equal(localIntent('overdue posts dikhao'), null);
});

test('move date preview moves scheduled posts from one day to another and keeps their times', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {
    name:'Story posters', destinations:[{type:'facebook'},{type:'pinterest'}],
  })).collections;
  const [facebook, pinterest] = collection.destinations;
  await store.saveItem(collection.id, {title:'On 17', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-17T09:30'},
    {id:pinterest.id, selected:true, status:'scheduled', planned:'2026-12-18'},
  ]});
  await store.saveItem(collection.id, {title:'Published on 17', records:[
    {id:facebook.id, selected:true, status:'published', planned:'2026-12-17T07:00', published:'2026-12-17T07:05'},
  ]});
  const options = {collectionId:'', from:'2026-12-17', to:'2026-12-18'};
  const original = store.state();
  const preview = moveDatePreview(original, options);
  assert.deepEqual(preview.rows.map(row => [row.title,row.destination,row.before,row.planned]), [
    ['On 17','Facebook','2026-12-17T09:30','2026-12-18T09:30'],
  ]);
  assert.equal(preview.postCount, 1);
  const saved = await store.applyAssistantMove(options, preview);
  const moved = saved.collections[0].items.find(item => item.title === 'On 17');
  assert.deepEqual(moved.records.map(record => [record.id,record.status,record.planned]), [
    [facebook.id,'scheduled','2026-12-18T09:30'],
    [pinterest.id,'scheduled','2026-12-18'],
  ]);
  assert.deepEqual(moveDatePreview(saved, options).rows, []);
  assert.deepEqual(moveDatePreview(saved, {...options, from:'2026-12-18', to:'2026-12-17'}).rows.length, 2);
  await assert.rejects(store.applyAssistantMove(options, preview), /schedule changed/);
});

test('OpenRouter maps move date requests to the move date tool', async t => {
  const file = path.join(await temporaryDirectory(t), 'key.enc');
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  const provider = assistantProvider(file, safeStorage, async (url, options) => {
    const names = JSON.parse(options.body).tools.map(tool => tool.function.name);
    assert.ok(names.includes('preview_move_date'));
    return Response.json({choices:[{message:{tool_calls:[{function:{
      name:'preview_move_date', arguments:JSON.stringify({from:'2026-12-17', to:'2026-12-18'}),
    }}]}}]});
  });
  await provider.saveKey('sk-or-testkey1234567890');
  assert.deepEqual(await provider.interpret(['jo posts 17 tareekh k liye scheduled hain un ko 18 pe set kr do'], '2026-12-15'),
    {type:'moveDate', from:'2026-12-17', to:'2026-12-18', collection:'', useSelectedCollection:false});
});

test('OpenRouter retries empty responses up to three attempts', async t => {
  const file = path.join(await temporaryDirectory(t), 'key.enc');
  const safeStorage = {
    isAsyncEncryptionAvailable:async () => true,
    getSelectedStorageBackend:() => 'gnome_libsecret',
    encryptStringAsync:async value => Buffer.from(value).reverse(),
    decryptStringAsync:async bytes => ({result:Buffer.from(bytes).reverse().toString(), shouldReEncrypt:false}),
  };
  let requests = 0;
  const provider = assistantProvider(file, safeStorage, async () => {
    requests++;
    return Response.json({choices:[]});
  });
  await provider.saveKey('sk-or-testkey1234567890');
  await assert.rejects(provider.interpret(['anything'], '2026-12-15'),/Could not read the OpenRouter response/);
  assert.equal(requests, 3);
});

test('localIntent handles move date requests when the model returns no tool call', () => {
  const {localIntent} = require('../app/assistant-schedule.cjs');
  assert.deepEqual(localIntent('jo posts 17 tareekh k liye schudle hain un ko 18 pe set kr do', '2026-12-15'),
    {type:'moveDate', from:'2026-12-17', to:'2026-12-18', collection:'', useSelectedCollection:false});
  assert.equal(localIntent('move posts from 17 to 18', '2026-12-15').type, 'moveDate');
  assert.equal(localIntent('2 posts schedule karo', '2026-12-15'), null);
});

test('assistant schedule and unschedule changes can be undone', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {
    name:'Story posters', destinations:[{type:'facebook'}],
  })).collections;
  const [facebook] = collection.destinations;
  await store.saveItem(collection.id, {title:'Planned', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-15T09:30'},
  ]});
  const unscheduleOptions = {collectionId:collection.id};
  const unscheduled = await store.applyAssistantPreview('unschedule', unscheduleOptions,
    unschedulePreview(store.state(), unscheduleOptions));
  assert.deepEqual([unscheduled.undo.length, unscheduled.state.collections[0].items[0].records[0].status], [1,'draft']);
  const backToScheduled = await store.applyAssistantUndo(unscheduled.undo);
  const restored = backToScheduled.collections[0].items[0].records[0];
  assert.deepEqual([restored.status, restored.planned], ['scheduled','2026-12-15T09:30']);
  const scheduleOptions = {collectionId:collection.id, start:'2026-12-20', intervalDays:2};
  const scheduled = await store.applyAssistantPreview('schedule', scheduleOptions,
    schedulePreview(store.state(), scheduleOptions));
  assert.equal(scheduled.state.collections[0].items[0].records[0].planned, '2026-12-20T09:30');
  const backToOriginal = await store.applyAssistantUndo(scheduled.undo);
  const original = backToOriginal.collections[0].items[0].records[0];
  assert.deepEqual([original.status, original.planned], ['scheduled','2026-12-15T09:30']);
  assert.throws(() => store.applyAssistantUndo([]), /can no longer be undone/);
});

test('assistant move undo restores the earlier date and rejects conflicting edits', async t => {
  const store = new Workspace(await temporaryDirectory(t));
  await store.init();
  const [collection] = (await store.saveCollection(null, {
    name:'Story posters', destinations:[{type:'facebook'}],
  })).collections;
  const [facebook] = collection.destinations;
  const [item] = (await store.saveItem(collection.id, {title:'On 17', records:[
    {id:facebook.id, selected:true, status:'scheduled', planned:'2026-12-17T09:30'},
  ]})).collections[0].items;
  const options = {collectionId:'', from:'2026-12-17', to:'2026-12-18'};
  const applied = await store.applyAssistantPreview('move', options, moveDatePreview(store.state(), options));
  assert.equal(applied.state.collections[0].items[0].records[0].planned, '2026-12-18T09:30');
  const undone = await store.applyAssistantUndo(applied.undo);
  assert.equal(undone.collections[0].items[0].records[0].planned, '2026-12-17T09:30');
  const reapplied = await store.applyAssistantPreview('move', options, moveDatePreview(store.state(), options));
  const edited = await store.setPublication(collection.id, item.id, facebook.id, 'plan', '2026-12-19T11:00');
  await assert.rejects(store.applyAssistantUndo(reapplied.undo), /changed after the assistant update/);
  assert.deepEqual(store.state(), edited);
});
