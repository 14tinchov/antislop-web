import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const packages = {
  playwright: async () => {
    const { chromium } = await import('playwright');
    return typeof chromium?.launch === 'function' && chromium;
  },
  pngjs: async () => typeof (await import('pngjs')).PNG?.sync?.read === 'function',
};

function fail(name, message) {
  console.log(`FAIL ${name}: ${message}`);
  process.exitCode = 1;
}

async function checkPackage(name, expected) {
  const reinstall = 'Run npm ci in the checkout or reinstall the tarball in your project.';
  try {
    const path = require.resolve(`${name}/package.json`);
    const { version } = JSON.parse(await readFile(path, 'utf8'));
    if (version !== expected) {
      const found = /^\d+\.\d+\.\d+$/.test(version) ? version : 'unknown version';
      fail(name, `Found ${found}, expected ${expected}. ${reinstall}`);
      return;
    }
    const api = await packages[name]();
    if (!api) return fail(name, `Missing required API in ${expected}. ${reinstall}`);
    console.log(`OK ${name}: ${version}`);
    return api;
  } catch {
    fail(name, `Cannot load ${expected}. ${reinstall}`);
  }
}

async function checkBrowser(chromium, channel) {
  if (!chromium) {
    fail(channel, 'Fix playwright first, then rerun the doctor.');
    return;
  }
  try {
    const browser = await chromium.launch({ channel });
    let version;
    try {
      version = browser.version();
    } finally {
      await browser.close();
    }
    console.log(`OK ${channel}: ${version}`);
  } catch {
    fail(channel, channel === 'chrome'
      ? 'Install Google Chrome or unset STYLE_CHROME.'
      : 'Run npx --no-install playwright install chromium. On Linux, add --with-deps for missing libraries.');
  }
}

async function doctor() {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    if (!/^>=\d+$/.test(manifest.engines.node) ||
        !Object.keys(packages).every(name => /^\d+\.\d+\.\d+$/.test(manifest.dependencies[name]))) {
      return fail('package.json', 'Restore the Node requirement and pinned dependencies.');
    }
  } catch {
    return fail('package.json', 'Restore the project manifest and rerun the doctor.');
  }

  const minimum = Number(manifest.engines.node.slice(2));
  if (Number(process.versions.node.split('.')[0]) < minimum) {
    fail('node', `Found ${process.version}. Install Node.js ${minimum} or newer.`);
  } else {
    console.log(`OK node: ${process.version}`);
  }
  const chromium = await checkPackage('playwright', manifest.dependencies.playwright);
  await checkPackage('pngjs', manifest.dependencies.pngjs);
  await checkBrowser(chromium, 'chromium');
  if (process.env.STYLE_CHROME === '1') await checkBrowser(chromium, 'chrome');
}

await doctor();
console.log('OPTIONAL vision/model: Not checked. Local capture needs no provider or API key.');
