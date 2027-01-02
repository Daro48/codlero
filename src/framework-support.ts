export interface FrameworkInfo {
  react: boolean;
  vite: boolean;
  next: boolean;
  jsxImportSource?: string;
  hasJsx?: boolean;
  classic?: boolean;
}

export function frameworkScriptKind(path: string): 'TS' | 'TSX' | 'JS' | 'JSX' | undefined {
  switch (path.slice(path.lastIndexOf('.') + 1).toLowerCase()) {
    case 'tsx': return 'TSX';
    case 'jsx': return 'JSX';
    case 'ts': case 'cts': case 'mts': return 'TS';
    case 'js': case 'cjs': case 'mjs': return 'JS';
    default: return undefined;
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function detectFramework(files: readonly string[], packageText?: string): FrameworkInfo {
  let pkg: Record<string, unknown> = {};
  try {
    if (packageText) pkg = object(JSON.parse(packageText));
  } catch {
    // An incomplete package.json during editing still permits file-based detection.
  }
  const deps = {
    ...object(pkg.peerDependencies), ...object(pkg.optionalDependencies),
    ...object(pkg.devDependencies), ...object(pkg.dependencies),
  };
  const has = (name: string) => typeof deps[name] === 'string';
  const next = has('next') || files.some(path =>
    /\/(?:next-env\.d\.ts|next\.config\.[cm]?[jt]s|\.next\/(?:dev\/)?types\/.+\.ts)$/.test(path));
  const vite = has('vite') || has('vite/client') || has('@vitejs/plugin-react') ||
    has('@vitejs/plugin-react-swc') || files.some(path =>
      /\/(?:vite-env\.d\.ts|vite\.config\.[cm]?[jt]s)$/.test(path));
  const react = next || ['react', 'react-dom', '@types/react', '@types/react-dom',
    'react/jsx-runtime', 'react/jsx-dev-runtime', '@vitejs/plugin-react',
    '@vitejs/plugin-react-swc'].some(has);
  const info: FrameworkInfo = { react, vite, next };
  if (files.some(path => /\.[jt]sx$/i.test(path) && !path.includes('/node_modules/'))) {
    info.hasJsx = true;
  }
  if (typeof pkg.jsxImportSource === 'string' && pkg.jsxImportSource.trim()) {
    info.jsxImportSource = pkg.jsxImportSource;
  }
  const version = typeof deps.react === 'string' && /^[~^]?(\d+)(?:\.|$)/.exec(deps.react);
  if (version && Number(version[1]) < 17) info.classic = true;
  return info;
}

// Numeric TypeScript API values, checked against the fixture compiler in tests.
// This module can also run on the editor thread without loading the compiler.
const jsx = { preserve: 1, react: 2, automatic: 4 };
const esNext = 99;
const bundler = 100;

export function frameworkOptions(
  info: FrameworkInfo, explicitOptions: Record<string, unknown>,
): Record<string, unknown> {
  const options = { ...explicitOptions };
  const factory = options.jsxFactory !== undefined || options.jsxFragmentFactory !== undefined;
  if (!factory && info.jsxImportSource && options.jsx !== jsx.react) {
    options.jsxImportSource ??= info.jsxImportSource;
  }
  if (options.jsx === undefined) {
    if (factory) options.jsx = jsx.react;
    else if (info.next) options.jsx = jsx.preserve;
    else if (options.jsxImportSource) options.jsx = jsx.automatic;
    else if (info.react) options.jsx = info.classic ? jsx.react : jsx.automatic;
    else if (info.hasJsx) options.jsx = jsx.preserve;
  }
  if ((info.react || info.vite || info.next) &&
      options.module === undefined && options.moduleResolution === undefined) {
    options.module = esNext;
    options.moduleResolution = bundler;
  }
  return options;
}

// Extra program root files only. TypeScript resolves React, its JSX runtimes
// and @types via normal module resolution, respecting types and typeRoots.
export function frameworkTypeRoots(info: FrameworkInfo, files: readonly string[]): string[] {
  // The host passes all workspace paths, including sibling project files.
  // In mixed workspaces only the parsed config can assign declarations safely.
  if (info.next && info.vite && files.some(path =>
    !path.includes('/node_modules/') && /(?:^|\/)[jt]sconfig(?:\.[^/]+)?\.json$/i.test(path))) {
    return [];
  }
  const roots = new Set<string>();
  const clients: string[] = [];
  let viteEnv = false;
  for (const path of files) {
    if (path.includes('/node_modules/')) {
      if (info.vite && path.endsWith('/node_modules/vite/client.d.ts')) clients.push(path);
      continue;
    }
    if (info.vite && path.endsWith('/vite-env.d.ts')) {
      roots.add(path);
      viteEnv = true;
    }
    if (info.next && (path.endsWith('/next-env.d.ts') ||
        /\/\.next\/(?:dev\/)?types\/.+\.ts$/.test(path))) roots.add(path);
  }
  if (!viteEnv && clients.length === 1) roots.add(clients[0]);
  return [...roots];
}
