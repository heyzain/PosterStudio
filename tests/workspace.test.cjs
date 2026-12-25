'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {Workspace, readLegacyArtwork} = require('../app/workspace.cjs');
const {createThumbnailCache} = require('../app/thumbnail-cache.cjs');
const {createDestination,presets,cleanField,fieldValue} = require('../app/destinations.cjs');
const {websiteIcon} = require('../app/website-icons.cjs');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'poster-v2-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const store = new Workspace(root);
  await store.init();
  return store;
}

test('draft artwork is previewable, survives a failed save, and is promoted only when saved',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Drafts'})).collections;
  const asset = await store.storeAsset(Buffer.from('preview'),'image.png','png',{draft:true});
  const abandoned = await store.storeAsset(Buffer.from('abandoned'),'other.png','png',{draft:true});
  assert.equal(path.dirname(await store.assetFile(asset.id)),store.staging);
  await assert.rejects(store.saveItem(collection.id,{title:'',artwork:asset.id,records:[]}),/required/);
  assert.equal(await fs.readFile(await store.assetFile(asset.id),'utf8'),'preview');
  await store.saveItem(collection.id,{title:'Saved',artwork:asset.id,records:[]});
  await store.discardDraftAssets([asset.id,abandoned.id]);
  assert.equal(path.dirname(await store.assetFile(asset.id)),store.assets);
  await assert.rejects(fs.access(path.join(store.staging,abandoned.id)),{code:'ENOENT'});
  const interrupted = await store.storeAsset(Buffer.from('after crash'),'crash.png','png',{draft:true});
  const reopened = new Workspace(store.root);
  await reopened.init();
  await assert.rejects(fs.access(path.join(reopened.staging,interrupted.id)),{code:'ENOENT'});
  assert.equal(await fs.readFile(await reopened.assetFile(asset.id),'utf8'),'preview');
});

test('storage cleanup keeps archived content, inactive destination files and in-progress drafts',async t => {
  const store = await workspace(t);
  const cover = await store.storeAsset(Buffer.from('cover'),'cover.png','png');
  const [collection] = (await store.saveCollection(null,{name:'Cleanup',cover:cover.id,destinations:[{type:'facebook'}]})).collections;
  const [destination] = collection.destinations;
  const image = destination.fields.find(field => field.type === 'file');
  const attachment = await store.storeAsset(Buffer.from('attached'),'attachment.bin','bin',{draft:true});
  const orphan = await store.storeAsset(Buffer.from('unused'),'unused.jpg','jpg');
  const draft = await store.storeAsset(Buffer.from('draft'),'draft.png','png',{draft:true});
  const [item] = (await store.saveItem(collection.id,{title:'Post',records:[{
    id:destination.id,selected:true,status:'draft',values:{[image.id]:attachment},
  }]})).collections[0].items;
  await store.saveItem(collection.id,{id:item.id,title:item.title,records:[{id:destination.id,selected:false}]});
  await store.changeField(collection.id,destination.id,image.id,'archive');
  await store.archiveItem(collection.id,item.id,true);
  await store.archiveCollection(collection.id,true);
  await fs.writeFile(path.join(store.assets,'notes.txt'),'personal');
  const trash = await fs.mkdtemp(path.join(store.root,'trash-'));
  assert.deepEqual(await store.cleanUnusedAssets(file => fs.rename(file,path.join(trash,path.basename(file)))),{moved:1,failed:0});
  assert.deepEqual(await fs.readdir(trash),[orphan.id]);
  assert.deepEqual(await fs.readdir(store.staging),[draft.id]);
  await Promise.all([store.assetFile(cover.id),store.assetFile(attachment.id),fs.access(path.join(store.assets,'notes.txt'))]);
});

test('thumbnail variants limit image size, reuse work, and preserve the original',async t => {
  const store = await workspace(t);
  const original = Buffer.alloc(8192, 1);
  const asset = await store.storeAsset(original,'cover.jpg','jpg');
  const file = await store.assetFile(asset.id);
  const resizeCalls = [];
  const bytes = Buffer.from('compressed');
  const nativeImage = {createFromBuffer(input) {
    assert.deepEqual(input,original);
    return {
      isEmpty:() => false,
      getSize:() => ({width:900,height:1200}),
      resize(options) { resizeCalls.push(options); return {toJPEG:() => bytes}; },
    };
  }};
  const thumbnail = createThumbnailCache(nativeImage,'linux');
  assert.deepEqual(await Promise.all([thumbnail(file,'small'),thumbnail(file,'small')]),[
    {bytes,type:'image/jpeg'},{bytes,type:'image/jpeg'},
  ]);
  await thumbnail(file,'small');
  await thumbnail(file,'cover');
  assert.deepEqual(resizeCalls,[{height:160,quality:'good'},{height:768,quality:'good'}]);
  assert.deepEqual(await fs.readFile(file),original);
  assert.equal(await createThumbnailCache({createFromBuffer:() => ({isEmpty:() => true})},'linux')(file,'small'),null);
});

test('collections and numbering persist independently, archive is reversible, and export copies assets',async t => {
  const store = await workspace(t);
  assert.deepEqual(store.state().collections,[]);
  await Promise.all([store.saveCollection(null,{name:'Mira, Zavi & Pip'}),store.saveCollection(null,{name:'My Portfolio',mark:'code'})]);
  const [stories,portfolio] = store.state().collections;
  const artwork = await store.storeAsset(Buffer.from('asset bytes'),'original.png','png');
  await store.saveItem(stories.id,{title:'Perspective',artwork:artwork.id,records:[]});
  await store.saveItem(portfolio.id,{title:'Async UI',records:[]});
  assert.equal(store.state().collections[0].items[0].number,1);
  assert.equal(store.state().collections[1].items[0].number,1);
  const item = store.state().collections[0].items[0];
  await store.archiveItem(stories.id,item.id,true);
  await store.saveItem(stories.id,{title:'A new story',records:[]});
  assert.equal(store.state().collections[0].items[0].number,2);
  await store.saveCollection(stories.id,{name:'Stories',description:'Illustrations',cover:artwork.id});
  await store.archiveCollection(stories.id,true);

  const reopened = new Workspace(store.root);
  await reopened.init();
  assert.equal(reopened.state().collections[0].archived,true);
  await reopened.archiveCollection(stories.id,false);
  await reopened.archiveItem(stories.id,item.id,false);
  assert.deepEqual(reopened.state().collections[0].items[1],{...item,archived:false});
  assert.equal(reopened.state().collections[0].name,'Stories');
  assert.equal(reopened.state().collections[0].description,'Illustrations');
  await assert.rejects(reopened.assetFile('../workspace.json'),/Invalid asset/);
  const folder = await reopened.exportCollection(store.root,stories.id,item.id);
  const exported = JSON.parse(await fs.readFile(path.join(folder,'collection.json'),'utf8'));
  assert.equal(exported.collection.items.length,1);
  assert.equal(exported.collection.items[0].id,item.id);
  assert.equal(await fs.readFile(path.join(folder,'assets',artwork.id),'utf8'),'asset bytes');
});

test('a failed backup leaves the destination intact and can be retried after restoring the missing artwork',async t => {
  const store = await workspace(t);
  const cover = await store.storeAsset(Buffer.from('cover'),'cover.png','png');
  const artwork = await store.storeAsset(Buffer.from('artwork'),'artwork.png','png');
  const [collection] = (await store.saveCollection(null,{name:'Backup',cover:cover.id})).collections;
  await store.saveItem(collection.id,{title:'Post',artwork:artwork.id,records:[]});
  const parent = await fs.mkdtemp(path.join(store.root,'exports-'));
  const existing = path.join(parent,'existing.txt');
  await fs.writeFile(existing,'keep');
  const missing = await store.assetFile(artwork.id);
  await fs.unlink(missing);
  await assert.rejects(store.exportCollection(parent,collection.id),{code:'ENOENT'});
  assert.deepEqual(await fs.readdir(parent),['existing.txt']);
  assert.equal(await fs.readFile(existing,'utf8'),'keep');

  await fs.writeFile(missing,'artwork');
  const folder = await store.exportCollection(parent,collection.id);
  assert.match(path.basename(folder),/^Poster-Studio-/);
  assert.deepEqual((await fs.readdir(parent)).sort(),[path.basename(folder),'existing.txt'].sort());
  assert.equal(await fs.readFile(path.join(folder,'assets',artwork.id),'utf8'),'artwork');
  const manifest = JSON.parse(await fs.readFile(path.join(folder,'collection.json'),'utf8'));
  assert.equal(manifest.collection.items[0].artwork,artwork.id);
});

test('saved artwork opens from numbered post folders without changing originals or overwriting copies',async t => {
  const store = await workspace(t);
  const collection = (await store.saveCollection(null,{name:'My: Portfolio',destinations:[{type:'instagram'}]})).collections[0];
  const [destination] = collection.destinations;
  const field = destination.fields.find(entry => entry.type === 'file');
  const shared = await store.storeAsset(Buffer.from('shared image'),'source.jpg','jpg');
  const specific = await store.storeAsset(Buffer.from('instagram image'),'variant.webp','webp');
  const item = (await store.saveItem(collection.id,{title:'Perspective / Revisited',artwork:shared.id,records:[{
    id:destination.id,selected:true,status:'draft',values:{[field.id]:specific},
  }]})).collections[0].items[0];
  const reopened = new Workspace(store.root);
  await reopened.init();
  const [revealed, repeated] = await Promise.all([
    reopened.revealArtwork(collection.id,item.id,specific.id),
    reopened.revealArtwork(collection.id,item.id,specific.id),
  ]);
  assert.equal(revealed,repeated);
  const folder = path.join(store.root,'Collections',`My Portfolio (${collection.id.slice(0,8)})`,'Posts','001 - Perspective Revisited');
  assert.equal(path.dirname(revealed),folder);
  assert.match(path.basename(revealed),/^Instagram - .*\.webp$/);
  assert.equal(await fs.readFile(revealed,'utf8'),'instagram image');
  assert.equal(await fs.readFile(path.join(folder,'Shared artwork.jpg'),'utf8'),'shared image');
  await fs.writeFile(revealed,'local edits');
  const next = await reopened.revealArtwork(collection.id,item.id,specific.id);
  assert.notEqual(next,revealed);
  assert.equal(await fs.readFile(revealed,'utf8'),'local edits');
  assert.equal(await fs.readFile(next,'utf8'),'instagram image');
  assert.equal(await fs.readFile(await reopened.assetFile(specific.id),'utf8'),'instagram image');
  assert.equal(await reopened.revealArtwork(collection.id,item.id,specific.id),next);
  await assert.rejects(reopened.revealArtwork(collection.id,item.id,'../workspace.json'),/Save the post/);
});

test('replacing shared and destination artwork consolidates older numbered copies on reveal',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Portfolio',destinations:[
    {type:'website',profile:{name:'Heyzain',url:'https://heyzain.dev/'}},
  ]})).collections;
  const [website] = collection.destinations;
  const updated = (await store.changeField(collection.id,website.id,null,'save',{label:'Thumbnail',type:'file'})).collections[0];
  const [thumbnail] = updated.destinations[0].fields;
  const oldShared = await store.storeAsset(Buffer.from('old shared'),'shared.jpg','jpg');
  const oldThumbnail = await store.storeAsset(Buffer.from('old thumbnail'),'thumbnail.png','png');
  const save = (artwork, image, id) => store.saveItem(collection.id,{id,title:'Post',artwork:artwork.id,records:[{
    id:website.id,selected:true,status:'draft',values:{[thumbnail.id]:image},
  }]});
  const [item] = (await save(oldShared,oldThumbnail)).collections[0].items;
  const folder = path.dirname(await store.revealArtwork(collection.id,item.id,oldThumbnail.id));
  const shared = await store.storeAsset(Buffer.from('replacement shared'),'shared.webp','webp');
  const image = await store.storeAsset(Buffer.from('replacement thumbnail'),'thumbnail.png','png');
  // Reproduce the folder left by the version that wrote a new numbered copy on replacement.
  await fs.copyFile(await store.assetFile(image.id),path.join(folder,'Heyzain - Thumbnail (2).png'));
  await fs.copyFile(await store.assetFile(oldShared.id),path.join(folder,'Shared artwork (2).jpg'));
  await fs.writeFile(path.join(folder,'Heyzain - Thumbnail (3).png'),'manual edit');
  await fs.writeFile(path.join(folder,'Reference.txt'),'unrelated');
  await save(shared,image,item.id);

  const [thumbnailPath,sharedPath] = await Promise.all([
    store.revealArtwork(collection.id,item.id,image.id),
    store.revealArtwork(collection.id,item.id,shared.id),
  ]);
  assert.equal(thumbnailPath,path.join(folder,'Heyzain - Thumbnail.png'));
  assert.equal(sharedPath,path.join(folder,'Shared artwork.webp'));
  assert.equal(await fs.readFile(thumbnailPath,'utf8'),'replacement thumbnail');
  assert.equal(await fs.readFile(sharedPath,'utf8'),'replacement shared');
  assert.deepEqual((await fs.readdir(folder)).sort(),[
    'Heyzain - Thumbnail (3).png','Heyzain - Thumbnail.png','Reference.txt','Shared artwork.webp',
  ]);
  assert.equal(await fs.readFile(path.join(folder,'Heyzain - Thumbnail (3).png'),'utf8'),'manual edit');
  assert.equal(await fs.readFile(await store.assetFile(oldShared.id),'utf8'),'old shared');
  assert.equal(await fs.readFile(await store.assetFile(oldThumbnail.id),'utf8'),'old thumbnail');
});

test('legacy custom image attachments preview and open as images alongside shared artwork',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Portfolio',destinations:[
    {type:'website',profile:{name:'Heyzain',url:'https://heyzain.dev/'}},{type:'linkedin'},
  ]})).collections;
  const [website,linkedin] = collection.destinations;
  const updated = (await store.changeField(collection.id,website.id,null,'save',{label:'Thumbnail',type:'file'})).collections[0];
  const [thumbnail] = updated.destinations[0].fields;
  const linkedinImage = linkedin.fields.find(field => field.type === 'file');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB9sAAAAASUVORK5CYII=','base64');
  const legacy = await store.storeAsset(png,'Website thumbnail.png','bin');
  const shared = await store.storeAsset(Buffer.from('LinkedIn artwork'),'Shared.jpg','jpg');
  const records = [
    {id:website.id,selected:true,status:'draft',values:{[thumbnail.id]:legacy}},
    {id:linkedin.id,selected:true,status:'draft',values:{[linkedinImage.id]:'shared'}},
  ];
  const [item] = (await store.saveItem(collection.id,{title:'Post',artwork:shared.id,records})).collections[0].items;
  const {destinationArtwork} = await import('../app/renderer/artwork-preview.js');
  assert.equal(destinationArtwork(updated.destinations[0],item.records[0]),legacy.id);
  assert.equal(destinationArtwork(linkedin,item.records[1]),null);
  assert.equal((await readLegacyArtwork(await store.assetFile(legacy.id))).ext,'png');

  const sharedCopy = await store.revealArtwork(collection.id,item.id,shared.id);
  const thumbnailCopy = await store.revealArtwork(collection.id,item.id,legacy.id);
  assert.equal(thumbnailCopy,path.join(path.dirname(sharedCopy),'Heyzain - Thumbnail.png'));
  assert.deepEqual(await fs.readFile(thumbnailCopy),png);
  assert.equal(await fs.readFile(sharedCopy,'utf8'),'LinkedIn artwork');

  const invalid = await store.storeAsset(Buffer.from('Plain text'),'Not an image.png','bin');
  assert.equal(await readLegacyArtwork(await store.assetFile(invalid.id)),null);
  await store.saveItem(collection.id,{id:item.id,title:item.title,artwork:shared.id,
    records:[{...records[0],values:{[thumbnail.id]:invalid}},records[1]]});
  assert.equal(await store.revealArtwork(collection.id,item.id,shared.id),sharedCopy);
  await assert.rejects(store.revealArtwork(collection.id,item.id,invalid.id),/not a supported image/);
});

test('collection backups preview and restore an independent collection with assets and publishing history',async t => {
  const store = await workspace(t);
  const cover = await store.storeAsset(Buffer.from('cover'),'cover.png','png');
  const artwork = await store.storeAsset(Buffer.from('artwork'),'art.png','png');
  const attachment = await store.storeAsset(Buffer.from('file'),'draft.bin','bin');
  const [source] = (await store.saveCollection(null,{name:'Portfolio',description:'Projects',cover:cover.id,
    destinations:[{type:'website',profile:{name:'Portfolio site',url:'https://example.com/',icon:cover.id}}]})).collections;
  const [destination] = source.destinations;
  await store.changeField(source.id,destination.id,null,'save',{label:'Attachment',type:'file'});
  const [field] = store.state().collections[0].destinations[0].fields;
  const [post] = (await store.saveItem(source.id,{title:'Project',artwork:artwork.id,records:[{
    id:destination.id,selected:true,status:'scheduled',planned:'2026-11-25T09:00',values:{[field.id]:attachment},
  }]})).collections[0].items;
  await store.setPublication(source.id,post.id,destination.id,'published','2026-11-26T09:00');
  await store.archiveItem(source.id,post.id,true);

  const folder = await store.exportCollection(store.root,source.id);
  const file = path.join(folder,'collection.json');
  const preview = await store.inspectCollectionBackup(file);
  assert.equal(preview.collection.name,'Portfolio');
  assert.equal(preview.assets.size,3);
  const {state,collectionId} = await store.restoreCollectionBackup(file,preview);
  assert.equal(state.collections.length,2);
  assert.equal(state.websites.length,1);
  const restored = state.collections.find(collection => collection.id === collectionId);
  const [restoredPost] = restored.items;
  const [restoredDestination] = restored.destinations;
  assert.notEqual(restored.id,source.id);
  assert.equal(restored.name,'Portfolio (restored)');
  assert.notEqual(restoredPost.id,post.id);
  assert.notEqual(restoredDestination.id,destination.id);
  assert.equal(restoredPost.archived,true);
  assert.equal(restoredPost.records[0].id,restoredDestination.id);
  assert.equal(restoredPost.records[0].published,'2026-11-26T09:00');
  assert.equal(restoredPost.records[0].beforePublication.status,'scheduled');
  assert.equal(restored.cover,restoredDestination.icon);
  assert.notEqual(restored.cover,cover.id);
  assert.equal(restoredDestination.profileId,destination.profileId);
  assert.equal(await fs.readFile(await store.assetFile(restoredPost.artwork),'utf8'),'artwork');
  assert.equal(await fs.readFile(await store.assetFile(restoredPost.records[0].values[field.id].id),'utf8'),'file');

  const reopened = new Workspace(store.root);
  await reopened.init();
  const items = (await reopened.saveItem(collectionId,{title:'New post',records:[]})).collections[1].items;
  assert.equal(items[0].number,2);
  const collectionFolder = await reopened.collectionFolder(collectionId);
  const revealed = await reopened.revealArtwork(collectionId,restoredPost.id,restoredPost.artwork);
  assert.equal(path.dirname(path.dirname(path.dirname(revealed))),collectionFolder);
});

test('backup restore leaves the workspace intact when previewed metadata or assets change',async t => {
  const store = await workspace(t);
  const cover = await store.storeAsset(Buffer.from('cover'),'cover.png','png');
  const [source] = (await store.saveCollection(null,{name:'Original',cover:cover.id})).collections;
  const folder = await store.exportCollection(store.root,source.id);
  const file = path.join(folder,'collection.json');
  const preview = await store.inspectCollectionBackup(file);
  const manifest = await fs.readFile(file,'utf8');
  const metadata = JSON.parse(manifest);
  metadata.collection.name = 'Changed';
  await fs.writeFile(file,JSON.stringify(metadata));
  await assert.rejects(store.restoreCollectionBackup(file,preview),/backup changed/);
  await fs.writeFile(file,manifest);
  const assetPath = path.join(folder,'assets',cover.id);
  await fs.writeFile(assetPath,'other'); // Same byte length as the original.
  await assert.rejects(store.restoreCollectionBackup(file,preview),/backup changed/);
  await assert.rejects(store.inspectCollectionBackup(file),/failed its checksum/);
  delete metadata.assetChecksums;
  metadata.collection.name = 'Original';
  await fs.writeFile(file,JSON.stringify(metadata));
  await fs.writeFile(assetPath,'cover');
  const legacyPreview = await store.inspectCollectionBackup(file);
  await fs.writeFile(assetPath,'other');
  await assert.rejects(store.restoreCollectionBackup(file,legacyPreview),/backup changed/);
  await fs.unlink(path.join(folder,'assets',cover.id));
  await assert.rejects(store.restoreCollectionBackup(file,legacyPreview),/missing or invalid file/);
  assert.equal(store.state().collections.length,1);
  assert.deepEqual(await fs.readdir(store.assets),[cover.id]);
  await fs.writeFile(assetPath,'cover');
  assert.equal((await store.restoreCollectionBackup(file,legacyPreview)).state.collections.length,2);
});

test('destination status, values and plans remain independent across schema edits and restarts',async t => {
  const store = await workspace(t);
  const collection = (await store.saveCollection(null,{name:'Publishing'})).collections[0];
  for (const type of Object.keys(presets).filter(type => type !== 'website')) await store.addDestination(collection.id,type);
  const [facebook,,pinterest] = store.state().collections[0].destinations;
  const titleField = pinterest.fields[0];
  const tagsField = pinterest.fields.find(f => f.type === 'tags');
  await store.saveItem(collection.id,{title:'Perspective',records:[
    {id:facebook.id,selected:true,status:'scheduled',planned:'2026-11-23T13:30',values:{[facebook.fields[0].id]:'Facebook text'}},
    {id:pinterest.id,selected:true,status:'scheduled',planned:'2026-11-24',values:{[titleField.id]:'Original pin',[tagsField.id]:['Storytelling']}},
  ]});
  const [item] = store.state().collections[0].items;
  await store.setPublication(collection.id,item.id,facebook.id,'published','2026-11-23T14:10');
  await store.changeField(collection.id,pinterest.id,titleField.id,'save',{...titleField,label:'Search title'});
  await store.changeField(collection.id,pinterest.id,tagsField.id,'archive');
  await store.changeField(collection.id,pinterest.id,titleField.id,'down');
  await store.changeDestination(collection.id,pinterest.id,{enabled:false});
  const reopened = new Workspace(store.root);
  await reopened.init();
  const current = reopened.state().collections[0];
  const [fb,pin] = current.items[0].records;
  assert.equal(fb.status,'published');
  assert.equal(pin.status,'scheduled');
  assert.equal(pin.planned,'2026-11-24');
  assert.equal(pin.values[titleField.id],'Original pin');
  assert.deepEqual(pin.values[tagsField.id],['Storytelling']);
  assert.equal(current.destinations[2].fields[1].label,'Search title');
  await reopened.changeField(collection.id,pinterest.id,tagsField.id,'restore');
  await reopened.setPublication(collection.id,item.id,facebook.id,'undo','');
  assert.equal(reopened.state().collections[0].items[0].records[0].status,'scheduled');
  assert.equal(reopened.state().collections[0].items[0].records[1].planned,'2026-11-24');
  await assert.rejects(reopened.saveItem(collection.id,{title:'Other post',records:[pin]}),/disabled/);
  assert.equal(reopened.state().collections[0].nextNumber,2);
});

test('undo published restores prior status and dates across editor saves and restarts',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Undo publishing',destinations:[{type:'facebook'}]})).collections;
  const [destination] = collection.destinations;
  const [caption] = destination.fields;
  const record = {id:destination.id,selected:true,values:{[caption.id]:'Original caption'}};
  const plannedDate = '2026-11-23';
  const actualDate = '2026-11-24T10:00';
  const cases = [
    {status:'draft',planned:''},
    {status:'draft',planned:plannedDate},
    {status:'ready',planned:plannedDate},
    {status:'scheduled',planned:plannedDate},
  ];
  const ids = [];
  for (const [index, prior] of cases.entries()) {
    const title = `Post ${index + 1}`;
    const state = await store.saveItem(collection.id,{title,records:[{...record,...prior}]});
    const [item] = state.collections[0].items;
    ids.push(item.id);
    if (index % 2 === 0) {
      await store.setPublication(collection.id,item.id,destination.id,'published',actualDate);
      await store.setPublication(collection.id,item.id,destination.id,'published','2026-11-25T10:00');
      const current = store.state().collections[0].items[0].records[0];
      assert.equal(current.published,actualDate);
    }
    await store.saveItem(collection.id,{id:item.id,title,records:[{
      ...record,status:'published',planned:'2026-11-26T09:00',published:actualDate,values:{[caption.id]:'Updated caption'},
    }]});
  }
  const [legacy] = (await store.saveItem(collection.id,{title:'No prior status',records:[{
    ...record,status:'published',planned:plannedDate,published:actualDate,
  }]})).collections[0].items;

  const reopened = new Workspace(store.root);
  await reopened.init();
  for (const [index, prior] of cases.entries()) {
    const id = ids[index];
    await reopened.setPublication(collection.id,id,destination.id,'undo','');
    const state = await reopened.setPublication(collection.id,id,destination.id,'undo','');
    const [restored] = state.collections[0].items.find(item => item.id === id).records;
    assert.equal(restored.status,prior.status);
    assert.equal(restored.planned,prior.planned);
    assert.equal(restored.published,'');
    assert.equal(restored.values[caption.id],'Updated caption');
    assert.equal(restored.beforePublication,undefined);
  }
  const state = await reopened.setPublication(collection.id,legacy.id,destination.id,'undo','');
  const [restoredLegacy] = state.collections[0].items.find(item => item.id === legacy.id).records;
  assert.equal(restoredLegacy.status,'scheduled');
  assert.equal(restoredLegacy.planned,plannedDate);
  assert.equal(restoredLegacy.published,'');
});

test('publishing requires an actual date and keeps the planned-date fallback for legacy records',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Publish dates',destinations:[{type:'facebook'}]})).collections;
  const [destination] = collection.destinations;
  const planned = '2026-11-23T09:00';
  const published = '2026-11-24T10:00';
  const record = {id:destination.id,selected:true,status:'published',planned,values:{}};
  const save = (target, entry, id) => target.saveItem(collection.id,{id,title:'Post',records:[entry]});
  const missingDate = /Pick a published date for Facebook/;

  await assert.rejects(save(store,{...record,planned:''}),missingDate);
  await assert.rejects(save(store,record),missingDate);
  const [post] = (await save(store,{...record,status:'draft'})).collections[0].items;
  await assert.rejects(save(store,record,post.id),missingDate);
  await assert.rejects(store.setPublication(collection.id,post.id,destination.id,'published',''),missingDate);
  assert.equal(store.state().collections[0].items[0].records[0].status,'draft');

  const state = await save(store,{...record,published},post.id);
  assert.equal(state.collections[0].items[0].records[0].published,published);
  await assert.rejects(save(store,record,post.id),missingDate);

  // Simulate a workspace saved before the actual date was required.
  state.collections[0].items[0].records[0].published = '';
  await fs.writeFile(store.file,JSON.stringify(state));
  const reopened = new Workspace(store.root);
  await reopened.init();
  const edited = await save(reopened,record,post.id);
  const [legacy] = edited.collections[0].items[0].records;
  assert.equal(legacy.status,'published');
  assert.equal(legacy.published,'');
  assert.equal(legacy.planned,planned);
  await assert.rejects(save(reopened,{...record,planned:''},post.id),missingDate);
});

test('calendar planning can assign an enabled destination to an existing draft',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Calendar planner',destinations:[{type:'facebook'},{type:'pinterest'}]})).collections;
  const [facebook,pinterest] = collection.destinations;
  const [caption] = facebook.fields;
  const [post] = (await store.saveItem(collection.id,{title:'Unassigned draft',records:[]})).collections[0].items;
  const planned = '2026-11-26T09:00';
  const plan = (id) => store.setPublication(collection.id,post.id,id,'plan',planned);

  await store.changeDestination(collection.id,pinterest.id,{enabled:false});
  await assert.rejects(plan(pinterest.id),/unavailable/);
  await store.changeField(collection.id,facebook.id,caption.id,'save',{...caption,required:true,defaultValue:null});
  await assert.rejects(plan(facebook.id),/Caption is required/);
  assert.deepEqual(store.state().collections[0].items[0].records,[]);

  await store.changeField(collection.id,facebook.id,caption.id,'save',{...caption,required:true,defaultValue:'Default caption'});
  await plan(facebook.id);
  const [scheduled] = (await plan(facebook.id)).collections[0].items;
  assert.equal(scheduled.stage,'draft');
  assert.equal(scheduled.records.length,1);
  const [record] = scheduled.records;
  assert.equal(record.id,facebook.id);
  assert.equal(record.selected,true);
  assert.equal(record.status,'scheduled');
  assert.equal(record.planned,planned);
  assert.equal(record.values[caption.id],'Default caption');
  await store.archiveItem(collection.id,post.id,true);
  await assert.rejects(plan(facebook.id),/unavailable/);
});

test('shared date-only plans persist while destination overrides and published history stay independent',async t => {
  const store = await workspace(t);
  const [collection] = (await store.saveCollection(null,{name:'Shared plans',destinations:[{type:'facebook'},{type:'pinterest'}]})).collections;
  const [facebook,pinterest] = collection.destinations;
  const sharedPlan = '2026-12-07';
  const override = '2026-12-08T14:00';
  const records = collection.destinations.map(({id}) => ({id,selected:true,status:'scheduled',useSharedPlan:true}));
  const save = (target,input) => target.saveItem(collection.id,{title:'Post',records:[],...input});
  const read = target => target.state().collections[0].items[0];
  await save(store,{sharedPlan,records});
  const post = read(store);
  assert.deepEqual(post.records.map(record => record.planned),[sharedPlan,sharedPlan]);
  await store.setPublication(collection.id,post.id,facebook.id,'published','2026-12-07T15:30');
  await store.setPublication(collection.id,post.id,facebook.id,'undo','');
  assert.equal(read(store).records[0].useSharedPlan,true);
  await store.setPublication(collection.id,post.id,pinterest.id,'plan',override);

  const reopened = new Workspace(store.root);
  await reopened.init();
  const moved = '2026-12-09';
  await save(reopened,{id:post.id,sharedPlan:moved});
  assert.deepEqual(read(reopened).records.map(record => record.planned),[moved,override]);
  assert.equal(read(reopened).records[1].useSharedPlan,undefined);
  await assert.rejects(save(reopened,{id:post.id,sharedPlan:''}),/Pick a planned date for Facebook/);
  assert.equal(read(reopened).sharedPlan,moved);

  const folder = await reopened.exportCollection(store.root,collection.id);
  const backupFile = path.join(folder,'collection.json');
  const preview = await reopened.inspectCollectionBackup(backupFile);
  const restored = await reopened.restoreCollectionBackup(backupFile,preview);
  const [restoredPost] = restored.state.collections.find(entry => entry.id === restored.collectionId).items;
  assert.equal(restoredPost.sharedPlan,moved);
  assert.deepEqual(restoredPost.records.map(record => record.useSharedPlan),[true,undefined]);

  await reopened.setPublication(collection.id,post.id,facebook.id,'published','2026-12-09T14:00');
  await save(reopened,{id:post.id,sharedPlan:'2026-12-10'});
  assert.equal(read(reopened).records[0].planned,moved);
  await reopened.setPublication(collection.id,post.id,facebook.id,'undo','');
  assert.deepEqual(read(reopened).records.map(record => record.planned),[moved,override]);
  assert.equal(read(reopened).records[0].useSharedPlan,undefined);
});

test('same-status saves and replans enforce required fields without losing existing content',async t => {
  const store = await workspace(t);
  const collection = (await store.saveCollection(null,{name:'Required fields',destinations:[{type:'facebook'}]})).collections[0];
  const [destination] = collection.destinations;
  const [caption,image] = destination.fields;
  const artwork = await store.storeAsset(Buffer.from('original'),'shared.png','png');
  const post = {title:'Post',artwork:artwork.id};
  await store.changeField(collection.id,destination.id,caption.id,'save',{...caption,required:true});
  await store.changeField(collection.id,destination.id,image.id,'save',{...image,required:true});

  for (const status of ['ready','scheduled']) {
    const record = {id:destination.id,selected:true,status,planned:status === 'scheduled' ? '2026-11-25' : '',
      values:{[caption.id]:'Keep this caption',[image.id]:'shared'}};
    const saved = (await store.saveItem(collection.id,{...post,records:[record]})).collections[0].items[0];
    for (const value of ['', ' \t\n ']) {
      await assert.rejects(store.saveItem(collection.id,{...post,id:saved.id,records:[{
        ...record,values:{...record.values,[caption.id]:value},
      }]}),/Caption is required/);
    }
    await assert.rejects(store.saveItem(collection.id,{...post,id:saved.id,artwork:null,records:[]}),/Image/);
    assert.deepEqual(store.state().collections[0].items[0],saved);
    await store.saveItem(collection.id,{...post,id:saved.id,records:[{
      ...record,values:{...record.values,[caption.id]:'Updated caption'},
    }]});
  }

  const scheduled = store.state().collections[0].items[0];
  const updated = (await store.changeField(collection.id,destination.id,null,'save',{label:'Approval',type:'checkbox',required:true})).collections[0];
  await assert.rejects(store.setPublication(collection.id,scheduled.id,destination.id,'plan','2026-11-26'),/Approval is required/);
  const approval = updated.destinations[0].fields.at(-1);
  const plannedDate = scheduled.records[0].planned;
  assert.equal(store.state().collections[0].items[0].records[0].planned,plannedDate);
  await store.changeField(collection.id,destination.id,approval.id,'archive');
  await store.setPublication(collection.id,scheduled.id,destination.id,'plan','2026-11-26');
  assert.equal(store.state().collections[0].items[0].records[0].planned,'2026-11-26');
  await store.saveItem(collection.id,{...post,artwork:null,records:[{id:destination.id,selected:true,status:'draft',values:{}}]});
});

test('field schemas validate inputs, retain stable choice IDs, and support all requested types',() => {
  assert.equal(createDestination('linkedin').fields.find(field => field.label === 'Image').defaultValue,'shared');
  const choice = cleanField({type:'select',label:'Category',options:[{label:'Engineering'},{label:'Design'}],defaultOptionIndex:1});
  assert.equal(choice.defaultValue,choice.options[1].id);
  const next = cleanField({...choice,options:[{...choice.options[1],label:'Visual design'}]},choice);
  assert.equal(next.options[0].id,choice.options[1].id);
  assert.equal(next.options[1].archived,true);
  assert.equal(fieldValue(next,choice.options[0].id),choice.options[0].id);
  const validates = [
    [{type:'text',maxLength:2}, 'OK', 'long'],
    [{type:'long',maxLength:8}, 'Two\nlines'.slice(0,8), 12],
    [{type:'tags'}, ['Engineering'], ['']],
    [{type:'number',min:0,max:10}, 4, 20],
    [{type:'datetime'}, '2026-11-23T13:44','2026-02-31'],
    [{type:'checkbox'}, false, 'false'],
    [{type:'file'}, 'shared', '../outside'],
    [{type:'url'}, 'https://example.com/', 'file:///tmp/a'],
  ];
  for (const [props,good,bad] of validates) {
    const field = cleanField({label:'A field',...props});
    assert.deepEqual(fieldValue(field,good),good);
    assert.throws(() => fieldValue(field,bad));
  }
  assert.throws(() => fieldValue({...next,required:true},null,null,true),/required/);
});

test('custom website profiles can be reused and duplicate destinations are rejected',async t => {
  const store = await workspace(t);
  await store.saveCollection(null,{name:'Portfolio'});
  await store.saveCollection(null,{name:'Engineering'});
  const [one,two] = store.state().collections;
  await store.addDestination(one.id,'website',{name:'heyzain.dev',url:'https://heyzain.dev',description:'Portfolio'});
  const [site] = store.state().websites;
  await store.addDestination(two.id,'website',{id:site.id});
  const second = store.state().collections[1].destinations[0];
  assert.equal(second.name,'heyzain.dev');
  assert.equal(second.url,'https://heyzain.dev/');
  assert.equal(second.mark,'◎');
  assert.equal(store.state().websites.length,1);
  await assert.rejects(store.addDestination(two.id,'website',{id:site.id}),/already exists/);
  await assert.rejects(store.addDestination(two.id,'website',{name:'Bad',url:'file:///temp'}),/HTTP/);
});

test('favicon lookup uses a checked same-origin address and rejects private networks',async () => {
  const calls = [];
  const lookup = async () => [{address:'93.184.216.34'}];
  const fetch = async (url,address) => {
    calls.push([url.pathname,address]);
    if (url.pathname === '/favicon.ico') return null;
    if (url.pathname === '/') return {type:'text/html',bytes:Buffer.from('<link rel="icon" href="/icon.png">')};
    return {type:'image/png',bytes:Buffer.from('icon')};
  };
  const decode = bytes => bytes.toString() === 'icon' ? bytes : null;
  assert.equal((await websiteIcon('https://example.com',decode,{lookup,fetch})).toString(),'icon');
  assert.deepEqual(calls,[['/favicon.ico','93.184.216.34'],['/','93.184.216.34'],['/icon.png','93.184.216.34']]);
  await assert.rejects(websiteIcon('http://127.0.0.1',decode,{lookup:async () => [{address:'127.0.0.1'}],fetch}),/unavailable/);
  await assert.rejects(websiteIcon('https://example.com',decode,{lookup:async () => [...await lookup(),{address:'192.168.1.1'}],fetch}),/unavailable/);
  const remote = await websiteIcon('https://example.com',decode,{lookup,fetch:async url => url.pathname === '/' ?
    {type:'text/html',bytes:Buffer.from('<link rel="icon" href="https://other.example/icon.png">')} : null});
  assert.equal(remote,null);
});

test('prompts are saved, edited, tagged, and deleted in the workspace',async t => {
  const store = await workspace(t);
  const saved = await store.savePrompt({title:'',body:'Write a caption\nwith emojis',tags:['Captions',' captions ','Hooks']});
  const [prompt] = saved.prompts;
  assert.equal(prompt.title,'Write a caption');
  assert.deepEqual(prompt.tags,['Captions','Hooks']);
  await assert.rejects(store.savePrompt({title:'Empty',body:'   ',tags:[]}),/required/);
  const edited = await store.savePrompt({id:prompt.id,title:'Caption helper',body:'Updated prompt',tags:['Hooks']});
  assert.equal(edited.prompts.length,1);
  assert.equal(edited.prompts[0].title,'Caption helper');
  assert.equal(edited.prompts[0].created,prompt.created);
  const reopened = new Workspace(store.root);
  await reopened.init();
  assert.equal(reopened.state().prompts[0].body,'Updated prompt');
  const deleted = await reopened.deletePrompt(prompt.id);
  assert.deepEqual(deleted.prompts,[]);
  await assert.rejects(reopened.deletePrompt(prompt.id),/not found/);
});

test('workspace files saved before prompts still load',async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'poster-prompts-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'workspace.json'),JSON.stringify({version:2,collections:[],websites:[]}));
  const store = new Workspace(root);
  await store.init();
  assert.deepEqual(store.state().prompts,[]);
  const legacy = {version:2,collections:[],websites:[],prompts:[{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',title:'Old',body:'Old prompt',tags:[],created:'2026-01-01T00:00:00.000Z',updated:'2026-01-01T00:00:00.000Z'}]};
  await fs.writeFile(path.join(root,'workspace.json'),JSON.stringify(legacy));
  const upgraded = new Workspace(root);
  await upgraded.init();
  assert.equal(upgraded.state().prompts[0].kind,'prompt');
  assert.equal(upgraded.state().prompts[0].collectionId,'');
});

test('notes support markdown kind, topics and a linked collection',async t => {
  const store = await workspace(t);
  const {collections} = await store.saveCollection(null,{name:'Brainstorm project'});
  const collectionId = collections[0].id;
  const saved = await store.savePrompt({title:'',body:'# Launch ideas\n- hook one',tags:['Ideas'],kind:'note',collectionId});
  const [note] = saved.prompts;
  assert.equal(note.kind,'note');
  assert.equal(note.title,'Launch ideas');
  assert.equal(note.collectionId,collectionId);
  assert.equal(note.tags[0],'Ideas');
  await assert.rejects(store.savePrompt({title:'Bad link',body:'Text',kind:'note',collectionId:'missing-id'}),/not found/);
  const reopened = new Workspace(store.root);
  await reopened.init();
  assert.equal(reopened.state().prompts[0].kind,'note');
  assert.equal(reopened.state().prompts[0].collectionId,collectionId);
  const edited = await reopened.savePrompt({id:note.id,body:'Plain prompt now',kind:'prompt',collectionId:''});
  assert.equal(edited.prompts[0].kind,'prompt');
  assert.equal(edited.prompts[0].collectionId,'');
});
