'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Workspace} = require('../app/workspace.cjs');
const {entryFormat, readEntryFile, previewEntries} = require('../app/json-entry.cjs');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/ngAAAABJRU5ErkJggg==','base64');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'poster-json-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const store = new Workspace(path.join(root,'workspace'));
  await store.init();
  const [initial] = (await store.saveCollection(null,{name:'Series'})).collections;
  await store.addDestination(initial.id,'facebook');
  await store.addDestination(initial.id,'instagram');
  const added = await store.addDestination(initial.id,'website',{name:'Portfolio',url:'https://example.com/'});
  const website = added.collections[0].destinations.find(destination => destination.type === 'website');
  await store.changeField(initial.id,website.id,null,'save',{label:'Alt text',type:'text',required:true});
  const [collection] = store.state().collections;
  return {root,store,collection};
}

test('JSON format lists destinations, fields and required flags, and reads back from a file', async t => {
  const {root,collection} = await fixture(t);
  const format = entryFormat(collection);
  assert.equal(format.format,'poster-studio-entry');
  assert.equal(format.version,1);
  assert.equal(format.collection.id,collection.id);
  assert.deepEqual(format.destinations.map(destination => destination.type),['facebook','instagram','website']);
  const instagram = format.destinations.find(destination => destination.type === 'instagram');
  assert.deepEqual(instagram.fields.map(field => field.key),['Caption','Hashtags','Image']);
  assert.equal(instagram.fields.find(field => field.key === 'Image').type,'file');
  assert.match(instagram.fields.find(field => field.key === 'Image').accepts,/shared/);
  assert.equal(format.destinations.find(destination => destination.type === 'website').fields[0].required,true);
  const [example] = format.entries;
  assert.equal(example.destinations.find(entry => entry.destination === 'Instagram').status,'draft');
  assert.deepEqual(Object.keys(example.destinations.find(entry => entry.destination === 'Instagram').fields),
    ['Caption','Hashtags','Image']);

  const file = path.join(root,'format.json');
  await fs.writeFile(file,JSON.stringify(format));
  const [entry] = await readEntryFile(file);
  assert.equal(entry.title,'');
  await fs.writeFile(file,JSON.stringify({format:'poster-studio-entry',version:1,entry:{title:'Single'}}));
  await assert.rejects(readEntryFile(file),/Add an "entries" array/);
  await fs.writeFile(file,JSON.stringify([{title:'One'},{title:'Two'}]));
  assert.equal((await readEntryFile(file)).length,2);
});

test('JSON entries resolve image paths, fill destination fields and import as drafts', async t => {
  const {root,store,collection} = await fixture(t);
  const folder = path.join(root,'Artwork files');
  await fs.mkdir(folder);
  const shared = path.join(folder,'shared.png');
  const alt = path.join(folder,'alt one.png');
  await fs.writeFile(shared,png);
  await fs.writeFile(alt,png);
  const file = path.join(root,'entries.json');
  await fs.writeFile(file,JSON.stringify({
    format:'poster-studio-entry',version:1,
    entries:[{
      title:'Launch day',artwork:'Artwork files/shared.png',master:'Master copy',notes:'Notes',
      destinations:[
        {destination:'Instagram',fields:{Caption:'First post',Hashtags:'launch, art',Image:'Artwork files/alt one.png'}},
        {destination:'Portfolio',fields:{'Alt text':'Portfolio image'}},
      ],
    }],
  }));
  const entries = await readEntryFile(file);
  const session = {collection,entries,root,staged:new Set()};
  const {rows,drafts} = await previewEntries(store,session);
  assert.deepEqual(rows[0].errors,[]);
  assert.equal(session.staged.size,2);
  await fs.unlink(shared);
  await fs.unlink(alt);
  const {collections:[saved]} = await store.importDrafts(collection.id,drafts,collection.destinations);
  const [item] = saved.items;
  assert.equal(item.title,'Launch day');
  assert.equal(item.master,'Master copy');
  const [,instagram,website] = collection.destinations;
  const instagramRecord = item.records.find(record => record.id === instagram.id);
  assert.equal(instagramRecord.values[instagram.fields[0].id],'First post');
  assert.deepEqual(instagramRecord.values[instagram.fields[1].id],['launch','art']);
  assert.match(instagramRecord.values[instagram.fields[2].id].name,/alt one\.png$/);
  const websiteRecord = item.records.find(record => record.id === website.id);
  assert.equal(websiteRecord.values[website.fields[0].id],'Portfolio image');
  assert.deepEqual(await fs.readFile(await store.assetFile(item.artwork)),png);
  assert.deepEqual(await fs.readdir(store.staging),[]);
});

test('JSON preview reports format, destination, field, required and path errors', async t => {
  const {root,store,collection} = await fixture(t);
  const entries = [
    {title:'',destinations:[]},
    {title:'Wrong place',destinations:[{destination:'TikTok',fields:{}}]},
    {title:'Unknown field',destinations:[{destination:'Instagram',fields:{Headline:'x'}}]},
    {title:'Needs alt',stage:'ready',destinations:[{destination:'Portfolio',status:'ready',fields:{}}]},
    {title:'Bad file',destinations:[{destination:'Instagram',fields:{Image:'../outside.png'}}]},
    {title:'Missing file',destinations:[{destination:'Instagram',fields:{Image:'missing.png'}}]},
    {title:'No plan',destinations:[{destination:'Instagram',status:'scheduled',fields:{}}]},
  ];
  const file = path.join(root,'entries.json');
  await fs.writeFile(file,JSON.stringify({format:'poster-studio-entry',version:1,entries}));
  const parsed = await readEntryFile(file);
  const {rows,drafts} = await previewEntries(store,{collection,entries:parsed,root,staged:new Set()});
  assert.deepEqual(drafts,[]);
  assert.match(rows[0].errors.join(' '),/Post title is required/);
  assert.match(rows[1].errors.join(' '),/Unknown destination: TikTok/);
  assert.match(rows[2].errors.join(' '),/unknown field "Headline"\. Available: Caption, Hashtags, Image/);
  assert.match(rows[3].errors.join(' '),/Alt text is required/);
  assert.match(rows[4].errors.join(' '),/Relative paths must stay inside/);
  assert.match(rows[5].errors.join(' '),/File not found/);
  assert.match(rows[6].errors.join(' '),/Pick a planned date for Instagram/);

  await store.changeDestination(collection.id,collection.destinations[0].id,{enabled:false});
  const {rows:[disabled]} = await previewEntries(store,{collection:store.state().collections[0],
    entries:[{title:'Off',destinations:[{destination:'Facebook',fields:{}}]}],root,staged:new Set()});
  assert.match(disabled.errors.join(' '),/Facebook is disabled/);

  await assert.rejects(readEntryFile(path.join(root,'missing.json')),/ENOENT|no such file/i);
  await fs.writeFile(file,'{"format":"other"}');
  await assert.rejects(readEntryFile(file),/not a Poster Studio entry format/);
  await fs.writeFile(file,'{');
  await assert.rejects(readEntryFile(file),/valid JSON/);
  await fs.writeFile(file,'{"entries":[]}');
  await assert.rejects(readEntryFile(file),/at least one entry/);
});
