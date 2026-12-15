'use strict';
const {dateTime} = require('./destinations.cjs');

function dateOnly(value) {
  if (typeof value !== 'string' || value.length !== 10) throw new Error('Use a calendar date.');
  return dateTime(value);
}

function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

function activeCollections(data) {
  return data.collections.filter(collection => !collection.archived);
}

function schedulePreview(data, {collectionId, start, intervalDays}) {
  dateOnly(start);
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365) {
    throw new Error('Choose a gap between 1 and 365 days between posts.');
  }
  const collection = activeCollections(data).find(entry => entry.id === collectionId);
  if (!collection) throw new Error('Choose an active collection.');
  const destinations = new Map(collection.destinations.map(destination => [destination.id, destination]));
  const items = collection.items.filter(item => !item.archived).sort((a,b) => a.number - b.number);
  const date = new Date(start + 'T00:00:00Z');
  const rows = [];
  let postCount = 0;
  for (const item of items) {
    const records = item.records.filter(record => destinations.has(record.id) && record.selected &&
      record.status !== 'published' && (record.planned || record.status === 'ready'));
    if (!records.length) continue;
    const day = dateOnly(date.toISOString().split('T')[0]);
    postCount++;
    for (const record of records) {
      const planned = day + (record.planned?.slice(10) ?? '');
      if (planned === record.planned && record.status === 'scheduled') continue;
      rows.push({itemId:item.id, title:item.title, number:item.number, destinationId:record.id,
        destination:destinations.get(record.id).name, before:record.planned ?? '', status:record.status, planned});
    }
    date.setUTCDate(date.getUTCDate() + intervalDays);
  }
  return {name:collection.name, rows, postCount};
}

function overduePreview(data, {collectionId, start, intervalDays, currentDay = today()}) {
  dateOnly(start);
  dateOnly(currentDay);
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365) {
    throw new Error('Choose a gap between 1 and 365 days between posts.');
  }
  const collection = activeCollections(data).find(entry => entry.id === collectionId);
  if (!collection) throw new Error('Choose an active collection.');
  const destinations = new Map(collection.destinations.map(destination => [destination.id, destination]));
  const items = collection.items.filter(item => !item.archived).sort((a,b) => a.number - b.number);
  const date = new Date(start + 'T00:00:00Z');
  const rows = [];
  let postCount = 0;
  for (const item of items) {
    const records = item.records.filter(record => destinations.has(record.id) && record.selected &&
      record.status !== 'published' && record.planned && record.planned.slice(0,10) < currentDay);
    if (!records.length) continue;
    const day = dateOnly(date.toISOString().split('T')[0]);
    postCount++;
    for (const record of records) {
      const planned = day + record.planned.slice(10);
      rows.push({itemId:item.id, title:item.title, number:item.number, destinationId:record.id,
        destination:destinations.get(record.id).name, before:record.planned, status:record.status, planned});
    }
    date.setUTCDate(date.getUTCDate() + intervalDays);
  }
  return {name:collection.name, rows, postCount};
}

function unschedulePreview(data, {collectionId, overdueOnly = false, currentDay = today()}) {
  if (overdueOnly) dateOnly(currentDay);
  const collection = activeCollections(data).find(entry => entry.id === collectionId);
  if (!collection) throw new Error('Choose an active collection.');
  const destinations = new Map(collection.destinations.map(destination => [destination.id, destination]));
  const items = collection.items.filter(item => !item.archived).sort((a,b) => a.number - b.number);
  const rows = [];
  let postCount = 0;
  for (const item of items) {
    const records = item.records.filter(record => destinations.has(record.id) && record.selected &&
      record.status === 'scheduled' && (!overdueOnly || (record.planned && record.planned.slice(0,10) < currentDay)));
    if (!records.length) continue;
    postCount++;
    for (const record of records) {
      rows.push({itemId:item.id, title:item.title, number:item.number, destinationId:record.id,
        destination:destinations.get(record.id).name, before:record.planned ?? '', status:record.status, planned:''});
    }
  }
  return {name:collection.name, rows, postCount};
}

function moveDatePreview(data, {collectionId = '', from, to}) {
  dateOnly(from);
  dateOnly(to);
  if (from === to) throw new Error('Choose two different dates.');
  const collections = activeCollections(data).filter(collection => !collectionId || collection.id === collectionId);
  if (collectionId && !collections.length) throw new Error('Choose an active collection.');
  const rows = [];
  const changedItems = new Set();
  for (const collection of collections) {
    const destinations = new Map(collection.destinations.map(destination => [destination.id, destination]));
    for (const item of collection.items.filter(entry => !entry.archived).sort((a,b) => a.number - b.number)) {
      for (const record of item.records) {
        const destination = destinations.get(record.id);
        if (!destination || !record.selected || record.status !== 'scheduled' || !record.planned ||
            record.planned.slice(0,10) !== from) continue;
        changedItems.add(collection.id + ':' + item.id);
        rows.push({collectionId:collection.id, collection:collection.name, itemId:item.id, title:item.title,
          number:item.number, destinationId:record.id, destination:destination.name,
          before:record.planned, status:record.status, planned:to + record.planned.slice(10)});
      }
    }
  }
  return {name:collections.length === 1 ? collections[0].name : 'All collections',
    collectionId, from, to, rows, postCount:changedItems.size};
}

function findCollection(data, id, name) {
  const collections = activeCollections(data);
  if (name) {
    const clean = value => value.trim().toLowerCase().replace(/&/g, ' and ').replace(/\s+collection$/, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
    const wanted = clean(name);
    const exact = collections.filter(entry => entry.name.trim().toLowerCase() === name.trim().toLowerCase() || clean(entry.name) === wanted);
    const matches = exact.length ? exact : collections.filter(entry => {
      const candidate = clean(entry.name);
      return wanted.length > 2 && (candidate.includes(wanted) || wanted.includes(candidate));
    });
    if (matches.length === 1) return matches[0].id;
    if (matches.some(entry => entry.id === id)) return id;
    throw new Error(matches.length ? 'Several collections have that name. Choose one in the collection picker.' :
      'Could not find that collection. Choose one in the collection picker and ask again.');
  }
  if (collections.some(entry => entry.id === id)) return id;
  if (collections.length === 1) return collections[0].id;
  throw new Error('Choose a collection in the picker or include its name in your message.');
}

function localIntent(message, currentDay = today()) {
  if (typeof message !== 'string') return null;
  const text = message.toLowerCase();
  const unschedule = /\b(un[a-z]*dul\w*|unplan\w*)\b/.test(text) || /schedul\w*\s+hata/.test(text) ||
    (/\bdraft\b/.test(text) && /\b(schedul\w*|posts?)\b/.test(text));
  if (unschedule) {
    const overdue = /\b(overdue|past[ -]?due|missed|late)\b/.test(text);
    return {type:'unschedule', collection:'', useSelectedCollection:true, overdue};
  }
  const scheduling = /\b(schedul\w*|sch\w*d\w*|set|move|shift|transfer|reschedul\w*)\b/.test(text);
  if (!scheduling) return null;
  const contextual = [...text.matchAll(/\b(\d{1,2})\s*(?:tareekh|tarikh|tariq|date|ko|pe|par|pr|se|to|from)\b/g)].map(match => Number(match[1]));
  const days = (contextual.length >= 2 ? contextual : [...text.matchAll(/\b(\d{1,2})\b/g)].map(match => Number(match[1])))
    .filter(day => day >= 1 && day <= 31);
  if (days.length < 2) return null;
  const [fromDay, toDay] = days;
  const pad = day => String(day).padStart(2, '0');
  const month = currentDay.slice(0, 7);
  const valid = value => {
    const date = new Date(value + 'T00:00:00Z');
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value;
  };
  const from = month + '-' + pad(fromDay), to = month + '-' + pad(toDay);
  if (!valid(from) || !valid(to) || from === to) return null;
  return {type:'moveDate', from, to, collection:'', useSelectedCollection:false};
}

function latestPublication(data, collectionId, query) {
  const search = query.trim().toLowerCase();
  let latest;
  let undated = 0;
  for (const collection of activeCollections(data)) {
    if (collectionId && collection.id !== collectionId) continue;
    const destinations = new Map(collection.destinations.map(destination => [destination.id, destination]));
    for (const item of collection.items) {
      if (item.archived) continue;
      for (const record of item.records) {
        if (!record.selected || record.status !== 'published') continue;
        const destination = destinations.get(record.id);
        if (!destination || (destination.type !== search && destination.name.trim().toLowerCase() !== search)) continue;
        const date = record.published || record.planned || '';
        if (!date) undated++;
        if (latest && (latest.date > date || (latest.date === date && latest.actual >= Boolean(record.published)))) continue;
        latest = {collection, item, destination, date, actual:Boolean(record.published)};
      }
    }
  }
  if (!latest || (!latest.date && undated > 1)) return {post:null, undated};
  const {collection, item, destination, date, actual} = latest;
  return {undated, post:{
    collectionId:collection.id, collectionName:collection.name, itemId:item.id, title:item.title,
    destinationId:destination.id, destination:destination.name, date, actual,
    others:item.records.filter(record => record.selected && record.id !== destination.id)
      .flatMap(record => {
        const other = collection.destinations.find(entry => entry.id === record.id);
        return other ? [{id:other.id, name:other.name, status:record.status, published:record.published}] : [];
      }),
  }};
}

module.exports = {dateOnly, today, schedulePreview, overduePreview, unschedulePreview, moveDatePreview, findCollection, localIntent, latestPublication};
