import {createEditorEngine, type EditorEngine} from "./editor-engine";
import type {Position, ProjectState} from "./editor-state";

type Model = import("monaco-editor").editor.ITextModel;

export class Pane {
  node = document.createElement("section");
  private host = document.createElement("div");
  private empty = document.createElement("div");
  private listeners: {dispose():void}[] = [];
  private loading?:Promise<EditorEngine>;
  private disposed = false;
  engine?:EditorEngine;
  model?:Model;

  constructor(index:number, focus:()=>void, cursor:()=>void, scroll:()=>void) {
    this.node.className = "ed-pane";
    this.node.setAttribute("aria-label","Ansicht " + (index + 1));
    this.host.className = "ed-host";
    this.empty.className = "ed-empty";
    this.node.append(this.host,this.empty);
    this.node.onpointerdown = focus;
    this.ready = () => this.loading ??= createEditorEngine(this.host).then(engine => {
      if (this.disposed) {
        engine.dispose();
        throw new Error("Editor geschlossen");
      }
      this.engine = engine;
      this.listeners.push(engine.editor.onDidFocusEditorText(focus),
        engine.editor.onDidChangeCursorPosition(cursor), engine.editor.onDidScrollChange(scroll));
      return engine;
    }).catch(error => {
      this.loading = undefined;
      throw error;
    });
  }
  ready:()=>Promise<EditorEngine>;

  capture():Position|undefined {
    const engine = this.engine;
    const pos = engine?.editor.getPosition();
    if (!engine || !pos || !this.model) return;
    return {line:pos.lineNumber,column:pos.column,top:engine.editor.getScrollTop(),
      left:engine.editor.getScrollLeft(),view:engine.saveViewState()};
  }

  show(model?:Model, pos?:Position, message = "") {
    this.empty.textContent = message;
    this.empty.hidden = !!model;
    this.host.style.visibility = model ? "visible" : "hidden";
    if (model === this.model) return;
    this.model = model;
    this.engine?.showModel(model ?? null,pos?.view);
    if (model && pos && !pos.view && this.engine) {
      this.engine.editor.setPosition({lineNumber:pos.line,column:pos.column});
      this.engine.editor.setScrollPosition({scrollLeft:pos.left,scrollTop:pos.top});
    }
  }

  dispose() {
    this.disposed = true;
    this.listeners.forEach(listener => listener.dispose());
    this.show();
    this.engine?.dispose();
  }
}

export function splitter(container:HTMLElement, state:()=>ProjectState, changed:()=>void) {
  const grip = document.createElement("div");
  grip.className = "ed-grip";
  grip.tabIndex = 0;
  grip.setAttribute("role","separator");
  grip.setAttribute("aria-label","Ansichtsgröße");
  grip.setAttribute("aria-valuemin","15");
  grip.setAttribute("aria-valuemax","85");
  function resize(value:number) {
    state().ratio = Math.max(15,Math.min(85,Math.round(value)));
    changed();
  }
  grip.onpointerdown = event => grip.setPointerCapture(event.pointerId);
  grip.onpointermove = event => {
    if (!grip.hasPointerCapture(event.pointerId)) return;
    const rect = container.getBoundingClientRect();
    resize(100 * (state().direction === "vertical"
      ? (event.clientX - rect.left)/rect.width : (event.clientY - rect.top)/rect.height));
  };
  grip.onkeydown = event => {
    if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    resize(state().ratio + (["ArrowLeft","ArrowUp"].includes(event.key) ? -5 : 5));
  };
  grip.ondblclick = () => resize(50);
  return grip;
}
