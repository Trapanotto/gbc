// Builds gbc.bundle.js: all modules in one classic script, so index.html also
// works when opened directly from disk (file://), where ES modules are blocked.
// No dependencies. Usage: node tools/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORDER = ['utils', 'settings', 'rewind', 'storage', 'recent', 'cheats', 'ppu', 'cpu', 'mmu', 'apu', 'sgb-border', 'sgb', 'io', 'link', 'printer', 'debugger', 'main'];
const WORKLET_EXPR = "new URL('./audio-worklet.js', import.meta.url).href";
const read = (f) => readFileSync(path.join(root, 'js', f), 'utf8').replace(/\r\n/g, '\n');

export function build() {
    let out = '// GENERATED FILE - do not edit. Source: js/*.js, rebuild with: node tools/build.mjs\n';
    out += '(function () {\n"use strict";\nconst __modules = {};\n';
    // The audio worklet must be loaded from a URL; embed its source and hand out a Blob URL.
    out += `const __workletSource = ${JSON.stringify(read('audio-worklet.js'))};\n`;
    out += 'let __workletUrlCache = null;\n';
    out += 'function __workletUrl() {\n    if (!__workletUrlCache) __workletUrlCache = URL.createObjectURL(new Blob([__workletSource], { type: "text/javascript" }));\n    return __workletUrlCache;\n}\n';

    for (const name of ORDER) {
        let src = read(name + '.js');
        const exports = [];
        src = src.replace(/^import\s*\{([^}]*)\}\s*from\s*'\.\/([\w-]+)\.js';?$/gm, (_, names, mod) => {
            if (!ORDER.includes(mod) || ORDER.indexOf(mod) >= ORDER.indexOf(name)) throw new Error(`${name}.js imports ${mod}.js, which is not bundled before it`);
            return `const {${names}} = __modules[${JSON.stringify(mod)}];`;
        });
        src = src.replace(/^export\s+(class|const|let|function)\s+(\w+)/gm, (_, kind, id) => { exports.push(id); return `${kind} ${id}`; });
        src = src.split(WORKLET_EXPR).join('__workletUrl()');
        if (/^\s*(import|export)\b/m.test(src) || src.includes('import.meta') || /\bimport\s*\(/.test(src)) {
            throw new Error(`${name}.js uses module syntax the bundler does not understand`);
        }
        out += `\n// ---- js/${name}.js ----\n__modules[${JSON.stringify(name)}] = (function () {\n${src}\nreturn { ${exports.join(', ')} };\n})();\n`;
    }
    return out + '})();\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const code = build();
    writeFileSync(path.join(root, 'gbc.bundle.js'), code);
    console.log(`gbc.bundle.js written (${(code.length / 1024).toFixed(0)} KB)`);
}
