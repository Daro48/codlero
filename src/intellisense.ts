import type { CancellationToken, IDisposable, editor, languages, IPosition } from "monaco-editor";
import type * as ts from "typescript";
import { picker, localPath } from "./intellisense-symbols.ts";

type Model = editor.ITextModel;
type Edit = ts.TextSpan & { path: string; newText: string };
export interface IntelliSenseClient {
  projectPath(): string;
  request(method: string, params: unknown, token?: CancellationToken): Promise<unknown>;
  fileText(path: string): Promise<string | null>;
  fileVersion(path: string): Promise<string | null>;
  applyEdits(edits: (Edit & { version: string })[]): Promise<boolean>;
  openFile(path: string, offset: number): Promise<void>;
}

const display = (parts?: readonly ts.SymbolDisplayPart[]) => parts?.map(p => p.text).join("") ?? "";
const docs = (info: { documentation?: ts.SymbolDisplayPart[]; tags?: ts.JSDocTagInfo[] }) => ({
  value: [display(info.documentation), ...(info.tags ?? []).map(t => "**@" + t.name + "** " + display(t.text))].join("\n\n")
});
const pathOf = (model: Model) => model.uri.fsPath.replaceAll("\\", "/");
function range(model: Model, span: ts.TextSpan) {
  const a = model.getPositionAt(span.start), b = model.getPositionAt(span.start + span.length);
  return { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
}

function lines(text: string) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n?|\n/g)) starts.push(match.index! + match[0].length);
  return {
    position(offset: number) {
      let lo = 0, hi = starts.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid;
      }
      return { lineNumber: lo + 1, column: offset - starts[lo] + 1 };
    },
    offset(p: IPosition) { return starts[p.lineNumber - 1] + p.column - 1; }
  };
}

const registrations = new WeakMap<typeof import("monaco-editor").editor, IDisposable>();

export function registerIntelliSense(monaco: typeof import("monaco-editor"), client: IntelliSenseClient): IDisposable {
  const { languages: lang, editor: api } = monaco;
  const ids = ["typescript", "javascript", "typescriptreact", "javascriptreact", "jsx", "tsx"];
  // Scope Monaco's exclusive selector to this workspace so other files retain fallback providers.
  const base = monaco.Uri.file(client.projectPath()).fsPath ?? client.projectPath();
  const selector = ids.map(language => ({ language, scheme: "file", exclusive: true,
    pattern: { base, pattern: "**/*" }
  }));
  registrations.get(api)?.dispose();
  let disposed = false;
  function context(model: Model, token?: CancellationToken) {
    const path = pathOf(model), root = client.projectPath(), version = model.getVersionId();
    const valid = () => !disposed && !token?.isCancellationRequested && !model.isDisposed() &&
      version === model.getVersionId() && root === client.projectPath() && localPath(root, path);
    async function ask<T>(method: string, params: object, cancel = token) {
      if (!valid() || cancel?.isCancellationRequested) return;
      try {
        const result = await client.request(method, { path, ...params }, cancel);
        if (valid() && !cancel?.isCancellationRequested) return result as T | undefined;
      } catch (error) { if (valid() && !cancel?.isCancellationRequested) console.warn("IntelliSense", method, error); }
    }
    return { valid, ask, path, root, model };
  }
  type Context = ReturnType<typeof context>;

  async function prepare(ctx: Context, edits: Edit[]) {
    if (!edits.length || !ctx.valid()) return;
    const groups = new Map<string, Edit[]>();
    for (const edit of edits) {
      if (!localPath(ctx.root, edit.path) || typeof edit.newText !== "string") return;
      if (!groups.has(edit.path)) groups.set(edit.path, []);
      groups.get(edit.path)!.push(edit);
    }
    const batch: (Edit & {version: string})[] = [];
    for (const [path, changes] of groups) {
      const version = await client.fileVersion(path);
      const text = await client.fileText(path);
      if (version === null || text === null || !ctx.valid() || await client.fileVersion(path) !== version) return;
      let end = -1;
      for (const change of changes.sort((a,b) => a.start - b.start)) {
        const { start, length } = change;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 ||
            start < end || length < 0 || start + length > text.length) return;
        end = start + length;
        batch.push({ ...change, version });
      }
    }
    return async () => {
      for (const [path] of groups) {
        if (await client.fileVersion(path) !== batch.find(edit => edit.path === path)!.version) return false;
      }
      return ctx.valid() && client.applyEdits(batch);
    };
  }

  type Target = { fileName: string; textSpan: ts.TextSpan };
  async function locations(ctx: Context, targets: Target[]) {
    const grouped = new Map<string, ts.TextSpan[]>();
    for (const hit of targets) {
      if (!localPath(ctx.root, hit.fileName)) continue;
      if (!grouped.has(hit.fileName)) grouped.set(hit.fileName, []);
      grouped.get(hit.fileName)!.push(hit.textSpan);
    }
    const result: languages.Location[] = [];
    const queue = grouped.entries();
    async function read() {
      while (ctx.valid()) {
        const next = queue.next();
        if (next.done) return;
        const [path, spans] = next.value;
        const uri = monaco.Uri.file(path);
        const model = api.getModel(uri);
        const text = model ? null : await client.fileText(path);
        if (!model && text === null) continue;
        const index = model ? null : lines(text!);
        for (const span of spans) {
          const pos = (offset: number) => model ? model.getPositionAt(offset) : index!.position(offset);
          const a = pos(span.start), b = pos(span.start + span.length);
          result.push({ uri, range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column) });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, grouped.size) }, read));
    return ctx.valid() ? result : [];
  }

  const K = lang.CompletionItemKind;
  const kinds: Record<string, languages.CompletionItemKind> = {
    method: K.Method, function: K.Function, class: K.Class, interface: K.Interface, property: K.Property,
    const: K.Constant, keyword: K.Keyword, module: K.Module, enum: K.Enum, type: K.TypeParameter, alias: K.Reference
  };
  const details = new WeakMap<languages.CompletionItem, { ctx: Context; entry: ts.CompletionEntry; offset: number }>();
  const fixId = "codlero.intellisense.fix";
  let close: (() => void) | undefined;
  const disposables = [
    lang.registerCompletionItemProvider(selector, {
      triggerCharacters: [".", "'", '"', "/", "@", "<", "#", " "],
      async provideCompletionItems(model, position, trigger, token) {
        const ctx = context(model, token), offset = model.getOffsetAt(position);
        const info = await ctx.ask<ts.CompletionInfo>("completion", { offset, triggerCharacter: trigger.triggerCharacter });
        if (!info) return;
        const word = model.getWordAtPosition(position);
        const fallback = new monaco.Range(position.lineNumber, word?.startColumn ?? position.column,
          position.lineNumber, word?.endColumn ?? position.column);
        const suggestions = info.entries.map(entry => {
          const span = entry.replacementSpan ?? info.optionalReplacementSpan;
          const item: languages.CompletionItem = {
            label: entry.source ? { label: entry.name, description: display(entry.sourceDisplay) || entry.source } : entry.name,
            kind: kinds[entry.kind] ?? K.Variable, sortText: entry.sortText, preselect: entry.isRecommended,
            insertText: entry.insertText ?? entry.name, filterText: entry.filterText,
            insertTextRules: entry.isSnippet ? lang.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range: span ? range(model, span) : fallback
          };
          details.set(item, { ctx, entry, offset });
          return item;
        });
        // A click can accept an unfocused suggestion before Monaco resolves it.
        // Prepare matching auto-imports while the original model version is valid.
        const prefix = word?.word?.slice(0, position.column - word.startColumn);
        if (prefix) {
          const imports = suggestions.filter(item => typeof item.label !== "string" &&
            item.label.label.startsWith(prefix)).slice(0, 8);
          await Promise.all(imports.map(item => this.resolveCompletionItem!(item, token)));
          if (!ctx.valid()) return;
        }
        return { suggestions, incomplete: info.isIncomplete };
      },
      async resolveCompletionItem(item, token) {
        const state = details.get(item);
        if (!state || item.additionalTextEdits) return item;
        const { ctx, offset, entry: { name, source, data } } = state;
        const info = await ctx.ask<ts.CompletionEntryDetails>("completionDetails", { offset, name, source, data }, token);
        if (!info) return item;
        item.detail = display(info.displayParts);
        item.documentation = docs(info);
        const action = info.codeActions?.find(a => !a.commands?.length && a.changes.every(c =>
          c.fileName === ctx.path && !c.isNewFile));
        if (action) item.additionalTextEdits = action.changes.flatMap(c => c.textChanges.map(change =>
          ({ range: range(ctx.model, change.span), text: change.newText })));
        return item;
      }
    }),
    lang.registerDocumentFormattingEditProvider(selector, {
      displayName: "Codlero TypeScript",
      async provideDocumentFormattingEdits(model, options, token) {
        const changes = await context(model, token).ask<ts.TextChange[]>("format", { options: {
          tabSize: options.tabSize, indentSize: options.tabSize,
          convertTabsToSpaces: options.insertSpaces, newLineCharacter: model.getEOL()
        } });
        return changes?.map(change => ({ range: range(model, change.span), text: change.newText }));
      }
    }),
    lang.registerHoverProvider(selector, {
      async provideHover(model, pos, token) {
        const info = await context(model, token).ask<ts.QuickInfo>("hover", { offset: model.getOffsetAt(pos) });
        if (info) return { range: range(model, info.textSpan), contents: [
          { value: "```typescript\n" + display(info.displayParts) + "\n```" }, docs(info)
        ] };
      }
    }),
    lang.registerDefinitionProvider(selector, {
      async provideDefinition(model, pos, token) {
        const ctx = context(model, token);
        const hits = await ctx.ask<Target[]>("definition", { offset: model.getOffsetAt(pos) });
        return hits && locations(ctx, hits);
      }
    }),
    lang.registerReferenceProvider(selector, {
      async provideReferences(model, pos, options, token) {
        const ctx = context(model, token);
        const groups = await ctx.ask<ts.ReferencedSymbol[]>("references", { offset: model.getOffsetAt(pos) });
        return groups && locations(ctx, groups.flatMap(g => g.references.filter(r => options.includeDeclaration || !r.isDefinition)));
      }
    }),
    api.registerEditorOpener({
      async openCodeEditor(view, uri, selection) {
        const path = uri.fsPath.replaceAll("\\", "/"), root = client.projectPath();
        if (uri.scheme !== "file" || !localPath(root, path) || view.getModel()?.uri.toString() === uri.toString()) return false;
        const text = await client.fileText(path);
        if (disposed || root !== client.projectPath() || text === null) return false;
        const pos = selection && ("lineNumber" in selection ? selection : { lineNumber: selection.startLineNumber, column: selection.startColumn });
        await client.openFile(path, pos ? lines(text).offset(pos) : 0);
        return true;
      }
    }),
    lang.registerSignatureHelpProvider(selector, {
      signatureHelpTriggerCharacters: ["(", ",", "<"],
      signatureHelpRetriggerCharacters: [")"],
      async provideSignatureHelp(model, pos, token) {
        const info = await context(model, token).ask<ts.SignatureHelpItems>("signatureHelp", { offset: model.getOffsetAt(pos) });
        if (!info) return;
        return { dispose() {}, value: {
          activeSignature: info.selectedItemIndex, activeParameter: info.argumentIndex,
          signatures: info.items.map(item => ({
            label: display(item.prefixDisplayParts) + item.parameters.map(p => display(p.displayParts))
              .join(display(item.separatorDisplayParts)) + display(item.suffixDisplayParts),
            documentation: docs(item), parameters: item.parameters.map(p => ({ label: display(p.displayParts), documentation: docs(p) }))
          }))
        } };
      }
    }),
    api.registerCommand(fixId, async (_accessor, apply: () => Promise<boolean>) => {
      if (!await apply()) throw new Error("Korrektur wegen geändertem Dateistand abgebrochen.");
    }),
    lang.registerCodeActionProvider(selector, {
      async provideCodeActions(model, _selection, options, token) {
        const ctx = context(model, token);
        const actions: languages.CodeAction[] = [];
        for (const marker of options.markers) {
          const code = Number(typeof marker.code === "object" ? marker.code.value : marker.code);
          if (!Number.isInteger(code)) continue;
          const start = model.getOffsetAt({ lineNumber: marker.startLineNumber, column: marker.startColumn });
          const end = model.getOffsetAt({ lineNumber: marker.endLineNumber, column: marker.endColumn });
          const fixes = await ctx.ask<ts.CodeFixAction[]>("codeFixes", { start, end, codes: [code] });
          for (const fix of fixes ?? []) {
            if (fix.commands?.length || fix.changes.some(c => c.isNewFile)) continue;
            const apply = await prepare(ctx, fix.changes.flatMap(c => c.textChanges.map(t =>
              ({ path: c.fileName, ...t.span, newText: t.newText }))));
            const title = fix.description;
            if (apply) actions.push({ title, kind: "quickfix", diagnostics: [marker],
              command: { id: fixId, title, arguments: [apply] } });
          }
        }
        if (ctx.valid()) return { actions, dispose() {} };
      }
    }, { providedCodeActionKinds: ["quickfix"] }),
    api.addEditorAction({
      id: "codlero.intellisense.rename", label: "Symbol umbenennen", keybindings: [monaco.KeyCode.F2],
      precondition: "editorTextFocus && !editorReadonly && (" + ids.map(id => "editorLangId == " + id).join(" || ") + ")",
      contextMenuGroupId: "1_modification",
      run(view) {
        const model = view.getModel(), pos = view.getPosition();
        if (!model || !pos) return;
        const word = model.getWordAtPosition(pos);
        if (!word) return;
        const ctx = context(model), offset = model.getOffsetAt(pos);
        close?.();
        close = picker(client, view, { name: word.word, async submit(newName) {
          if (!/^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u.test(newName)) return false;
          const edits = await ctx.ask<Edit[]>("rename", { offset, newName });
          if (!edits?.length) return false;
          const apply = await prepare(ctx, edits);
          return apply ? apply() : false;
        } });
      }
    }),
    api.addEditorAction({
      id: "codlero.intellisense.symbols", label: "Projektsymbol suchen",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyT], precondition: "editorTextFocus",
      run(view) {
        close?.();
        if (view.getModel()) close = picker(client, view);
      }
    })
  ];
  const registration = { dispose() {
    if (disposed) return;
    disposed = true;
    registrations.delete(api);
    close?.();
    disposables.splice(0).forEach(d => d.dispose());
  } };
  registrations.set(api, registration);
  return registration;
}
