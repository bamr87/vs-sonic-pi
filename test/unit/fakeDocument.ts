import { Range, Position, Uri } from "../__mocks__/vscode";

/**
 * A small stand-in for vscode.TextDocument: enough of it for the run
 * registry and run effects (text, lines, ranges, version).
 */
export function fakeDocument(path: string, text: string, languageId = "sonicpi") {
  let lines = text.split("\n");
  const offsetOf = (p: Position) => {
    let offset = 0;
    for (let i = 0; i < p.line && i < lines.length; i++) offset += lines[i].length + 1;
    return offset + Math.min(p.character, lines[p.line]?.length ?? 0);
  };
  const doc = {
    uri: Uri.file(path),
    languageId,
    version: 1,
    get lineCount() {
      return lines.length;
    },
    getText(range?: Range) {
      const all = lines.join("\n");
      if (!range) return all;
      return all.slice(offsetOf(range.start), offsetOf(range.end));
    },
    lineAt(line: number) {
      const t = lines[line];
      return {
        text: t,
        range: new Range(line, 0, line, t.length),
        isEmptyOrWhitespace: t.trim() === "",
        firstNonWhitespaceCharacterIndex: t.search(/\S|$/),
      };
    },
    /** Replace the text, as an edit would (bumps the version). */
    setText(next: string) {
      lines = next.split("\n");
      doc.version++;
    },
  };
  return doc;
}

/** A stand-in for vscode.TextEditor that records its decorations. */
export function fakeEditor(document: ReturnType<typeof fakeDocument>) {
  const decorations = new Map<string, any[]>();
  return {
    document,
    decorations,
    setDecorations(type: { key: string }, ranges: any[]) {
      decorations.set(type.key, ranges);
    },
    /** The decorations last set for the type whose options contain `match`. */
    of(types: Array<{ key: string; options: any }>, predicate: (options: any) => boolean) {
      const type = types.find((t) => predicate(t.options));
      return type ? decorations.get(type.key) ?? [] : [];
    },
  };
}

/** A content change event for `document`, as VS Code would send it. */
export function changeEvent(
  document: { uri: unknown; languageId: string },
  startLine: number,
  startCharacter: number,
  endLine: number,
  endCharacter: number,
  text: string
) {
  return {
    document,
    contentChanges: [
      { range: new Range(startLine, startCharacter, endLine, endCharacter), text },
    ],
  };
}
