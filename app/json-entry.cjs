'use strict';
const fs = require('node:fs/promises');
const {fieldValue, label, text, dateTime, webUrl, statuses} = require('./destinations.cjs');
const {assetMime} = require('./workspace.cjs');
const {assetLoader, convertField, normalize, readBounded} = require('./import-assets.cjs');

const FORMAT = 'poster-studio-entry';
const VERSION = 1;
const MAX_BYTES = 8 * 1024 * 1024;
const activeFields = destination => destination.fields.filter(field => !field.archived);

function fieldKeys(destination) {
  const used = new Set();
  const keys = new Map();
  for (const field of activeFields(destination)) {
    let key = field.label, suffix = 2;
    while (used.has(normalize(key))) key = field.label + ' (' + suffix++ + ')';
    used.add(normalize(key));
    keys.set(field.id, key);
  }
  return keys;
}

function destinationFormat(destination) {
  const keys = fieldKeys(destination);
  return {
    id: destination.id, name: destination.name, type: destination.type, enabled: destination.enabled,
    fields: activeFields(destination).map(field => ({
      key: keys.get(field.id), label: field.label, type: field.type, required: field.required,
      ...(field.maxLength ? {maxLength: field.maxLength} : {}),
      ...(field.type === 'number' && (field.min != null || field.max != null)
        ? {min: field.min ?? null, max: field.max ?? null} : {}),
      ...(field.type === 'select'
        ? {options: field.options.filter(option => !option.archived).map(option => option.label)} : {}),
      ...(field.type === 'file'
        ? {accepts: 'A local file path, a path relative to this JSON file, or "shared" for the entry artwork.'} : {}),
    })),
  };
}

function entryExample(collection) {
  return {
    title: '', artwork: '', master: '', notes: '', stage: 'draft',
    destinations: collection.destinations.filter(destination => destination.enabled).map(destination => {
      const keys = fieldKeys(destination);
      return {
        destination: destination.name, status: 'draft', planned: '', published: '', url: '',
        fields: Object.fromEntries(activeFields(destination).map(field => [keys.get(field.id), ''])),
      };
    }),
  };
}

function entryFormat(collection) {
  return {
    format: FORMAT, version: VERSION,
    collection: {id: collection.id, name: collection.name},
    readme: [
      'Fill the entry below, then save this file as UTF-8 JSON.',
      'Add more objects to the entries array to import several posts at once.',
      'Use a destination name or id from the destinations list for each entry destination.',
      'Field keys are listed under each destination field. Set required fields before using the Ready or Scheduled status.',
      'Image and file fields accept a full local path, a path relative to this JSON file, or "shared" for the entry artwork.',
    ],
    destinations: collection.destinations.map(destinationFormat),
    entries: [entryExample(collection)],
  };
}

function parseEntryDocument(data) {
  if (Array.isArray(data)) return limitEntries(data);
  if (!data || typeof data !== 'object') throw new Error('This JSON file must contain a list of entries.');
  if (data.format != null && data.format !== FORMAT) {
    throw new Error('This is not a Poster Studio entry format file.');
  }
  if (!Array.isArray(data.entries)) {
    throw new Error('Add an "entries" array with at least one post, even for a single post.');
  }
  return limitEntries(data.entries);
}

function limitEntries(entries) {
  if (!entries.length) throw new Error('Add at least one entry.');
  if (entries.length > 500) throw new Error('Import up to 500 entries per JSON file.');
  return entries;
}

async function readEntryFile(file) {
  const bytes = await readBounded(file, MAX_BYTES);
  let content;
  try { content = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch { throw new Error('Save the JSON file as UTF-8.'); }
  let data;
  try { data = JSON.parse(content); }
  catch { throw new Error('Save this file as valid JSON.'); }
  return parseEntryDocument(data);
}

function findDestination(collection, value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const query = normalize(value);
  return collection.destinations.find(destination => destination.id === query) ??
    collection.destinations.find(destination => normalize(destination.name) === query) ??
    collection.destinations.find(destination => normalize(destination.type) === query) ?? null;
}

function fieldLookup(destination) {
  const keys = fieldKeys(destination);
  const lookup = new Map();
  for (const field of activeFields(destination)) {
    lookup.set(normalize(keys.get(field.id)), field);
    lookup.set(normalize(field.label), field);
    lookup.set(normalize(field.id), field);
  }
  return lookup;
}

async function fieldInput(field, raw, asset, row, destination) {
  if (field.type === 'file') {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      raw = raw.shared === true ? 'shared' : raw.path ?? raw.name;
    }
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('Enter a file path.');
    if (normalize(raw) === 'shared') return 'shared';
    const file = await asset(raw, 'file');
    if (Object.hasOwn(assetMime, file.id.split('.').at(-1))) {
      row.images.push({...file, label:destination.name + ' ' + field.label});
    }
    return file;
  }
  if (field.type === 'tags') {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') return raw.split(/[,;\n]/).map(value => value.trim()).filter(Boolean);
    throw new Error('Use a list of tags.');
  }
  if (field.type === 'checkbox') {
    if (typeof raw === 'boolean') return raw;
    return convertField(field, String(raw));
  }
  if (field.type === 'number') {
    if (typeof raw === 'number') return raw;
    return convertField(field, String(raw));
  }
  if (field.type === 'select') {
    if (typeof raw !== 'string') throw new Error('Use the label of an available option.');
    const option = field.options.find(entry => !entry.archived && entry.id === raw) ??
      field.options.find(entry => !entry.archived && normalize(entry.label) === normalize(raw));
    if (!option) throw new Error('Use the label of an available option.');
    return option.id;
  }
  if (typeof raw !== 'string') throw new Error('Enter text.');
  return raw;
}

async function previewEntries(store, session) {
  const {collection, entries, root} = session;
  if (!Array.isArray(entries) || !entries.length) throw new Error('Add at least one entry.');
  const directory = await fs.realpath(root).catch(() => {
    throw new Error('Choose the folder that contains the JSON file.');
  });
  if (/^[\\/]{2}/.test(directory)) throw new Error('Choose a local folder for relative paths.');
  const asset = assetLoader(store, directory, session.staged);
  const titles = new Set(collection.items.map(item => normalize(item.title)));
  const rows = [], drafts = [];
  for (const [index, entry] of entries.entries()) {
    const row = {line:index + 1, title:'', images:[], destinations:[], errors:[], duplicate:false};
    rows.push(row);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      row.errors.push('Each entry must be an object.');
      continue;
    }
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    row.title = title.slice(0, 150);
    const draft = {
      title, master:entry.master ?? '', notes:entry.notes ?? '', artwork:null,
      stage:entry.stage === 'ready' ? 'ready' : 'draft', records:[],
    };
    try {
      label(title, 150, 'Post title');
      text(draft.master, 40000, 'master text');
      text(draft.notes, 20000, 'notes');
    } catch (error) { row.errors.push(error.message); }
    row.duplicate = titles.has(normalize(title));
    titles.add(normalize(title));
    if (entry.artwork != null && entry.artwork !== '') {
      try {
        if (typeof entry.artwork !== 'string') throw new Error('Enter an image path.');
        const image = await asset(entry.artwork, 'image');
        draft.artwork = image.id;
        row.images.push({...image, label:'Shared'});
      } catch (error) {
        row.errors.push('Artwork (' + String(entry.artwork).slice(0, 240) + '): ' + error.message);
      }
    }
    if (entry.destinations != null && !Array.isArray(entry.destinations)) {
      row.errors.push('Use a list for destinations.');
      continue;
    }
    const seen = new Set();
    for (const raw of entry.destinations ?? []) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        row.errors.push('Each destination must be an object.');
        continue;
      }
      const destination = findDestination(collection, raw.destination);
      if (!destination) {
        row.errors.push('Unknown destination: ' + String(raw.destination ?? '').slice(0, 120) + '.');
        continue;
      }
      if (seen.has(destination.id)) {
        row.errors.push('Destination repeated: ' + destination.name + '.');
        continue;
      }
      seen.add(destination.id);
      row.destinations.push(destination.name);
      if (!destination.enabled) {
        row.errors.push(destination.name + ' is disabled.');
        continue;
      }
      const status = raw.status ?? 'draft';
      if (!statuses.includes(status)) {
        row.errors.push(destination.name + ': choose a valid publishing status.');
        continue;
      }
      const record = {id:destination.id, status, selected:true, url:'', planned:'', published:'', values:{}};
      draft.records.push(record);
      try { if (typeof raw.url === 'string' && raw.url.trim()) record.url = webUrl(raw.url); }
      catch (error) { row.errors.push(destination.name + ' published URL: ' + error.message); }
      try { record.planned = dateTime(raw.planned ?? ''); }
      catch { row.errors.push(destination.name + ': use a valid planned date and time.'); }
      try { record.published = dateTime(raw.published ?? ''); }
      catch { row.errors.push(destination.name + ': use a valid published date and time.'); }
      if (status === 'scheduled' && !record.planned) row.errors.push('Pick a planned date for ' + destination.name + '.');
      if (status === 'published' && !record.published) row.errors.push('Pick a published date for ' + destination.name + '.');
      const values = raw.fields ?? {};
      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        row.errors.push(destination.name + ': use an object for fields.');
        continue;
      }
      const keys = fieldKeys(destination);
      const available = activeFields(destination).map(field => keys.get(field.id));
      const lookup = fieldLookup(destination);
      const enforce = ['ready', 'scheduled'].includes(status);
      const known = new Set();
      for (const [key, rawValue] of Object.entries(values)) {
        const field = lookup.get(normalize(key));
        if (!field) {
          row.errors.push(destination.name + ': unknown field "' + key.slice(0, 100) + '". Available: ' +
            (available.join(', ') || 'none') + '.');
          continue;
        }
        if (known.has(field.id)) {
          row.errors.push(destination.name + ': field ' + field.label + ' is repeated.');
          continue;
        }
        known.add(field.id);
        try {
          const converted = await fieldInput(field, rawValue, asset, row, destination);
          record.values[field.id] = fieldValue(field, converted, draft.artwork, enforce);
        } catch (error) {
          const shown = field.type === 'file' && typeof rawValue === 'string'
            ? ' (' + rawValue.slice(0, 240) + ')' : '';
          row.errors.push(destination.name + ' ' + field.label + shown + ': ' + error.message);
        }
      }
      for (const field of activeFields(destination)) {
        if (known.has(field.id) || !enforce || !field.required) continue;
        try { fieldValue(field, null, draft.artwork, true); }
        catch (error) { row.errors.push(destination.name + ' ' + field.label + ': ' + error.message); }
      }
    }
    if (!row.errors.length) drafts.push(draft);
  }
  return {rows, drafts};
}

module.exports = {FORMAT, entryFormat, readEntryFile, parseEntryDocument, previewEntries, fieldKeys};
