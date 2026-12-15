export class EventEmitter {
  private _listeners: Array<(...args: any[]) => void> = [];

  event = (listener: (...args: any[]) => void) => {
    this._listeners.push(listener);
    return { dispose: () => this._listeners.splice(this._listeners.indexOf(listener), 1) };
  };

  fire(data: any) {
    for (const listener of this._listeners) {
      listener(data);
    }
  }

  dispose() {
    this._listeners = [];
  }
}

export class Disposable {
  constructor(private _callOnDispose: () => void) {}
  dispose() {
    this._callOnDispose();
  }
}

/**
 * Emitters behind the mock's events, and the editors and documents the
 * mock window and workspace report, for tests to drive.
 */
export const __test = {
  onDidChangeTextDocument: new EventEmitter(),
  onDidCloseTextDocument: new EventEmitter(),
  onDidChangeVisibleTextEditors: new EventEmitter(),
  visibleTextEditors: [] as any[],
  textDocuments: [] as any[],
  activeTextEditor: undefined as any,
  reset() {
    this.onDidChangeTextDocument = new EventEmitter();
    this.onDidCloseTextDocument = new EventEmitter();
    this.onDidChangeVisibleTextEditors = new EventEmitter();
    this.visibleTextEditors = [];
    this.textDocuments = [];
    this.activeTextEditor = undefined;
  },
};

export const workspace = {
  getConfiguration: (_section?: string) => ({
    get: <T>(key: string, defaultValue: T): T => defaultValue,
  }),
  onDidChangeConfiguration: () => ({ dispose: () => {} }),
  onDidChangeTextDocument: (listener: (...args: any[]) => void) =>
    __test.onDidChangeTextDocument.event(listener),
  onDidCloseTextDocument: (listener: (...args: any[]) => void) =>
    __test.onDidCloseTextDocument.event(listener),
  get textDocuments() {
    return __test.textDocuments;
  },
  openTextDocument: (uri: any) =>
    Promise.resolve(
      __test.textDocuments.find((d) => d.uri?.toString() === uri?.toString()) ?? { uri }
    ),
};

let decorationTypeCount = 0;

export const window = {
  get visibleTextEditors() {
    return __test.visibleTextEditors;
  },
  get activeTextEditor() {
    return __test.activeTextEditor;
  },
  onDidChangeVisibleTextEditors: (listener: (...args: any[]) => void) =>
    __test.onDidChangeVisibleTextEditors.event(listener),
  createTextEditorDecorationType: (options: any) => ({
    key: `decoration-${++decorationTypeCount}`,
    options,
    dispose: () => {},
  }),
  showTextDocument: (document: any, _options?: any) => Promise.resolve({ document }),
  registerWebviewViewProvider: (..._args: any[]) => ({ dispose: () => {} }),
  createStatusBarItem: (..._args: any[]) => ({
    text: "",
    tooltip: undefined as any,
    command: undefined as any,
    show: () => {},
    hide: () => {},
    dispose: () => {},
  }),
  showErrorMessage: (..._args: any[]) => Promise.resolve(undefined),
  showWarningMessage: (..._args: any[]) => Promise.resolve(undefined),
  showInformationMessage: (..._args: any[]) => Promise.resolve(undefined),
  createOutputChannel: (_name: string) => ({
    appendLine: () => {},
    append: () => {},
    show: () => {},
    clear: () => {},
    dispose: () => {},
  }),
};

export const commands = {
  executeCommand: (..._args: any[]) => Promise.resolve(),
  registerCommand: (_command: string, _callback: (...args: any[]) => any) => ({
    dispose: () => {},
  }),
};

export const languages = {
  registerCompletionItemProvider: () => ({ dispose: () => {} }),
  registerHoverProvider: () => ({ dispose: () => {} }),
  createDiagnosticCollection: () => ({
    set: () => {},
    delete: () => {},
    clear: () => {},
    dispose: () => {},
  }),
};

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export const StatusBarItem = {};

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export class Position {
  constructor(public line: number, public character: number) {}
}

export class Range {
  public startLine: number;
  public startCharacter: number;
  public endLine: number;
  public endCharacter: number;

  constructor(
    a: number | Position,
    b: number | Position,
    c?: number,
    d?: number
  ) {
    if (typeof a === "number") {
      this.startLine = a;
      this.startCharacter = b as number;
      this.endLine = c as number;
      this.endCharacter = d as number;
    } else {
      const end = b as Position;
      this.startLine = a.line;
      this.startCharacter = a.character;
      this.endLine = end.line;
      this.endCharacter = end.character;
    }
  }

  get start(): Position {
    return new Position(this.startLine, this.startCharacter);
  }

  get end(): Position {
    return new Position(this.endLine, this.endCharacter);
  }
}

export class ThemeColor {
  constructor(public id: string) {}
}

export enum DecorationRangeBehavior {
  OpenOpen = 0,
  ClosedClosed = 1,
  OpenClosed = 2,
  ClosedOpen = 3,
}

export enum OverviewRulerLane {
  Left = 1,
  Center = 2,
  Right = 4,
  Full = 7,
}

export class Diagnostic {
  constructor(
    public range: Range,
    public message: string,
    public severity?: DiagnosticSeverity
  ) {}
}

export class Uri {
  static file(path: string) {
    return {
      fsPath: path,
      scheme: "file",
      path,
      toString: () => `file://${path}`,
    };
  }

  static parse(value: string) {
    const scheme = value.slice(0, value.indexOf(":"));
    const path = value.slice(scheme.length + 1);
    return { fsPath: path, scheme, path, toString: () => value };
  }

  static joinPath(base: { path: string }, ...segments: string[]) {
    return Uri.file([base.path, ...segments].join("/"));
  }
}

export class CompletionItem {
  constructor(public label: string, public kind?: number) {}
  detail?: string;
  documentation?: any;
  insertText?: string;
}

export enum CompletionItemKind {
  Text = 0,
  Method = 1,
  Function = 2,
  Constructor = 3,
  Field = 4,
  Variable = 5,
  Class = 6,
  Interface = 7,
  Module = 8,
  Property = 9,
  Unit = 10,
  Value = 11,
  Enum = 12,
  Keyword = 13,
  Snippet = 14,
  Color = 15,
  File = 16,
  Reference = 17,
  Folder = 18,
  EnumMember = 19,
  Constant = 20,
}

export class Hover {
  constructor(public contents: any) {}
}

export class MarkdownString {
  value: string;
  isTrusted?: boolean;
  constructor(value?: string) {
    this.value = value || "";
  }
  appendMarkdown(value: string) {
    this.value += value;
    return this;
  }
  appendCodeblock(code: string, language?: string) {
    this.value += `\n\`\`\`${language || ""}\n${code}\n\`\`\`\n`;
    return this;
  }
}
