import { access, constants, lstat, readFile, readdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { PNG } from 'pngjs';

const safeName = name => typeof name === 'string' &&
  /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.@ -]*$/u.test(name) && !name.endsWith(' ');

export function validateAssetNames(assets) {
  if (!Array.isArray(assets) || new Set(assets).size !== assets.length || !assets.every(safeName)) {
    throw new Error('--asset requires unique local filenames, not paths or URLs.');
  }
}

async function entries(directory, allowed) {
  const names = new Set(await readdir(directory));
  for (const name of names) {
    if (!allowed.has(name)) throw new Error(`Unexpected handoff entry${safeName(name) ? ` ${name}` : ''}.`);
  }
  return names;
}

async function regularFile(directory, names, name) {
  if (!names.has(name)) throw new Error(`Request the missing file ${name}.`);
  const path = join(directory, name);
  const info = await lstat(path);
  if (!info.isFile() || !info.size) throw new Error(`${name} must be a nonempty regular file, not a link.`);
  await access(path, constants.R_OK).catch(() => { throw new Error(`Cannot read ${name}.`); });
  return info.size;
}

async function readJson(directory, name) {
  const bytes = await readFile(join(directory, name));
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`Invalid JSON in ${name}.`);
  }
}

const imageTypes = new Map([['.png', 'image/png'], ['.jpeg', 'image/jpeg'], ['.jpg', 'image/jpeg']]);
const extension = name => extname(name).toLowerCase();
const isIndex = (index, list) => Number.isInteger(index) && index >= 0 && index < list.length;

function checkModel(name, model, files, usedBuffers) {
  if (model?.asset?.version !== '2.0') throw new Error(`${name} must be a glTF 2.0 model.`);
  const { images = [], buffers = [], textures = [], materials = [], bufferViews = [] } = model;
  for (const list of [images, buffers, textures, materials, bufferViews]) {
    if (!Array.isArray(list) || list.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new Error(`Invalid glTF dependency list in ${name}.`);
    }
  }
  const external = new Set([...images, ...buffers]);
  const pending = [model];
  while (pending.length) {
    const node = pending.pop();
    if ('extensions' in node || 'extensionsUsed' in node || 'extensionsRequired' in node ||
        ('uri' in node && !external.has(node))) {
      throw new Error(`Unsupported glTF dependency in ${name}.`);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') pending.push(value);
    }
  }
  for (const { uri } of external) {
    if (!safeName(uri)) throw new Error(`${name} requires local filenames, not paths or URLs.`);
    if (!files.has(uri)) throw new Error(`Request the undeclared file ${uri} required by ${name}.`);
  }
  for (const image of images) {
    const type = imageTypes.get(extension(image.uri));
    if (!type || 'bufferView' in image || ('mimeType' in image && image.mimeType !== type)) {
      throw new Error(`Invalid image ${image.uri} in ${name}.`);
    }
  }
  for (const { uri, byteLength } of buffers) {
    if (extension(uri) !== '.bin' || files.get(uri) !== byteLength) {
      throw new Error(`Invalid buffer type or byte length for ${uri} in ${name}.`);
    }
    usedBuffers.add(uri);
  }
  for (const { source } of textures) {
    if (!isIndex(source, images)) throw new Error(`Invalid texture source in ${name}.`);
  }
  for (const material of materials) {
    const pbr = material.pbrMetallicRoughness;
    const references = [pbr?.baseColorTexture, pbr?.metallicRoughnessTexture,
      material.normalTexture, material.occlusionTexture, material.emissiveTexture];
    if (references.some(ref => ref !== undefined && !isIndex(ref?.index, textures))) {
      throw new Error(`Invalid material texture in ${name}.`);
    }
  }
  for (const { buffer, byteOffset = 0, byteLength } of bufferViews) {
    if (!isIndex(buffer, buffers) || !Number.isSafeInteger(byteOffset) || byteOffset < 0 ||
        !Number.isSafeInteger(byteLength) || byteLength < 1 || byteOffset + byteLength > buffers[buffer].byteLength) {
      throw new Error(`Invalid buffer view in ${name}.`);
    }
  }
}

async function checkJpegs(directory, names) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch().catch(() => {
    throw new Error(`Cannot check ${names[0]}. Install Playwright Chromium to decode JPEG files.`);
  });
  try {
    const page = await browser.newPage({ offline: true });
    for (const name of names) {
      const bytes = await readFile(join(directory, name));
      if (bytes.length < 4 || bytes.readUInt16BE() !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9 ||
          !await page.evaluate(async data => {
            const image = await createImageBitmap(new Blob([data], { type: 'image/jpeg' })).catch(() => null);
            image?.close();
            return Boolean(image);
          }, new Uint8Array(bytes))) {
        throw new Error(`Invalid JPEG in ${name}.`);
      }
    }
  } finally {
    await browser.close();
  }
}

export async function checkAssets(directory) {
  const root = resolve(directory);
  if (!(await lstat(root)).isDirectory()) throw new Error('Expected a handoff directory, not a link.');
  const names = await entries(root, new Set(['build.json', 'prompt.md', 'assets']));
  await regularFile(root, names, 'build.json');
  await regularFile(root, names, 'prompt.md');
  const manifest = await readJson(root, 'build.json');
  if (typeof manifest?.stack !== 'string' || !manifest.stack.trim() || manifest.prompt !== 'prompt.md') {
    throw new Error('Expected a stack and prompt.md in build.json.');
  }
  const { assets } = manifest;
  validateAssetNames(assets);
  const dir = join(root, 'assets');
  if (names.has('assets') && !(await lstat(dir)).isDirectory()) {
    throw new Error('Expected an assets directory, not a link.');
  }
  const staged = names.has('assets') ? await entries(dir, new Set(assets)) : new Set();
  const files = new Map();
  for (const name of assets) files.set(name, await regularFile(dir, staged, name));

  const usedBuffers = new Set();
  const jpegs = [];
  const unchecked = [];
  for (const name of assets) {
    const ext = extension(name);
    if (ext === '.gltf') {
      checkModel(name, await readJson(dir, name), files, usedBuffers);
    } else if (ext === '.png') {
      const bytes = await readFile(join(dir, name));
      try {
        PNG.sync.read(bytes);
      } catch {
        throw new Error(`Invalid PNG in ${name}.`);
      }
    } else if (imageTypes.get(ext) === 'image/jpeg') {
      jpegs.push(name);
    } else {
      unchecked.push(name);
    }
  }
  if (jpegs.length) await checkJpegs(dir, jpegs);
  const unsupported = unchecked.filter(name => !usedBuffers.has(name));
  if (unsupported.length) return { staging: 'unverified', visibleUse: 'unverified', unsupported };
  return { staging: assets.length ? 'ready' : 'empty', visibleUse: 'unverified' };
}
