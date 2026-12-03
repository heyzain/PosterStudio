'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {fieldValue, label, text} = require('./destinations.cjs');
const {validateImageBytes} = require('./storage.cjs');
const {assetMime} = require('./workspace.cjs');

const MB = 1024 * 1024;
const normalize = value => value.trim().toLowerCase();

async function readBounded(file, limit, reserve = () => {}) {
  if (!(await fs.stat(file)).isFile()) throw new Error('Choose a regular file.');
  const handle = await fs.open(file,'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size || info.size > limit) {
      throw new Error('Choose a nonempty file up to ' + limit / MB + ' MB.');
    }
    reserve(info.size);
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const {bytesRead} = await handle.read(bytes,length,bytes.length - length,length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size) throw new Error('The file changed while reading it.');
    return bytes.subarray(0,length);
  } finally {
    await handle.close();
  }
}

function localAssetPath(root, value) {
  if (/[\x00-\x1F]/.test(value) || /^[\\/]{2}/.test(value) || /^(?![a-z]:[\\/]).+:/i.test(value) ||
      (process.platform === 'win32' && /[:*?<>|"]/.test(value.replace(/^[a-z]:/i,'')))) {
    throw new Error('Use a local file path.');
  }
  const filename = value.replace(/[\\/]/g,path.sep);
  if (process.platform === 'win32' &&
      (/^[\\/](?![\\/])/.test(filename) || filename.split(/[\\/]/).some(part => /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[. ]|$)/i.test(part)))) {
    throw new Error('Use a local file path.');
  }
  if (process.platform !== 'win32' && /^[a-z]:/i.test(filename)) throw new Error('Use a path from this computer.');
  const absolute = path.isAbsolute(filename);
  const file = path.resolve(root,filename);
  if (!absolute && outside(root,file)) throw new Error('Relative paths must stay inside the images folder.');
  return {file, absolute};
}

function outside(root, file) {
  const relative = path.relative(root,file);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}

function convertField(field, raw) {
  if (field.type === 'tags') return raw.split(/[,;\n]/).map(value => value.trim()).filter(Boolean);
  if (field.type === 'checkbox') {
    if (/^(true|yes|1)$/i.test(raw)) return true;
    if (/^(false|no|0)$/i.test(raw)) return false;
    throw new Error('Enter yes or no.');
  }
  if (field.type === 'number') return Number(raw);
  if (field.type === 'select') {
    const options = field.options.filter(option => !option.archived && normalize(option.label) === normalize(raw));
    if (options.length !== 1) throw new Error('Use the label of an available option.');
    return options[0].id;
  }
  return ['text','long'].includes(field.type) ? raw : raw.trim();
}

function assetLoader(store, directory, staged) {
  let bytesUsed = 0;
  const files = new Map();
  const resolvedPaths = new Map();
  return async function asset(raw, kind) {
    const value = String(raw).trim().replace(/^"([^"]+)"$/,'$1');
    const {file, absolute} = localAssetPath(directory,value);
    const ext = path.extname(file).slice(1).toLowerCase().replace(/^jpeg$/,'jpg');
    const image = Object.hasOwn(assetMime,ext);
    if (kind === 'image' && !image) throw new Error('Choose a PNG, JPG, or WebP image.');
    if (!resolvedPaths.has(file)) {
      resolvedPaths.set(file,fs.realpath(file).catch(() => { throw new Error('File not found.'); }));
    }
    const resolved = await resolvedPaths.get(file);
    if (/^[\\/]{2}/.test(resolved) || (!absolute && outside(directory,resolved))) {
      throw new Error('Choose a local file inside the images folder or enter a full local path.');
    }
    if (!files.has(resolved)) {
      files.set(resolved,(async () => {
        const bytes = await readBounded(resolved,30 * MB,size => {
          if (bytesUsed + size > 512 * MB) throw new Error('Import up to 512 MB of files per batch.');
          bytesUsed += size;
        });
        const data = image ? validateImageBytes(bytes,assetMime[ext]) : {bytes,ext:'bin'};
        const entry = await store.storeAsset(data.bytes,file,data.ext,{draft:true});
        staged.add(entry.id);
        return entry;
      })());
    }
    const entry = await files.get(resolved);
    if (kind === 'image' && !Object.hasOwn(assetMime,entry.id.split('.').at(-1))) {
      throw new Error('Choose a PNG, JPG, or WebP image.');
    }
    return entry;
  };
}

module.exports = {readBounded, localAssetPath, assetLoader, convertField, normalize};
