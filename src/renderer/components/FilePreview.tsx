import { css } from "@codemirror/lang-css";
import { go } from "@codemirror/lang-go";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { search } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import {
  Decoration,
  EditorView,
  keymap,
  MatchDecorator,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { EditorState, type Extension } from "@codemirror/state";
import CodeMirror from "@uiw/react-codemirror";
import { ChevronRight, Code, Eye, FileText, Image as ImageIcon, RotateCcw } from "lucide-react";
import {
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type JSX,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import type { WorkspaceFilesState } from "../hooks/useReviewState.js";
import { ImageFilePreview } from "./ImageFilePreview.js";
import { LinesSkeleton } from "./LinesSkeleton.js";
import { MarkdownTable } from "./MarkdownTable.js";
import { importChunk } from "../lib/importChunk.js";
import { isMermaidFenceClass } from "../lib/mermaidFence.js";
import { resolveMarkdownImageSrc } from "../lib/markdownImageSrc.js";
import { WebLink } from "./WebLink.js";
import { normalizeMathDelimiters } from "../lib/normalizeMathDelimiters.js";

const MermaidDiagram = lazy(() =>
  importChunk(
    async () => ({ default: (await import("./MermaidDiagram.js")).MermaidDiagram }),
    "mermaid",
  ),
);

function isMarkdownPath(path: string | null): boolean {
  if (!path) return false;
  const ext = path.split(".").pop()?.toLowerCase();
  return ext === "md" || ext === "markdown";
}

/** Extensions the image preview can show. Mirrors `is_whitelisted_image` in
 *  `src-tauri/src/workspace_assets/protocol.rs` — that handler refuses anything
 *  else, so a wider list here would only ever paint a broken image. SVG is not
 *  in it because an SVG reads back as text: it gets the same rendered/source
 *  toggle markdown does, rather than replacing the editor. */
const RASTER_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "ico",
]);

function isRasterImagePath(path: string | null): boolean {
  if (!path) return false;
  return RASTER_IMAGE_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

function isSvgPath(path: string | null): boolean {
  return path !== null && path.split(".").pop()?.toLowerCase() === "svg";
}

/** Absolute on-disk path for a file the panel has open, or null when the
 *  source root is unknown (the mobile bridge, which can't serve asset URLs). */
function absoluteFilePath(rootPath: string | null, relativePath: string | null): string | null {
  if (!rootPath || !relativePath) return null;
  return `${rootPath.replace(/\/+$/, "")}/${relativePath}`;
}

/**
 * CodeMirror language extensions keyed by file extension. We pull a small
 * lane of common languages by default — adding more is a one-line entry.
 * Files we don't recognise still render in CodeMirror as plain text with
 * line numbers + standard editing affordances; we just skip syntax tokens.
 */
function editorLanguageFor(path: string | null): Extension[] {
  if (!path) return [];
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return [javascript({ jsx: true })];
    case "ts":
    case "tsx":
      return [javascript({ jsx: true, typescript: true })];
    case "css":
    case "scss":
    case "less":
      return [css()];
    case "html":
    case "htm":
      return [html()];
    case "json":
    case "json5":
      return [json()];
    case "md":
    case "markdown":
      return [markdown()];
    case "py":
      return [python()];
    case "go":
      return [go()];
    case "rs":
      return [rust()];
    case "sh":
    case "bash":
    case "zsh":
      return [StreamLanguage.define(shell)];
    case "toml":
      return [StreamLanguage.define(toml)];
    case "sql":
      return [sql()];
    case "yaml":
    case "yml":
      return [yaml()];
    default:
      return [];
  }
}

/** Where the caret sits in the open editor, 1-based, for the status bar. */
export interface EditorCursor {
  line: number;
  column: number;
}

/** The shortcuts the blank preview advertises. Each one is live in Files mode:
 *  ⌘P/⌘⇧F open the command palette (see RENDERER_ONLY_KEYBINDINGS), ⌘S and ⌘W
 *  are handled by the review panel's own key handler. */
const BLANK_SHORTCUTS: ReadonlyArray<{ keys: string[]; label: string }> = [
  { keys: ["⌘", "P"], label: "Find a file" },
  { keys: ["⌘", "⇧", "F"], label: "Search file contents" },
  { keys: ["⌘", "S"], label: "Save changes" },
  { keys: ["⌘", "W"], label: "Close file" },
];

export function FilePreview({
  state,
  onCursorChange,
}: {
  state: WorkspaceFilesState;
  /** Reports the caret position up to the panel status bar. Null when no
   *  editor is mounted (blank preview, rendered markdown, unmount). */
  onCursorChange?: (cursor: EditorCursor | null) => void;
}): JSX.Element {
  const markdownFile = isMarkdownPath(state.selectedPath);
  // Absolute path for the asset protocol.
  const assetPath = absoluteFilePath(state.rootPath, state.selectedPath);
  const rasterImageFile = assetPath !== null && isRasterImagePath(state.selectedPath);
  const svgFile = assetPath !== null && isSvgPath(state.selectedPath);
  // Per-file render mode. Default to rendered for markdown and SVG; every
  // other text file only shows source, so the state is inert there.
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  useEffect(() => {
    setMode("rendered");
  }, [state.selectedPath]);

  if (!state.selectedPath) {
    return (
      <div className="file-preview-blank" aria-label="No file selected">
        <div className="file-preview-blank-inner">
          <FileText
            className="file-preview-blank-mark"
            size={40}
            strokeWidth={1}
            aria-hidden="true"
          />
          <p className="file-preview-blank-title">Select a file to preview</p>
          <dl className="file-preview-blank-keys">
            {BLANK_SHORTCUTS.map((shortcut) => (
              <div className="file-preview-blank-key" key={shortcut.label}>
                <dt>{shortcut.label}</dt>
                <dd>
                  {shortcut.keys.map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    );
  }
  if (state.previewState === "loading") {
    return <LinesSkeleton rows={18} label="Loading file" className="review-file-skeleton" />;
  }
  if (state.previewState === "error") {
    return <p className="review-empty review-error">{state.previewError}</p>;
  }
  const preview = state.preview;
  if (!preview) {
    return <p className="review-empty">Argmax can't preview this kind of file.</p>;
  }
  const showRendered = (markdownFile || svgFile) && mode === "rendered";
  // A raster image never has a text side to fall back to, so it replaces the
  // editor outright; an SVG is text and only becomes a picture when rendered.
  const showImage =
    (rasterImageFile && preview.kind === "skipped" && preview.reason !== "not-a-file") ||
    (svgFile && showRendered);

  if (preview.kind === "skipped" && !showImage) {
    const message =
      preview.reason === "binary"
        ? "Binary file — not previewable."
        : preview.reason === "too-large"
          ? "File too large to preview."
          : "Not a regular file.";
    return <p className="review-empty">{message}</p>;
  }

  const buffer = preview.kind === "text" ? (state.buffer ?? preview.content) : "";
  const dirtyMarker = state.isDirty ? "•" : "";
  // Only the two file kinds with both a source and a picture get a toggle.
  const toggleLabel = svgFile
    ? showRendered
      ? "View SVG source"
      : "Render SVG image"
    : markdownFile
      ? showRendered
        ? "View markdown source"
        : "Render markdown preview"
      : null;

  return (
    <div
      className="file-preview"
      data-mode={showImage ? "image" : showRendered ? "rendered" : "source"}
      aria-label={`Preview of ${state.selectedPath}`}
    >
      <div className="file-preview-heading">
        <strong aria-label={state.selectedPath} title={state.selectedPath}>
          {state.selectedPath
            .split("/")
            .filter(Boolean)
            .map((segment, index, segments) => (
              <Fragment key={`${index}-${segment}`}>
                {index > 0 ? (
                  <ChevronRight size={11} className="file-preview-path-sep" aria-hidden="true" />
                ) : null}
                <span
                  className={
                    index === segments.length - 1
                      ? "file-preview-path-leaf"
                      : "file-preview-path-dir"
                  }
                >
                  {segment}
                </span>
              </Fragment>
            ))}
          {dirtyMarker ? (
            <span
              className="file-preview-dirty"
              aria-label="Unsaved changes"
              title="Unsaved changes"
            >
              {" "}
              {dirtyMarker}
            </span>
          ) : null}
        </strong>
        <div className="file-preview-heading-meta">
          {toggleLabel ? (
            <button
              type="button"
              className="small-icon"
              aria-pressed={mode === "source"}
              aria-label={toggleLabel}
              title={toggleLabel}
              onClick={() => setMode((m) => (m === "rendered" ? "source" : "rendered"))}
            >
              {showRendered ? (
                <Code size={14} />
              ) : svgFile ? (
                <ImageIcon size={14} />
              ) : (
                <Eye size={14} />
              )}
            </button>
          ) : null}
        </div>
      </div>
      {state.externalChange ? (
        <StaleBanner
          isDirty={state.isDirty}
          onReload={state.reloadFile}
          onKeepMine={state.dismissExternalChange}
        />
      ) : null}
      {showImage && assetPath ? (
        <ImageFilePreview
          absolutePath={assetPath}
          label={state.selectedPath}
          sizeBytes={preview.size ?? null}
        />
      ) : showRendered ? (
        <div className="file-preview-markdown markdown">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
            components={{
              a: ({ href, title, children }) =>
                href && (/^https?:/i.test(href) || href.startsWith("//")) ? (
                  <WebLink href={href.startsWith("//") ? `https:${href}` : href} title={title}>
                    {children}
                  </WebLink>
                ) : (
                  <a href={href} title={title}>
                    {children}
                  </a>
                ),
              table: ({ children }) => <MarkdownTable>{children}</MarkdownTable>,
              // A mermaid fence is a figure; lift it out of the <pre> that wraps code.
              pre: ({ node, children, ...rest }) => {
                const first = node?.children[0];
                const classes =
                  first?.type === "element" && Array.isArray(first.properties.className)
                    ? first.properties.className.join(" ")
                    : undefined;
                return isMermaidFenceClass(classes) ? (
                  <>{children}</>
                ) : (
                  <pre {...rest} data-testid="markdown-code-block">
                    {children}
                  </pre>
                );
              },
              code: ({ className, children, ...rest }) => {
                if (!isMermaidFenceClass(className)) {
                  return (
                    <code className={className} {...rest}>
                      {children}
                    </code>
                  );
                }
                const source = (typeof children === "string" ? children : "").replace(/\n$/, "");
                return (
                  <Suspense fallback={<p role="status">Drawing diagram</p>}>
                    <MermaidDiagram source={source} />
                  </Suspense>
                );
              },
              img: ({ src, alt, ...rest }) => {
                const resolved = resolveMarkdownImageSrc(
                  typeof src === "string" ? src : undefined,
                  state.rootPath,
                  state.selectedPath,
                );
                if (!resolved) {
                  return <span className="file-preview-broken-image">{alt ?? "image"}</span>;
                }
                return <img src={resolved} alt={alt ?? ""} {...rest} />;
              },
            }}
          >
            {normalizeMathDelimiters(buffer)}
          </ReactMarkdown>
        </div>
      ) : (
        // Keyed by file: one shared editor kept one undo history, so undo after
        // switching tabs wrote the previous file's text into this one.
        <SourceEditor
          key={`${state.rootPath}:${state.selectedPath}`}
          path={state.selectedPath}
          lineEnding={lineEndingOf(preview.kind === "text" ? preview.content : "")}
          value={buffer}
          onChange={state.editFile}
          onSave={state.saveFile}
          onCursorChange={onCursorChange}
          saving={state.saveState === "saving"}
          editable={state.canEdit}
        />
      )}
    </div>
  );
}

function StaleBanner({
  isDirty,
  onReload,
  onKeepMine,
}: {
  isDirty: boolean;
  onReload: () => void;
  onKeepMine: () => void;
}): JSX.Element {
  // When the buffer isn't dirty, there's nothing to lose by reloading — but we
  // still surface the banner so the user notices the external edit instead of
  // having content silently shift under them.
  const headline = isDirty
    ? "This file changed on disk while you were editing."
    : "This file changed on disk.";
  return (
    <div className="file-preview-stale" role="alert" aria-label="File changed on disk">
      <span className="file-preview-stale-text">{headline}</span>
      <div className="file-preview-stale-actions">
        <button
          type="button"
          className="small-icon"
          onClick={onReload}
          aria-label="Reload from disk"
          title="Reload from disk"
        >
          <RotateCcw size={12} />
        </button>
        {isDirty ? (
          <button
            type="button"
            className="file-preview-stale-secondary"
            onClick={onKeepMine}
            aria-label="Keep my edits and overwrite on save"
          >
            Keep my edits
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Editor chrome theme — colors read from the same token palette as the rest of
 * the app, so flipping the page theme (light ↔ dark) reflows the editor with
 * no per-theme branch. The `dark` flag is omitted intentionally; CodeMirror
 * derives selection/cursor luminance from `.cm-content`'s computed color.
 */
const editorTheme = EditorView.theme({
  "&": {
    fontSize: "var(--text-sm)",
    backgroundColor: "transparent",
    height: "100%",
    color: "var(--text)",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-code)",
    lineHeight: "1.65",
  },
  ".cm-content": {
    caretColor: "var(--text)",
    color: "var(--text)",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    border: "none",
    color: "var(--muted)",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--muted-strong)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    background: "var(--selection-bg) !important",
  },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in oklab, var(--amber) 34%, transparent)",
    outline: "1px solid color-mix(in oklab, var(--amber) 48%, transparent)",
  },
  ".cm-searchMatch-selected": {
    backgroundColor: "color-mix(in oklab, var(--accent) 36%, transparent)",
    outline: "1px solid color-mix(in oklab, var(--accent) 58%, transparent)",
  },
  ".cm-codex-definition": {
    color: "var(--syntax-definition)",
  },
  ".cm-codex-type": {
    color: "var(--syntax-type)",
  },
  ".cm-codex-constant": {
    color: "var(--syntax-constant)",
  },
  ".cm-codex-variable": {
    color: "var(--syntax-variable)",
  },
  ".cm-codex-keyword": {
    color: "var(--syntax-keyword)",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

/**
 * Codex-like syntax palette wired to theme tokens: red imports/flow, violet
 * definitions and calls, green strings, blue builtins/types, orange constants
 * and self-like bindings.
 */
const editorHighlightStyle = HighlightStyle.define([
  {
    tag: [t.moduleKeyword, t.controlKeyword, t.operatorKeyword, t.keyword],
    color: "var(--syntax-keyword)",
  },
  {
    tag: [
      t.definitionKeyword,
      t.definition(t.name),
      t.definition(t.variableName),
      t.function(t.variableName),
    ],
    color: "var(--syntax-definition)",
  },
  { tag: [t.className, t.labelName, t.annotation], color: "var(--syntax-definition)" },
  {
    tag: [t.typeName, t.standard(t.name), t.standard(t.variableName)],
    color: "var(--syntax-type)",
  },
  {
    tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom, t.unit],
    color: "var(--syntax-type)",
  },
  {
    tag: [t.self, t.constant(t.name), t.constant(t.variableName)],
    color: "var(--syntax-variable)",
  },
  { tag: [t.color, t.changed, t.modifier, t.macroName], color: "var(--syntax-constant)" },
  { tag: [t.attributeName, t.special(t.variableName)], color: "var(--syntax-constant)" },
  { tag: [t.attributeValue, t.string, t.docString, t.character], color: "var(--syntax-string)" },
  { tag: [t.url, t.escape, t.regexp, t.link], color: "var(--syntax-type)" },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: "var(--syntax-comment)",
    fontStyle: "italic",
  },
  { tag: [t.meta, t.processingInstruction], color: "var(--syntax-comment)" },
  { tag: [t.name, t.variableName, t.deleted, t.propertyName, t.namespace], color: "var(--text)" },
  { tag: [t.operator, t.punctuation, t.separator, t.derefOperator], color: "var(--muted-strong)" },
  { tag: t.tagName, color: "var(--syntax-keyword)" },
  { tag: t.heading, fontWeight: "calc(600 + var(--font-weight-offset))", color: "var(--text)" },
  { tag: t.invalid, color: "var(--syntax-keyword)" },
  { tag: t.strong, fontWeight: "calc(600 + var(--font-weight-offset))" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
]);

const editorSyntaxHighlighting = syntaxHighlighting(editorHighlightStyle);

const pythonDefinitionDecoration = Decoration.mark({ class: "cm-codex-definition" });
const pythonKeywordDecoration = Decoration.mark({ class: "cm-codex-keyword" });
const pythonTypeDecoration = Decoration.mark({ class: "cm-codex-type" });
const pythonConstantDecoration = Decoration.mark({ class: "cm-codex-constant" });
const pythonVariableDecoration = Decoration.mark({ class: "cm-codex-variable" });
const pythonSemanticPattern =
  /@[A-Za-z_]\w*|\b[A-Z][A-Z0-9_]{2,}\b|\b(?:from|str|int|bool|dict|list|tuple|set|float|bytes|object|type|None|True|False|self)\b/g;

function isInsideStringOrComment(view: EditorView, from: number): boolean {
  for (
    let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(from, 1);
    node;
    node = node.parent
  ) {
    if (/String|Comment/.test(node.name)) return true;
  }
  return false;
}

const pythonSemanticDecorator = new MatchDecorator({
  regexp: pythonSemanticPattern,
  decorate(add, from, to, match, view) {
    if (isInsideStringOrComment(view, from)) return;
    const token = match[0];
    if (token.startsWith("@")) {
      add(from + 1, to, pythonDefinitionDecoration);
    } else if (token === "from") {
      add(from, to, pythonKeywordDecoration);
    } else if (token === "self") {
      add(from, to, pythonVariableDecoration);
    } else if (/^[A-Z][A-Z0-9_]{2,}$/.test(token)) {
      add(from, to, pythonConstantDecoration);
    } else {
      add(from, to, pythonTypeDecoration);
    }
  },
  boundary: /[^@\w]/,
});

const pythonSemanticHighlighting = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = pythonSemanticDecorator.createDeco(view);
    }

    update(update: ViewUpdate): void {
      this.decorations = pythonSemanticDecorator.updateDeco(update, this.decorations);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  },
);

function semanticHighlightingFor(path: string): Extension[] {
  return path.endsWith(".py") ? [pythonSemanticHighlighting] : [];
}

type LineEnding = "lf" | "crlf" | "mixed";

function lineEndingOf(content: string): LineEnding {
  if (!content.includes("\r")) return "lf";
  return /\r(?!\n)|(?<!\r)\n/.test(content) ? "mixed" : "crlf";
}

function SourceEditor({
  path,
  lineEnding,
  value,
  onChange,
  onSave,
  onCursorChange,
  saving,
  editable,
}: {
  path: string;
  /** How the file on disk ends its lines. CodeMirror reads every ending as a
   * line break and writes them all back as LF, so saving a one-line edit
   * would otherwise rewrite the whole file. */
  lineEnding: LineEnding;
  value: string;
  onChange: (next: string) => void;
  onSave: () => Promise<void>;
  onCursorChange?: (cursor: EditorCursor | null) => void;
  saving: boolean;
  editable: boolean;
}): JSX.Element {
  const handleSave = useCallback((): boolean => {
    void onSave();
    // CodeMirror's keymap expects the command to return `true` when handled so
    // the keystroke doesn't fall through to the browser (which would otherwise
    // pop the Save Page dialog).
    return true;
  }, [onSave]);

  const handleChange = useCallback(
    (next: string) => onChange(lineEnding === "crlf" ? next.replaceAll("\n", "\r\n") : next),
    [onChange, lineEnding],
  );

  // Reports Ln/Col to the panel status bar. Gated on selection/doc changes so a
  // pure scroll or focus ping doesn't re-render the panel.
  const cursorReporter = useMemo<Extension>(
    () =>
      EditorView.updateListener.of((update) => {
        if (!onCursorChange) return;
        if (!update.selectionSet && !update.docChanged) return;
        const head = update.state.selection.main.head;
        const line = update.state.doc.lineAt(head);
        onCursorChange({ line: line.number, column: head - line.from + 1 });
      }),
    [onCursorChange],
  );

  // Leaving the editor (file closed, markdown flipped to rendered) clears the
  // stale position rather than leaving the last file's caret on screen.
  useEffect(() => () => onCursorChange?.(null), [onCursorChange]);

  const extensions = useMemo<Extension[]>(
    () => [
      ...editorLanguageFor(path),
      ...semanticHighlightingFor(path),
      ...(editable ? [keymap.of([{ key: "Mod-s", preventDefault: true, run: handleSave }])] : []),
      search({ top: true }),
      editorTheme,
      editorSyntaxHighlighting,
      cursorReporter,
      EditorView.lineWrapping,
      // Only LF breaks a line here, which leaves each CR in the text as it was.
      ...(lineEnding === "mixed" ? [EditorState.lineSeparator.of("\n")] : []),
    ],
    [path, handleSave, editable, cursorReporter, lineEnding],
  );

  return (
    <div className="file-preview-editor" data-saving={saving ? "true" : "false"}>
      <CodeMirror
        value={lineEnding === "crlf" ? value.replaceAll("\r\n", "\n") : value}
        onChange={handleChange}
        editable={editable}
        readOnly={!editable}
        extensions={extensions}
        basicSetup={{
          lineNumbers: true,
          foldGutter: false,
          highlightActiveLine: false,
          highlightSelectionMatches: false,
          syntaxHighlighting: false,
          autocompletion: false,
        }}
        aria-label={`Editor for ${path}`}
      />
    </div>
  );
}
