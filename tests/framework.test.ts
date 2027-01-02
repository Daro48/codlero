import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { detectFramework, frameworkOptions, frameworkScriptKind, frameworkTypeRoots } from '../src/framework-support.ts';

const dir = fileURLToPath(new URL('./fixtures/frameworks/', import.meta.url)).replaceAll('\\', '/');
const path = (file: string) => dir + file;

test('script kinds, metadata, explicit options and scoped environment declarations', () => {
  assert.deepEqual(['x.TSX','x.jsx','x.d.mts','x.cts','x.cjs','x.mjs','x.css'].map(frameworkScriptKind),
    ['TSX','JSX','TS','TS','JS','JS',undefined]);
  const files = ['/p/next-env.d.ts','/p/.next/types/routes.d.ts','/p/.next/dev/types/validator.ts',
    '/p/vite-env.d.ts','/p/node_modules/vite/client.d.ts','/p/other.ts'];
  const info = detectFramework(files, '{');
  assert.deepEqual(info, { react:true, next:true, vite:true });
  assert.deepEqual(frameworkTypeRoots(info, files), files.slice(0,4));
  assert.deepEqual(frameworkTypeRoots(info, files.slice(4)), [files[4]]);
  const opts = { jsx:5, jsxImportSource:'custom', types:[], module:1, allowJs:false };
  assert.deepEqual(frameworkOptions(info, opts), opts);
  assert.equal(detectFramework([], '{"peerDependencies":{"@types/react":"*"}}').react, true);
  assert.equal(detectFramework(['/p/vite.config.mts']).react, false);
});

test('compare framework defaults with installed TypeScript and real declarations', {
  skip: !existsSync(path('node_modules/typescript/lib/typescript.js')) && 'Install fixture dependencies with npm install --prefix tests/fixtures/frameworks --ignore-scripts --no-package-lock',
}, async () => {
  const {default: ts} = await import('./fixtures/frameworks/node_modules/typescript/lib/typescript.js');
  const config = (file: string) => ts.getParsedCommandLineOfConfigFile(path(file), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic(d) { assert.fail(String(d.messageText)); },
  })!;
  const references = config('tsconfig.json').projectReferences!;
  assert.deepEqual(references.map(r => r.path.split('/').pop()), ['tsconfig.app.json','tsconfig.node.json']);
  const app = config('tsconfig.app.json');
  const node = config('tsconfig.node.json');
  const check = (files, options) => ts.getPreEmitDiagnostics(ts.createProgram(files, options));
  const clean = diagnostics => assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: s => s, getCurrentDirectory: () => dir, getNewLine: () => '\n',
  }));
  clean([...app.errors, ...node.errors, ...check(node.fileNames, node.options)]);
  const vite = detectFramework(app.fileNames, '{"dependencies":{"react":"^19","vite":"^8"}}');
  const {jsx, module, moduleResolution, ...base} = app.options;
  const defaults = frameworkOptions(vite, base);
  assert.deepEqual(defaults, app.options);
  const files = [...app.fileNames.filter(f => !f.endsWith('vite-env.d.ts')), ...frameworkTypeRoots(vite, app.fileNames)];
  clean(check(files, defaults));
  clean(check(files, frameworkOptions(vite, {...base, jsx:ts.JsxEmit.ReactJSXDev, jsxImportSource:'react'})));
  const classic = frameworkOptions(vite, {...base, jsxFactory:'React.createElement', jsxFragmentFactory:'React.Fragment'});
  assert.equal(classic.jsx, ts.JsxEmit.React);
  clean(check([path('classic.tsx')], classic));
  const bad = check([...files, path('invalid.tsx')], defaults);
  assert.deepEqual(bad.map(d => [d.file?.fileName.split('/').pop(), d.code]),
    [2307,2741,2322,2339,2322,2741].map(code => ['invalid.tsx',code]));
  const withoutEnv = files.filter(f => !f.endsWith('vite-env.d.ts'));
  clean(check([...withoutEnv, ...frameworkTypeRoots(vite, [path('node_modules/vite/client.d.ts')])], defaults));
  const nextConfig = config('tsconfig.next.json');
  clean(nextConfig.errors);
  const nextFiles = nextConfig.fileNames;
  const next = detectFramework(nextFiles, ts.sys.readFile(path('package.json')));
  const mixed = [...app.fileNames, ...nextFiles, path('tsconfig.json')];
  assert.deepEqual(frameworkTypeRoots(next, mixed), []);
  const {jsx: nextJsx, ...nextBase} = nextConfig.options;
  const options = frameworkOptions(next, nextBase);
  assert.deepEqual(options, nextConfig.options);
  assert.equal(options.jsx, ts.JsxEmit.Preserve);
  clean(check([path('page.tsx'), ...frameworkTypeRoots(next, nextFiles)], options));
});
