'use strict';
const {app,BrowserWindow,dialog,ipcMain,protocol,net,shell,clipboard,nativeImage,safeStorage} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {randomUUID} = require('node:crypto');
const {Workspace, assetMime, imageExtension, readLegacyArtwork} = require('./workspace.cjs');
const {presets,types} = require('./destinations.cjs');
const {websiteIcon} = require('./website-icons.cjs');
const {decodeIcon} = require('./icon-image.cjs');
const {validateImageBytes} = require('./storage.cjs');
const {createThumbnailCache} = require('./thumbnail-cache.cjs');
const {entryFormat, readEntryFile, previewEntries} = require('./json-entry.cjs');
const {assistantProvider} = require('./assistant-provider.cjs');
const {today, schedulePreview, overduePreview, unschedulePreview, moveDatePreview, findCollection, localIntent, latestPublication} = require('./assistant-schedule.cjs');

let mainWindow;
const page = path.join(__dirname,'workspace.html');
const customTitleBar = process.platform === 'win32';
protocol.registerSchemesAsPrivileged([{scheme:'poster-media',privileges:{standard:true,secure:true,stream:true}}]);

function createWindow() {
  mainWindow = new BrowserWindow({
    title:'Poster Studio',width:1380,height:900,minWidth:380,minHeight:590,
    backgroundColor:'#171a1c',autoHideMenuBar:true,show:false,
    ...(customTitleBar ? {titleBarStyle:'hidden'} : {}),
    icon:path.join(__dirname,'../assets',process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences:{
      preload:path.join(__dirname,'workspace-preload.cjs'),
      contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,
    },
  });
  const contents = mainWindow.webContents;
  if (customTitleBar) {
    const window = mainWindow;
    const publishMaximized = () => contents.send('window:maximized',window.isMaximized());
    window.on('maximize',publishMaximized);
    window.on('unmaximize',publishMaximized);
    contents.on('did-finish-load',publishMaximized);
  }
  contents.setWindowOpenHandler(() => ({action:'deny'}));
  contents.on('will-navigate',event => event.preventDefault());
  mainWindow.once('ready-to-show',() => mainWindow.show());
  return mainWindow.loadFile(page);
}

function registerWorkspace(store) {
  const assistant = assistantProvider(path.join(app.getPath('userData'),'openrouter-key.enc'), safeStorage);
  let pendingAssistant;
  const assistantUndos = new Map();
  let assistantBusy = false;
  let restorePreview;
  let jsonSession, importPending = false;
  const importCollection = id => {
    const collection = store.state().collections.find(entry => entry.id === id && !entry.archived);
    if (!collection) throw new Error('Open an active collection first.');
    return collection;
  };
  const clearPreview = async session => {
    session.preview = undefined;
    await store.discardDraftAssets([...session.staged]);
    session.staged.clear();
  };
  const importOperation = async operation => {
    if (importPending) throw new Error('A JSON import is already running.');
    importPending = true;
    try { return await operation(); }
    finally { importPending = false; }
  };
  const activeJsonSession = token => {
    if (!jsonSession || jsonSession.token !== token) throw new Error('Choose a JSON entry file first.');
    return jsonSession;
  };
  const handlers = {
    windowControl:action => {
      if (!customTitleBar) return;
      switch (action) {
        case 'minimize': mainWindow.minimize(); break;
        case 'toggle-maximize':
          if (mainWindow.isMaximized()) mainWindow.unmaximize();
          else mainWindow.maximize();
          break;
        case 'close': mainWindow.close(); break;
        default: throw new Error('Invalid window control.');
      }
    },
    getState:() => ({...store.state(),presets,types}),
    assistantSettings:assistant.settings,
    saveAssistantKey:assistant.saveKey,
    interpretAssistant:async (messages, selectedId) => {
      if (assistantBusy) throw new Error('Wait for the current request to finish.');
      assistantBusy = true;
      pendingAssistant = undefined;
      try {
        let intent;
        try { intent = await assistant.interpret(messages, today()); }
        catch (error) {
          // When OpenRouter sends an empty response, try the local parser before giving up.
          const fallback = localIntent(messages.at(-1), today());
          if (!fallback) throw error;
          intent = fallback;
        }
        intent = intent || localIntent(messages.at(-1), today());
        if (!intent) return null;
        const data = store.state();
        if (intent.type === 'unschedule') {
          const collectionId = findCollection(data, selectedId, intent.collection);
          const options = {collectionId, ...(intent.overdue ? {overdueOnly:true, currentDay:today()} : {})};
          const preview = unschedulePreview(data, options);
          const token = preview.rows.length ? randomUUID() : undefined;
          if (token) pendingAssistant = {token, kind:'unschedule', options, preview};
          return {type:'unschedule', collectionId, ...options, ...preview, token};
        }
        if (intent.type === 'moveDate') {
          const pickerId = data.collections.some(entry => entry.id === selectedId && !entry.archived) ? selectedId : '';
          const collectionId = intent.collection ? findCollection(data, selectedId, intent.collection) :
            intent.useSelectedCollection ? findCollection(data, selectedId, '') : pickerId;
          const options = {collectionId, from:intent.from, to:intent.to};
          const preview = moveDatePreview(data, options);
          const token = preview.rows.length ? randomUUID() : undefined;
          if (token) pendingAssistant = {token, kind:'move', options, preview};
          return {type:'moveDate', ...options, ...preview, token};
        }
        if (intent.type === 'overdueList') {
          const collectionId = intent.collection || intent.useSelectedCollection ?
            findCollection(data, selectedId, intent.collection) : '';
          return {type:'overdueList', collectionId, currentDay:today()};
        }
        if (intent.type === 'agenda' || intent.type === 'history') {
          const collectionId = intent.collection || intent.useSelectedCollection ?
            findCollection(data, selectedId, intent.collection) : '';
          if (intent.type === 'history') {
            return {type:'history', destination:intent.destination, ...latestPublication(data, collectionId, intent.destination)};
          }
          return {type:'agenda', date:intent.date, collectionId};
        }
        const collectionId = findCollection(data, selectedId, intent.collection);
        const overdue = intent.type === 'overdue';
        const options = {collectionId, start:intent.start, intervalDays:intent.intervalDays,
          ...(overdue ? {mode:'overdue', currentDay:today()} : {})};
        const preview = overdue ? overduePreview(data, options) : schedulePreview(data, options);
        const token = preview.rows.length ? randomUUID() : undefined;
        if (token) pendingAssistant = {token, kind:'schedule', options, preview};
        return {type:'schedule', ...options, ...preview, token};
      } finally { assistantBusy = false; }
    },
    applyAssistantPreview:async token => {
      const plan = pendingAssistant;
      if (!plan || plan.token !== token) throw new Error('Preview the schedule again.');
      pendingAssistant = undefined;
      const {state, undo} = await store.applyAssistantPreview(plan.kind, plan.options, plan.preview);
      const undoToken = randomUUID();
      assistantUndos.set(undoToken, undo);
      while (assistantUndos.size > 10) assistantUndos.delete(assistantUndos.keys().next().value);
      return {state, undoToken};
    },
    undoAssistantPreview:async token => {
      const rows = assistantUndos.get(token);
      if (!rows) throw new Error('This change can no longer be undone.');
      const state = await store.applyAssistantUndo(rows);
      assistantUndos.delete(token);
      return state;
    },
    saveCollection:(...args) => store.saveCollection(...args),
    archiveCollection:(...args) => store.archiveCollection(...args),
    savePrompt:(...args) => store.savePrompt(...args),
    deletePrompt:(...args) => store.deletePrompt(...args),
    addDestination:(...args) => store.addDestination(...args),
    changeDestination:(...args) => store.changeDestination(...args),
    changeField:(...args) => store.changeField(...args),
    saveItem:(...args) => store.saveItem(...args),
    saveJsonTemplate:async collectionId => {
      const collection = importCollection(collectionId);
      const result = await dialog.showSaveDialog(mainWindow,{title:'Save JSON entry format',
        defaultPath:'poster-entry-format.json',filters:[{name:'JSON',extensions:['json']}]});
      if (result.canceled || !result.filePath) return false;
      await fs.writeFile(result.filePath,JSON.stringify(entryFormat(collection),null,2) + '\n','utf8');
      return true;
    },
    chooseJsonEntry:collectionId => importOperation(async () => {
      const collection = importCollection(collectionId);
      const result = await dialog.showOpenDialog(mainWindow,{title:'Choose a JSON entry file',
        properties:['openFile','dontAddToRecent'],filters:[{name:'JSON',extensions:['json']}]});
      const file = result.filePaths[0];
      if (result.canceled || !file) return null;
      const entries = await readEntryFile(file);
      if (jsonSession) await clearPreview(jsonSession);
      const token = randomUUID(), root = path.dirname(file);
      jsonSession = {token,collection,entries,root,staged:new Set()};
      return {token,name:path.basename(file),root,count:entries.length};
    }),
    chooseJsonFolder:token => importOperation(async () => {
      const session = activeJsonSession(token);
      const result = await dialog.showOpenDialog(mainWindow,{title:'Choose the folder for relative paths',
        defaultPath:session.root,properties:['openDirectory','dontAddToRecent']});
      const root = result.filePaths[0];
      if (result.canceled || !root) return null;
      await clearPreview(session);
      session.root = root;
      return root;
    }),
    previewJsonEntry:token => importOperation(async () => {
      const session = activeJsonSession(token);
      await clearPreview(session);
      try {
        const {rows,drafts} = await previewEntries(store,session);
        session.preview = {drafts,valid:drafts.length === rows.length};
        return {rows,valid:session.preview.valid};
      } catch (error) {
        await clearPreview(session);
        throw error;
      }
    }),
    importJsonEntry:token => importOperation(async () => {
      const session = activeJsonSession(token);
      if (!session.preview?.valid || !session.preview.drafts.length) throw new Error('Preview a JSON entry with no errors first.');
      const {collection,preview} = session;
      const previous = new Set(collection.items.map(item => item.id));
      const result = await store.importDrafts(collection.id,preview.drafts,collection.destinations);
      jsonSession = undefined;
      const saved = result.collections.find(entry => entry.id === collection.id);
      const itemIds = saved.items.filter(item => !previous.has(item.id)).map(item => item.id).reverse();
      return {state:result,count:preview.drafts.length,itemIds};
    }),
    closeJsonEntry:token => importOperation(async () => {
      if (jsonSession?.token !== token) return;
      await clearPreview(jsonSession);
      jsonSession = undefined;
    }),
    setPublication:(...args) => store.setPublication(...args),
    archiveItem:(...args) => store.archiveItem(...args),
    openStorage:async collectionId => {
      const error = await shell.openPath(await store.collectionFolder(collectionId));
      if (error) throw new Error(error);
    },
    showArtwork:async (collectionId, itemId, assetId) => {
      shell.showItemInFolder(await store.revealArtwork(collectionId, itemId, assetId));
    },
    copyArtworkFolder:async (collectionId, itemId, assetId) => {
      const artworkPath = await store.revealArtwork(collectionId, itemId, assetId);
      clipboard.writeText(path.dirname(artworkPath));
    },
    copy:value => {
      if (typeof value !== 'string' || value.length > 100000) throw new Error('Invalid clipboard text.');
      clipboard.writeText(value);
    },
    pickAsset:async kind => {
      if (!['image','icon','file'].includes(kind)) throw new Error('Invalid file picker.');
      const options = {
        title:kind === 'icon' ? 'Choose an icon' : kind === 'image' ? 'Choose an image' : 'Choose a file',
        properties:['openFile','dontAddToRecent'],
      };
      if (kind !== 'file') options.filters = [{name:'Images',extensions:kind === 'icon' ? ['png','jpg','jpeg','ico'] : ['png','jpg','jpeg','webp']}];
      const result = await dialog.showOpenDialog(mainWindow,options);
      const file = result.filePaths[0];
      if (result.canceled || !file) return null;
      const limit = kind === 'icon' ? 512 * 1024 : 30 * 1024 * 1024;
      const info = await fs.stat(file);
      if (!info.isFile() || info.size > limit) throw new Error(kind === 'icon' ? 'Choose an icon up to 512 KB.' : 'Choose a file up to 30 MB.');
      const bytes = await fs.readFile(file);
      if (bytes.length > limit) throw new Error('The selected file is too large.');
      if (kind === 'icon') {
        const icon = decodeIcon(bytes,nativeImage,true);
        if (!icon) throw new Error('Choose a PNG, JPG, or ICO icon up to 512 × 512 pixels.');
        return store.storeAsset(icon,file,'png',{draft:true});
      }
      const ext = imageExtension(file);
      if (kind === 'file') {
        let image;
        if (Object.hasOwn(assetMime,ext)) {
          try { image = validateImageBytes(bytes,assetMime[ext]); }
          catch { /* Generic attachments can contain any file type. */ }
        }
        return store.storeAsset(bytes,file,image?.ext ?? 'bin',{draft:true});
      }
      if (!Object.hasOwn(assetMime,ext)) throw new Error('Choose a PNG, JPG, or WebP image.');
      const image = validateImageBytes(bytes,assetMime[ext]);
      return store.storeAsset(image.bytes,file,image.ext,{draft:true});
    },
    fetchIcon:async value => {
      const icon = await websiteIcon(value,bytes => decodeIcon(bytes,nativeImage)).catch(() => null);
      return icon ? store.storeAsset(icon,'Website icon','png',{draft:true}) : null;
    },
    discardDraftAssets:ids => store.discardDraftAssets(ids),
    cleanUnusedAssets:() => store.cleanUnusedAssets(file => shell.trashItem(file)),
    exportCollection:async (collectionId,itemId) => {
      const result = await dialog.showOpenDialog(mainWindow,{title:'Choose an export destination',properties:['openDirectory','createDirectory']});
      if (result.canceled || !result.filePaths[0]) return null;
      return store.exportCollection(result.filePaths[0],collectionId,itemId);
    },
    chooseCollectionBackup:async () => {
      restorePreview = undefined;
      const result = await dialog.showOpenDialog(mainWindow,{title:'Choose a Poster Studio collection backup',
        properties:['openFile'],filters:[{name:'Collection backup',extensions:['json']}]});
      if (result.canceled || !result.filePaths[0]) return null;
      const picked = result.filePaths[0];
      const file = path.join(await fs.realpath(path.dirname(picked)),path.basename(picked));
      const backup = await store.inspectCollectionBackup(file);
      const {collection,assets} = backup;
      const token = randomUUID();
      restorePreview = {token,file,backup};
      return {token,name:collection.name,description:collection.description,posts:collection.items.length,
        archivedPosts:collection.items.filter(item => item.archived).length,
        destinations:collection.destinations.map(destination => destination.name),files:assets.size};
    },
    restoreCollectionBackup:async token => {
      const preview = restorePreview;
      if (!preview || preview.token !== token || preview.pending) throw new Error('Choose a collection backup first.');
      preview.pending = true;
      try {
        const result = await store.restoreCollectionBackup(preview.file,preview.backup);
        if (restorePreview === preview) restorePreview = undefined;
        return result;
      } finally { preview.pending = false; }
    },
  };
  for (const [name,handler] of Object.entries(handlers)) {
    ipcMain.handle('workspace:' + name,(event,...args) => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame?.url !== pathToFileURL(page).href) {
        throw new Error('Invalid workspace request.');
      }
      return handler(...args);
    });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance',() => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(async () => {
    const store = new Workspace(path.join(app.getPath('userData'),'workspace-v2'));
    await store.init();
    const thumbnail = createThumbnailCache(nativeImage);
    protocol.handle('poster-media',async request => {
      try {
        const url = new URL(request.url);
        const ext = url.pathname.split('.').at(-1);
        if (url.hostname !== 'workspace' || (ext !== 'bin' && !Object.hasOwn(assetMime,ext))) throw new Error('Invalid image.');
        const file = await store.assetFile(url.pathname.slice(1));
        if (ext === 'bin') {
          const image = await readLegacyArtwork(file);
          if (!image) throw new Error('Invalid image.');
          return new Response(image.bytes,{headers:{'content-type':assetMime[image.ext]}});
        }
        const variant = url.searchParams.get('thumbnail');
        if (variant) {
          const result = await thumbnail(file,variant).catch(() => null);
          if (result) return new Response(result.bytes,{headers:{'content-type':result.type}});
        }
        return await net.fetch(pathToFileURL(file).href);
      } catch { return new Response('Not found',{status:404}); }
    });
    registerWorkspace(store);
    await createWindow();
    app.on('activate',() => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow().catch(console.error);
    });
  }).catch(error => {
    dialog.showErrorBox('Poster Studio could not start',error.message);
    app.quit();
  });
}
app.on('window-all-closed',() => { if (process.platform !== 'darwin') app.quit(); });
