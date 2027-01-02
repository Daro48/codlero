import ts from "typescript";
import type { ProjectFile, ProjectChange, ProjectDiagnostic } from "./ts-protocol.ts";

type Init = { projectId: string; root: string; files: ProjectFile[] };
type Framework<T> = {
  detectFramework(files: readonly string[], packageText?: string): T;
  frameworkOptions(info: T, options: ts.CompilerOptions): Record<string, unknown>;
  frameworkScriptKind(path: string): "TS" | "TSX" | "JS" | "JSX" | undefined;
  frameworkTypeRoots(info: T, files: readonly string[]): string[];
};
type Params = Init & {
  changes: ProjectChange[]; path: string; offset: number; name: string; source?: string;
  data?: ts.CompletionEntryData; triggerCharacter?: ts.CompletionsTriggerCharacter;
  newName: string; start: number; end: number; codes: number[];
  query: string; maxResults?: number; options?: ts.FormatCodeSettings;
};
type Entry = { snapshot: ts.IScriptSnapshot; version: string };
type Group = { config: string; roots: string[]; errors: readonly ts.Diagnostic[]; service: ts.LanguageService };

// These compiler helpers are exported at runtime but omitted from typescript.d.ts.
// Using the compiler's matcher preserves include/exclude and extension precedence.
const compiler = ts as typeof ts & {
  getNormalizedAbsolutePath(path: string, root: string): string;
  getDirectoryPath(path: string): string;
  matchFiles(path: string, extensions: readonly string[] | undefined,
    excludes: readonly string[] | undefined, includes: readonly string[] | undefined,
    sensitive: boolean, cwd: string, depth: number | undefined,
    entries: (dir: string) => { files: string[]; directories: string[] },
    realpath: (path: string) => string): string[];
};
const parent = compiler.getDirectoryPath;
const libDir = "/__typescript/";
const script = /\.[cm]?[jt]sx?$/i;
const dependency = /\/node_modules\//;
const prefs: ts.UserPreferences = {
  includeCompletionsForModuleExports: true, includeCompletionsWithInsertText: true,
  providePrefixAndSuffixTextForRename: true, allowTextChangesInNewFiles: true,
};

export function createTsProject<T = unknown>(framework?: Framework<T>, libraries?: Record<string, string>) {
  let root = "/", revision = 0, dirty = true;
  const disk = new Map<string, Entry>(), opened = new Map<string, Entry>();
  const groups: Group[] = [];
  const missing = new Set<string>();
  const configured = new Set<string>();
  const dirs = new Map<string, { files: string[]; directories: string[] }>();
  const packages = new Map<string, string>();
  const normalize = (p: string) => compiler.getNormalizedAbsolutePath(p, root);
  const local = (p: string) => p.startsWith(root.endsWith("/") ? root : root + "/");

  function resolve(p: string) {
    const path = normalize(p);
    if (opened.has(path) || disk.has(path)) return path;
    // Resolve workspace package links against their source manifests.
    const match = /\/node_modules\/((?:@[^/]+\/)?[^/]+)(.*)$/.exec(path);
    const dir = match && packages.get(match[1]);
    return dir && match ? dir + match[2] : path;
  }

  function lookup(p: string) {
    const path = resolve(p);
    let entry = opened.get(path) ?? disk.get(path);
    if (!entry && /^\/__typescript\/lib[\w.-]*\.d\.ts$/.test(path)) {
      const name = path.slice(libDir.length);
      const text = libraries ? libraries[name] : ts.sys?.readFile(parent(ts.getDefaultLibFilePath({})) + "/" + name);
      if (text !== undefined) {
        entry = { snapshot: ts.ScriptSnapshot.fromString(text), version: "lib" };
        disk.set(path, entry);
      }
    }
    if (!entry && local(path) && /\.(?:json|[cm]?[jt]sx?)$/i.test(path)) missing.add(path);
    return entry;
  }
  function readFile(p: string) {
    const s = lookup(p)?.snapshot;
    return s?.getText(0, s.getLength());
  }
  const fs = {
    useCaseSensitiveFileNames: true,
    readFile, fileExists: p => !!lookup(p),
    readDirectory: (path, ext, exclude, include, depth) =>
      compiler.matchFiles(path, ext, exclude, include, true, root, depth,
        dir => dirs.get(resolve(dir)) ?? { files: [], directories: [] }, resolve),
  } satisfies ts.ParseConfigHost;

  function reset() {
    for (const group of groups) group.service.dispose();
    groups.length = 0;
    dirs.clear();
    packages.clear();
    missing.clear();
    configured.clear();
  }
  function dispose() {
    reset();
    disk.clear();
    opened.clear();
    dirty = true;
  }
  function update(changes: ProjectChange[]) {
    for (const change of changes) {
      const path = normalize(change.path);
      const wasOpen = opened.has(path);
      const before = opened.get(path) ?? disk.get(path);
      if (change.open === false || (change.open && change.text === null)) opened.delete(path);
      const target = change.open ? opened : disk;
      if (change.text !== null) {
        target.set(path, { snapshot: ts.ScriptSnapshot.fromString(change.text), version: change.version + ":" + ++revision });
      } else if (change.open === undefined) disk.delete(path);
      const after = opened.get(path) ?? disk.get(path);
      if (before !== after) {
        revision++;
        const ownershipChanged = wasOpen !== opened.has(path) && !configured.has(path);
        if (!before || !after || /\.json$/i.test(path) || ownershipChanged) dirty = true;
      }
    }
  }
  function initialize(init: Init) {
    dispose();
    root = compiler.getNormalizedAbsolutePath(init.root, "/").replace(/([^:])\/$/, "$1");
    update(init.files);
  }

  function rebuild() {
    reset();
    const files = [...new Set([...disk.keys(), ...opened.keys()])].filter(p => !p.startsWith(libDir));
    for (const path of files) {
      let child = path;
      for (let dir = parent(child); dir !== child; dir = parent(child)) {
        const known = dirs.has(dir);
        const entry = dirs.get(dir) ?? { files: [], directories: [] };
        dirs.set(dir, entry);
        (child === path ? entry.files : entry.directories).push(child.slice(dir.length).replace(/^\//, ""));
        if (known) break;
        child = dir;
      }
      if (path.endsWith("/package.json") && !dependency.test(path) && parent(path) !== root) {
        const name = ts.parseConfigFileTextToJson(path, readFile(path)!).config?.name;
        if (typeof name === "string") packages.set(name, parent(path));
      }
    }
    const configs = files.filter(p => !dependency.test(p) && /\/[jt]sconfig\.json$/i.test(p));
    const seen = new Set<string>();
    function add(config: string, parsed: ts.ParsedCommandLine) {
      const dir = parent(config);
      const paths = files.filter(p => p.startsWith(dir.endsWith("/") ? dir : dir + "/"));
      const explicit = parsed.options;
      const info = framework?.detectFramework(paths, readFile(normalize(dir + "/package.json")) ?? readFile(normalize("package.json")));
      const options: ts.CompilerOptions = framework
        ? { ...framework.frameworkOptions(info!, explicit) as ts.CompilerOptions, ...explicit } : explicit;
      const roots = [...new Set([...parsed.fileNames, ...(framework?.frameworkTypeRoots(info!, paths) ?? [])])];
      const host: ts.LanguageServiceHost & { useSourceOfProjectReferenceRedirect(): boolean } = {
        ...fs,
        useCaseSensitiveFileNames: () => true,
        getCompilationSettings: () => options,
        getProjectReferences: () => parsed.projectReferences,
        useSourceOfProjectReferenceRedirect: () => !options.disableSourceOfProjectReferenceRedirect,
        getProjectVersion: () => String(revision),
        getCurrentDirectory: () => dir,
        getScriptFileNames: () => roots,
        getScriptVersion: p => lookup(p)?.version ?? "",
        getScriptSnapshot: p => lookup(p)?.snapshot,
        getScriptKind: p => ts.ScriptKind[framework?.frameworkScriptKind(p) ?? "Unknown"],
        getDefaultLibFileName: opts => libDir + ts.getDefaultLibFileName(opts),
        getDirectories: dir => dirs.get(resolve(dir))?.directories ?? [],
        realpath: resolve,
      };
      groups.push({ config, roots, errors: parsed.errors, service: ts.createLanguageService(host) });
    }
    for (const config of configs) {
      if (seen.has(config)) continue;
      seen.add(config);
      const source = ts.readJsonConfigFile(config, readFile);
      const parsed = ts.parseJsonSourceFileConfigFileContent(source, fs, parent(config), {}, config);
      for (const file of parsed.fileNames) configured.add(file);
      add(config, parsed);
      for (const ref of parsed.projectReferences ?? []) {
        const path = ts.resolveProjectReferencePath(ref);
        if (lookup(path)) configs.push(path);
      }
    }
    // A solution may omit a sibling config (e.g. tsconfig.next.json).
    // Only activate it for an unmatched open root. Keep these roots out of
    // configured so closing the last draft rebuilds the normal solution.
    const extra = new Set<string>();
    const unmatched = [...opened.keys()].filter(p => script.test(p) && !dependency.test(p) &&
      !configured.has(p) && !groups.some(g => g.service.getProgram()?.getSourceFile(p)));
    if (unmatched.length) {
      const candidates = files.filter(p => !seen.has(p) && !dependency.test(p) &&
        /\/[jt]sconfig\..+\.json$/i.test(p) && unmatched.some(f => f.startsWith(parent(p) + "/")))
        .sort((a, b) => parent(b).length - parent(a).length || a.localeCompare(b));
      for (const config of candidates) {
        const source = ts.readJsonConfigFile(config, readFile);
        const parsed = ts.parseJsonSourceFileConfigFileContent(source, fs, parent(config), {}, config);
        if (!unmatched.some(p => !extra.has(p) && parsed.fileNames.includes(p))) continue;
        add(config, parsed);
        for (const file of parsed.fileNames) extra.add(file);
      }
    }
    const loose = files.filter(p => script.test(p) && !dependency.test(p) && !configured.has(p) && !extra.has(p) &&
      (!configs.some(c => p.startsWith(parent(c) + "/")) ||
        (opened.has(p) && !groups.some(g => g.service.getProgram()?.getSourceFile(p)))));
    if (loose.length) add(normalize("tsconfig.json"), {
      fileNames: loose, errors: [], options: {
        allowJs: true, noEmit: true, target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
    });
    groups.sort((a, b) => parent(b.config).length - parent(a.config).length);
    dirty = false;
  }

  function diagnostics(path?: string) {
    const result = new Map<string, ProjectDiagnostic>();
    for (const { service, config, errors } of groups) {
      const program = service.getProgram()!;
      const file = path && program.getSourceFile(path);
      if (path && !file && config !== path) continue;
      function collect(items: readonly ts.Diagnostic[]) {
        for (const d of items) {
          const item: ProjectDiagnostic = {
            path: d.file?.fileName ?? config, start: d.start ?? 0, length: d.length ?? 0,
            code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
            severity: d.category === ts.DiagnosticCategory.Error ? "error"
              : d.category === ts.DiagnosticCategory.Warning ? "warning" : "info",
          };
          result.set(JSON.stringify(item), item);
        }
      }
      collect(errors);
      collect(program.getOptionsDiagnostics());
      collect(program.getGlobalDiagnostics());
      if (!path || file) {
        collect(program.getSyntacticDiagnostics(file || undefined));
        collect(program.getSemanticDiagnostics(file || undefined));
      }
    }
    return [...result.values()];
  }

  function request(method: string, params: unknown): unknown {
    const p = (params ?? {}) as Params;
    if (method === "initialize") return initialize(p);
    if (method === "update") return update(p.changes);
    if (method === "dispose") return dispose();
    if (dirty) rebuild();
    if (method === "missingFiles") return [...missing];
    const path = p.path && normalize(p.path);
    if (method === "diagnostics") return diagnostics(path);
    if (method === "symbols") {
      const items = groups.flatMap(g => g.service.getNavigateToItems(p.query, p.maxResults, undefined, false, true));
      return [...new Map(items.map(item => [JSON.stringify(item), item])).values()].slice(0, p.maxResults);
    }
    const group = groups.find(g => g.roots.includes(path)) ??
      groups.find(g => g.service.getProgram()?.getSourceFile(path));
    if (!group || !group.service.getProgram()?.getSourceFile(path)) return undefined;
    const service = group.service;
    const pos = p.offset;
    const format = { ...ts.getDefaultFormatCodeSettings("\n"), ...p.options };
    switch (method) {
      case "completion": {
        const result = service.getCompletionsAtPosition(path, pos, { ...prefs, triggerCharacter: p.triggerCharacter }, format);
        if (!result) return undefined;
        // Internal completion symbols may retain the entire compiler graph.
        return { ...result, entries: result.entries.map(({ symbol: _symbol, ...entry }) => entry) };
      }
      case "completionDetails": return service.getCompletionEntryDetails(path, pos, p.name, format, p.source, prefs, p.data);
      case "hover": return service.getQuickInfoAtPosition(path, pos);
      case "definition": return service.getDefinitionAtPosition(path, pos);
      case "references": return service.findReferences(path, pos);
      case "rename": {
        if (!service.getRenameInfo(path, pos, prefs).canRename) return [];
        return (service.findRenameLocations(path, pos, false, false, prefs) ?? []).map(loc => ({
          path: loc.fileName, ...loc.textSpan, newText: (loc.prefixText ?? "") + p.newName + (loc.suffixText ?? ""),
        }));
      }
      case "codeFixes": return service.getCodeFixesAtPosition(path, p.start, p.end, p.codes, format, prefs);
      case "signatureHelp": return service.getSignatureHelpItems(path, pos, undefined);
      case "format": return service.getFormattingEditsForDocument(path, format);
      default: throw new Error("Unknown TypeScript method " + method);
    }
  }
  return { initialize, update, request, dispose };
}
