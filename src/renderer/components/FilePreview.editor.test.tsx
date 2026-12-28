import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceFilesState } from "../hooks/useReviewState.js";
import { FilePreview } from "./FilePreview.js";

// The shared setup swaps the editor for a textarea. These cases are about what
// the real one does to the text it is given.
vi.unmock("@uiw/react-codemirror");

function fileState(
  path: string,
  content: string,
  editFile: (content: string) => void,
): WorkspaceFilesState {
  return {
    entries: [],
    listState: "ready",
    listError: null,
    refreshList: () => undefined,
    tabs: [],
    activeTabPath: path,
    selectedPath: path,
    rootPath: "/tmp/argmax-test-root",
    preview: { kind: "text", content, size: content.length, mtimeMs: 1000 },
    previewState: "ready",
    previewError: null,
    openFile: () => undefined,
    selectTab: () => undefined,
    closeTab: () => undefined,
    dirtyClosePrompt: null,
    saveDirtyTabAndClose: () => Promise.resolve(),
    discardDirtyTabAndClose: () => undefined,
    cancelDirtyTabClose: () => undefined,
    buffer: content,
    isDirty: false,
    diskMtimeMs: 1000,
    externalChange: false,
    saveState: "idle",
    saveError: null,
    canEdit: true,
    editFile,
    saveFile: () => Promise.resolve(),
    reloadFile: () => undefined,
    dismissExternalChange: () => undefined,
  };
}

function editorIn(container: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(container);
  if (!view) throw new Error("no editor mounted");
  return view;
}

describe("FilePreview source editor", () => {
  it.each([
    ["LF", "one\ntwo\n", "// one\ntwo\n"],
    ["CRLF", "one\r\ntwo\r\n", "// one\r\ntwo\r\n"],
    ["mixed", "one\r\ntwo\nthree\r\n", "// one\r\ntwo\nthree\r\n"],
  ])("keeps %s line endings when one line is edited", (_name, content, expected) => {
    const editFile = vi.fn<(content: string) => void>();
    const { container } = render(<FilePreview state={fileState("src/a.ts", content, editFile)} />);

    act(() => editorIn(container).dispatch({ changes: { from: 0, insert: "// " } }));

    expect(editFile.mock.lastCall?.[0]).toBe(expected);
  });

  it("does not undo the previous tab's file into the current one", () => {
    const editFile = vi.fn();
    const { container, rerender } = render(
      <FilePreview state={fileState("src/a.ts", "a\n", editFile)} />,
    );
    rerender(<FilePreview state={fileState("src/b.ts", "b\n", editFile)} />);

    act(() => {
      undo(editorIn(container));
    });

    expect(editorIn(container).state.doc.toString()).toBe("b\n");
    expect(editFile).not.toHaveBeenCalled();
  });
});
