// Link-checks browser ES modules without running them: syntax, missing files, and missing named exports.
// Usage: node --experimental-vm-modules supervisor/linkcheck.js <gameDir> <file.js>...
// Prints JSON { errors: string[] }.

import vm from 'node:vm';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';

const [, , gameDir, ...entries] = process.argv;
const THREE = config.paths.three;
const rel = (f) => (f.startsWith(gameDir) ? path.relative(gameDir, f) : f);

function resolveSpecifier(spec, fromFile) {
  if (spec === 'three') return path.join(THREE, 'build/three.module.js');
  if (spec.startsWith('three/addons/')) return path.join(THREE, 'examples/jsm', spec.slice('three/addons/'.length));
  if (spec.startsWith('/vendor/three/')) return path.join(THREE, spec.slice('/vendor/three/'.length));
  if (spec.startsWith('/client/') || spec.startsWith('/shared/')) return path.join(gameDir, spec);
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const file = path.resolve(path.dirname(fromFile), spec);
    if (!/^(client|shared)[\\/]/.test(path.relative(gameDir, file))) {
      throw new Error(`${rel(fromFile)}: cannot import "${spec}": browsers only get files in client/ and shared/. Move what both sides need to shared/.`);
    }
    return file;
  }
  throw new Error(`${rel(fromFile)}: cannot resolve import "${spec}" (only relative paths, /client/, /shared/, "three" and "three/addons/..." are available in the browser)`);
}

async function exportNamesOf(file) {
  try {
    return Object.keys(await import(pathToFileURL(file).href));
  } catch {
    const src = await fs.readFile(file, 'utf8');
    const names = new Set();
    for (const m of src.matchAll(/export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([\w$]+)/g)) names.add(m[1]);
    for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop();
        if (name) names.add(name);
      }
    }
    if (/export\s+default/.test(src)) names.add('default');
    return [...names];
  }
}

async function checkEntry(entry) {
  const cache = new Map();
  async function load(file, from) {
    if (cache.has(file)) return cache.get(file);
    let mod;
    if (file.startsWith(THREE)) {
      const names = await exportNamesOf(file);
      mod = new vm.SyntheticModule(names, function () {
        for (const n of names) this.setExport(n, undefined);
      }, { identifier: file });
    } else {
      let src;
      try {
        src = await fs.readFile(file, 'utf8');
      } catch {
        throw new Error(`${from ? rel(from) : 'entry'}: imported file does not exist: ${rel(file)}`);
      }
      try {
        mod = new vm.SourceTextModule(src, { identifier: file });
      } catch (err) {
        const where = err.stack.split('\n    at ')[0].replaceAll(gameDir + path.sep, '');
        throw new Error(where);
      }
    }
    cache.set(file, mod);
    return mod;
  }
  const root = await load(entry);
  // link() also instantiates, which is where missing named exports are reported.
  await root.link((spec, referencing) => load(resolveSpecifier(spec, referencing.identifier), referencing.identifier));
  if (path.dirname(entry) === path.join(path.resolve(gameDir), 'client', 'features') && !Reflect.has(root.namespace, 'default')) {
    throw new Error(`${rel(entry)}: every file in client/features/ needs an "export default (game) => { ... }". Move helpers to another folder.`);
  }
}

const errors = [];
for (const entry of entries) {
  try {
    await checkEntry(path.resolve(entry));
  } catch (err) {
    const msg = String(err.message || err);
    if (!errors.includes(msg)) errors.push(msg);
  }
}
process.stdout.write(JSON.stringify({ errors }));
