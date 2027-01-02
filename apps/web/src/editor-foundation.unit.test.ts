// @vitest-environment jsdom
import { Editor, JSONContent } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extensions } from "@usesend/email-editor/src/extensions";
import { readDraft, serializeDraft } from "@usesend/email-editor/src/draft";
import { startImageUpload } from "@usesend/email-editor/src/extensions/ImageExtension";
import {
  selectedBlocks,
  dropBlocks,
} from "@usesend/email-editor/src/extensions/dragHandle";
import { getSlashCommandSuggestions } from "@usesend/email-editor/src/extensions/SlashCommand";
import { getVariableSuggestions } from "@usesend/email-editor/src/nodes/variable";
import { imageSize } from "@usesend/email-editor/src/nodes/image-resize";

let editor: Editor;
const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
beforeEach(() => {
  const element = document.createElement("div");
  document.body.append(element);
  editor = new Editor({
    element,
    extensions: extensions({}),
    content: "<p>A</p><p>B</p><p>C</p>",
  });
});
afterEach(() => {
  if (!editor.isDestroyed) editor.destroy();
  document.body.replaceChildren();
});

describe("editor interchange", () => {
  it("registers one heading and code block and disables new task shortcuts and input rules", () => {
    const names = editor.extensionManager.extensions.map((e) => e.name);
    for (const name of ["heading", "codeBlock"])
      expect(names.filter((n) => n === name)).toHaveLength(1);
    editor.commands.keyboardShortcut("Mod-Shift-9");
    expect(editor.isActive("taskList")).toBe(false);
    editor.commands.setContent("<p>[x]</p>");
    editor.view.someProp("handleTextInput", (fn) =>
      fn(editor.view, 4, 4, " ", () => editor.state.tr),
    );
    expect(editor.isActive("taskList")).toBe(false);
    editor.commands.setContent(
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li></ul>',
    );
    const saved = editor.getJSON();
    editor.commands.setContent(saved);
    expect(editor.getJSON().content?.[0]?.content?.[0]?.attrs?.checked).toBe(
      true,
    );
  });

  it.each(["", "Friend & guest", null])(
    "round trips linked variables with fallback %j",
    (fallback) => {
      editor.commands.setContent({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "variable",
                attrs: { id: "email", name: "Email", fallback },
                marks: [
                  { type: "link", attrs: { href: "https://example.com" } },
                ],
              },
            ],
          },
        ],
      });
      const html = editor.getHTML();
      expect(html).toContain('data-type="variable"');
      expect(html).toContain("{{email");
      editor.commands.setContent(html);
      expect(editor.getJSON().content?.[0]?.content?.[0]).toMatchObject({
        type: "variable",
        attrs: { id: "email", name: "Email", fallback },
        marks: [{ type: "link", attrs: { href: "https://example.com" } }],
      });
    },
  );

  it("recovers only unambiguous old chips", () => {
    editor.commands.setContent(
      '<p><span data-id="a" data-name="a"></span><span data-id="a" data-name="b">text</span></p>',
    );
    expect(editor.getJSON().content?.[0]?.content).toMatchObject([
      { type: "variable" },
      { type: "text", text: "text" },
    ]);
  });

  it("retains split siblings, inline and wrapped footers without changing the wire name", async () => {
    const doc = {
      type: "doc",
      content: [
        { type: "unsubscribeFooter" },
        paragraph("Old link"),
        paragraph("Address"),
        {
          type: "unsubscribeFooter",
          content: [{ type: "text", text: "Inline" }],
        },
        {
          type: "unsubscribeFooter",
          content: [paragraph("Wrapped"), paragraph("Footer")],
        },
      ],
    };
    const draft = readDraft(JSON.stringify(doc));
    expect(draft.kind).toBe("visual");
    editor.commands.setContent(draft.content!);
    editor.state.doc.check();
    const saved = JSON.parse(serializeDraft(editor.getJSON()));
    expect(saved).toMatchObject(doc);
    editor.commands.setContent(editor.getHTML());
    expect(JSON.parse(serializeDraft(editor.getJSON()))).toMatchObject(doc);
    const commands = await getSlashCommandSuggestions().items!({
      query: "unsubscribe",
      editor,
    });
    editor.commands.setContent("<p>/</p>");
    commands[0].command({ editor, range: { from: 1, to: 2 } });
    editor.state.doc.check();
    const footer = editor
      .getJSON()
      .content?.find((n) => n.type === "unsubscribeFooter");
    expect(footer?.content?.some((n) => n.type === "paragraph")).toBe(false);
    expect(JSON.stringify(footer)).toContain("{{usesend_unsubscribe_url}}");
  });

  it("reads fresh suggestions without touching history or selection", async () => {
    let variables = ["first"];
    const suggestion = getVariableSuggestions(() => ({ variables }));
    editor.commands.insertContent("typed");
    const pos = editor.state.selection.from;
    expect(await suggestion.items!({ editor, query: "" })).toEqual(["first"]);
    variables = ["second"];
    expect(await suggestion.items!({ editor, query: "" })).toEqual(["second"]);
    expect(editor.state.selection.from).toBe(pos);
    editor.commands.undo();
    expect(editor.getText()).not.toContain("typed");
  });
});

describe("draft recovery", () => {
  it.each([
    " {broken\n",
    "null",
    "[]",
    '{"type":"doc","content":[{"type":"unknown"}]}',
    '{"type":"doc","content":[{"type":"text","text":"bad"}]}',
  ])(
    "preserves exact source instead of mounting an empty editor for %s",
    (original) => {
      expect(readDraft(original, "<p>old</p>")).toEqual({
        kind: "recovery",
        original,
      });
    },
  );
  it("distinguishes HTML-only, empty and visual content", () => {
    const html = "<p>raw</p>";
    expect(readDraft(null, html)).toEqual({ kind: "html", html });
    expect(readDraft("", null)).toEqual({ kind: "visual", content: undefined });
    expect(readDraft(JSON.stringify(editor.getJSON()), html).kind).toBe(
      "visual",
    );
  });

  it("retains valid images and the exact source when repairing local previews", () => {
    const hosted = {
      type: "image",
      attrs: { src: "https://example.com/image", alt: "" },
    };
    const broken = {
      type: "image",
      attrs: { src: "blob:expired", isUploading: true },
    };
    const original = JSON.stringify(
      { type: "doc", content: [paragraph("A"), broken, hosted] },
      null,
      2,
    );
    const draft = readDraft(original);
    expect(draft).toEqual({
      kind: "visual",
      original,
      content: {
        type: "doc",
        content: [paragraph("A"), { type: "paragraph" }, hosted],
      },
    });
    expect(
      readDraft(
        JSON.stringify({ type: "doc", content: [broken, { type: "unknown" }] }),
      ).kind,
    ).toBe("recovery");
  });
});

describe("image edits", () => {
  it("clamps to the column, keeps small sizes and rounds intrinsic proportions", () => {
    const image = new Image();
    expect(imageSize(48, 600, image)).toEqual({ width: 48, height: null });
    Object.defineProperties(image, {
      naturalWidth: { value: 300 },
      naturalHeight: { value: 100 },
    });
    expect(imageSize(140, 600, image)).toEqual({ width: 140, height: 47 });
    expect(imageSize(800, 600, image)).toEqual({ width: 600, height: 200 });
    for (const bad of [0, -1, Infinity, NaN])
      expect(imageSize(bad, 600, image)).toBeNull();
  });
  it("preserves decorative and absent alt across HTML interchange and rejects blob inserts", () => {
    editor.commands.setContent(
      '<img src="https://example.com/1" alt=""><img src="https://example.com/2">',
    );
    editor.commands.setContent(editor.getHTML());
    expect(editor.getJSON().content?.map((n) => n.attrs?.alt)).toEqual([
      "",
      null,
    ]);
    editor.commands.setImage({ src: "blob:never" });
    expect(editor.getHTML()).not.toContain("blob:");
  });
});

describe("mapped uploads and multi-block drag", () => {
  function pendingUpload() {
    let resolve!: (url: string) => void;
    const promise = new Promise<string>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const file = new File(["data"], "test.png", { type: "image/png" });
  const revoke = vi.fn();
  beforeEach(() => {
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:preview"),
      revokeObjectURL: revoke,
    });
  });
  const order = () =>
    editor
      .getJSON()
      .content?.map(
        (node: JSONContent) => node.attrs?.src ?? node.content?.[0]?.text,
      );

  async function openPicker(upload: (file: File) => Promise<string>) {
    const commands = await getSlashCommandSuggestions([], upload).items!({
      query: "image",
      editor,
    });
    let picker!: HTMLInputElement;
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
      this: HTMLInputElement,
    ) {
      picker = this;
    });
    commands[0].command({ editor, range: { from: 5, to: 11 } });
    return picker;
  }

  it("keeps the slash upload on its own line when another image splits AB during file selection", async () => {
    editor.commands.setContent("<p>AB</p><p>/image</p><p>end</p>");
    const first = pendingUpload();
    startImageUpload(editor.view, 2, file, () => first.promise);
    const second = pendingUpload();
    const picker = await openPicker(() => second.promise);
    expect(editor.getText()).not.toContain("/image");
    first.resolve("https://example.com/first");
    await first.promise;
    editor.commands.setTextSelection(1);
    Object.defineProperty(picker, "files", { value: [file] });
    picker.dispatchEvent(new Event("change"));
    second.resolve("https://example.com/second");
    await second.promise;
    expect(order()).toEqual([
      "A",
      "https://example.com/first",
      "B",
      "https://example.com/second",
      "end",
    ]);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it.each(["cancel", "destroy", "delete"])(
    "ignores file selection after picker %s",
    async (action) => {
      editor.commands.setContent("<p>AB</p><p>/image</p><p>end</p>");
      const upload = vi.fn();
      const picker = await openPicker(upload);
      if (action === "cancel") picker.dispatchEvent(new Event("cancel"));
      if (action === "delete")
        editor.view.dispatch(editor.state.tr.delete(4, 6));
      if (action === "destroy") editor.destroy();
      Object.defineProperty(picker, "files", { value: [file] });
      picker.dispatchEvent(new Event("change"));
      expect(upload).not.toHaveBeenCalled();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      if (!editor.isDestroyed)
        expect(editor.view.dom.textContent).not.toContain("Remove upload");
    },
  );

  it("maps the drop after deletion and leaves the source intact on copy", () => {
    editor.commands.setTextSelection({ from: 1, to: 5 });
    const blocks = selectedBlocks(editor.state, 3)!;
    expect(dropBlocks(editor.state, blocks, 3, true)).toBeUndefined();
    expect(dropBlocks(editor.state, blocks, 9, false)?.doc.textContent).toBe(
      "ABCAB",
    );
    editor.view.dispatch(dropBlocks(editor.state, blocks, 9, true)!);
    expect(order()).toEqual(["C", "A", "B"]);
  });

  it("completes in reverse order after typing, moving blocks and changing selection", async () => {
    const first = pendingUpload();
    const second = pendingUpload();
    startImageUpload(editor.view, 1, file, () => first.promise);
    startImageUpload(editor.view, 4, file, () => second.promise);
    expect(JSON.stringify(editor.getJSON())).not.toMatch(/blob:|isUploading/);
    editor.commands.setTextSelection({ from: 1, to: 5 });
    editor.view.dispatch(
      dropBlocks(editor.state, selectedBlocks(editor.state, 0)!, 9, true)!,
    );
    editor.commands.setTextSelection(1);
    editor.commands.insertContent("new");
    second.resolve("https://example.com/b");
    await second.promise;
    first.resolve("https://example.com/a");
    await first.promise;
    expect(order()).toEqual([
      "newC",
      "https://example.com/a",
      "A",
      "https://example.com/b",
      "B",
    ]);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "follows the original after copying, moving and undoing (redo: %s)",
    async (redo) => {
      const pending = pendingUpload();
      startImageUpload(editor.view, 1, file, () => pending.promise);
      editor.commands.setTextSelection({ from: 1, to: 5 });
      const blocks = selectedBlocks(editor.state, 0)!;
      editor.view.dispatch(
        dropBlocks(editor.state, blocks, 9, false)!.setMeta(
          "addToHistory",
          false,
        ),
      );
      editor.view.dispatch(dropBlocks(editor.state, blocks, 15, true)!);
      expect(order()).toEqual(["C", "A", "B", "A", "B"]);
      expect(editor.commands.undo()).toBe(true);
      expect(order()).toEqual(["A", "B", "C", "A", "B"]);
      if (redo) expect(editor.commands.redo()).toBe(true);
      expect(revoke).not.toHaveBeenCalled();
      const url = "https://example.com/original";
      pending.resolve(url);
      await pending.promise;
      expect(order()).toEqual(
        redo ? ["C", "A", "B", url, "A", "B"] : [url, "A", "B", "C", "A", "B"],
      );
      expect(editor.view.dom.textContent).not.toContain("Uploading");
      expect(revoke).toHaveBeenCalledTimes(1);
    },
  );

  it("cancels on deletion and ignores late completions after unmount", async () => {
    const pending = pendingUpload();
    startImageUpload(editor.view, 1, file, () => pending.promise);
    editor.view.dispatch(editor.state.tr.delete(0, 3));
    expect(revoke).toHaveBeenCalledTimes(1);
    startImageUpload(editor.view, 1, file, () => pending.promise);
    editor.destroy();
    expect(revoke).toHaveBeenCalledTimes(2);
    pending.resolve("https://example.com/late");
    await pending.promise;
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it.each(["clear", "replace"])(
    "cancels uploads at both document boundaries on whole-draft %s",
    async (operation) => {
      const pending = pendingUpload();
      for (const pos of [0, editor.state.doc.content.size]) {
        startImageUpload(editor.view, pos, file, () => pending.promise);
      }
      if (operation === "clear") {
        editor.commands.selectAll();
        editor.commands.deleteSelection();
      } else {
        editor.commands.setContent("<p>Replacement</p>");
      }
      const saved = editor.getJSON();
      expect(revoke).toHaveBeenCalledTimes(2);
      pending.resolve("https://example.com/late");
      await pending.promise;
      expect(editor.getJSON()).toEqual(saved);
      expect(revoke).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps an upload when Backspace removes only the preceding character", async () => {
    const pending = pendingUpload();
    editor.commands.setTextSelection(2);
    startImageUpload(editor.view, 2, file, () => pending.promise);
    editor.view.dispatch(editor.state.tr.delete(1, 2));
    expect(revoke).not.toHaveBeenCalled();
    pending.resolve("https://example.com/a");
    await pending.promise;
    expect(order()).toEqual(["https://example.com/a", "B", "C"]);
    expect(revoke).toHaveBeenCalledOnce();
  });

  it.each(["move", "delete", "undo"] as const)(
    "keeps a pending upload between blocks after a sibling image %s",
    async (operation) => {
      editor.commands.setContent("<p></p><p>B</p><p>C</p>");
      const first = pendingUpload();
      const second = pendingUpload();
      startImageUpload(editor.view, 1, file, () => first.promise);
      startImageUpload(editor.view, 1, file, () => second.promise);
      const a = "https://example.com/a";
      const b = "https://example.com/b";
      first.resolve(a);
      await first.promise;
      expect(order()).toEqual([a, "B", "C"]);
      if (operation === "delete") {
        editor.view.dispatch(editor.state.tr.delete(0, 1));
      } else {
        const slice = editor.state.doc.slice(0, 4);
        editor.view.dispatch(
          dropBlocks(editor.state, { from: 0, to: 4, slice }, 7, true)!,
        );
        expect(order()).toEqual(["C", a, "B"]);
        if (operation === "undo") expect(editor.commands.undo()).toBe(true);
      }
      expect(revoke).toHaveBeenCalledOnce();
      second.resolve(b);
      await second.promise;
      const expected = {
        move: ["C", a, b, "B"],
        delete: [b, "B", "C"],
        undo: [a, b, "B", "C"],
      };
      expect(order()).toEqual(expected[operation]);
      expect(revoke).toHaveBeenCalledTimes(2);
    },
  );

  it.each([true, false])(
    "orders simultaneous uploads at one insertion point (reverse: %s)",
    async (reverse) => {
      editor.commands.setContent("<p></p>");
      const first = pendingUpload();
      const second = pendingUpload();
      startImageUpload(editor.view, 1, file, () => first.promise);
      startImageUpload(editor.view, 1, file, () => second.promise);
      if (reverse) {
        second.resolve("https://example.com/b");
        await second.promise;
      }
      first.resolve("https://example.com/a");
      await first.promise;
      if (!reverse) {
        second.resolve("https://example.com/b");
        await second.promise;
      }
      expect(order()?.filter(Boolean)).toEqual([
        "https://example.com/a",
        "https://example.com/b",
      ]);
    },
  );

  it.each([true, false])(
    "keeps a sibling upload across undo of the first completion (reverse: %s)",
    async (reverse) => {
      editor.commands.clearContent();
      const first = pendingUpload();
      const second = pendingUpload();
      startImageUpload(editor.view, 1, file, () => first.promise);
      startImageUpload(editor.view, 1, file, () => second.promise);
      const [done, remaining] = reverse ? [second, first] : [first, second];
      done.resolve("https://example.com/done");
      await done.promise;
      expect(editor.commands.undo()).toBe(true);
      expect(revoke).toHaveBeenCalledOnce();
      remaining.resolve("https://example.com/remaining");
      await remaining.promise;
      expect(order()?.filter(Boolean)).toEqual([
        "https://example.com/remaining",
      ]);
    },
  );

  it.each([
    { reverse: false, redo: false },
    { reverse: true, redo: false },
    { reverse: false, redo: true },
    { reverse: true, redo: true },
  ])(
    "keeps sibling order inside text through undo (reverse: $reverse, redo: $redo)",
    async ({ reverse, redo }) => {
      editor.commands.setContent("<p>ABC</p>");
      const first = pendingUpload();
      const second = pendingUpload();
      startImageUpload(editor.view, 2, file, () => first.promise);
      startImageUpload(editor.view, 2, file, () => second.promise);
      const [done, pending] = reverse ? [second, first] : [first, second];
      const a = "https://example.com/a";
      const b = "https://example.com/b";
      done.resolve(reverse ? b : a);
      await done.promise;
      expect(order()).toEqual(["A", reverse ? b : a, "BC"]);
      expect(editor.commands.undo()).toBe(true);
      expect(order()).toEqual(["ABC"]);
      if (redo) expect(editor.commands.redo()).toBe(true);
      expect(revoke).toHaveBeenCalledOnce();
      pending.resolve(reverse ? a : b);
      await pending.promise;
      expect(order()).toEqual(
        redo ? ["A", a, b, "BC"] : ["A", reverse ? a : b, "BC"],
      );
      expect(revoke).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["", "<p>B</p>"])(
    "keeps the pending upload when a button replaces the empty line before %s",
    async (tail) => {
      editor.commands.setContent(`<p></p>${tail}`);
      editor.commands.setTextSelection(1);
      const pending = pendingUpload();
      startImageUpload(editor.view, 1, file, () => pending.promise);
      editor.commands.insertContent("/button");
      editor.chain().deleteRange({ from: 1, to: 8 }).setButton().run();
      expect(revoke).not.toHaveBeenCalled();
      pending.resolve("https://example.com/a");
      await pending.promise;
      expect(
        editor
          .getJSON()
          .content?.slice(0, 2)
          .map((node) => node.type),
      ).toEqual(["image", "button"]);
    },
  );

  it("shows the file rejection reason and allows retry", async () => {
    const upload = vi
      .fn()
      .mockRejectedValueOnce(new Error("File should be less than 10MB"))
      .mockResolvedValueOnce("https://example.com/retry");
    startImageUpload(editor.view, 1, file, upload);
    await Promise.resolve();
    expect(editor.view.dom.textContent).toContain(
      "File should be less than 10MB",
    );
    editor.view.dom.querySelector<HTMLButtonElement>("button")!.click();
    await Promise.resolve();
    expect(order()?.[0]).toBe("https://example.com/retry");
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("releases failed previews and allows removal without mutating the draft", async () => {
    startImageUpload(editor.view, 1, file, async () => {
      throw new Error();
    });
    await Promise.resolve();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(editor.view.dom.textContent).toContain("Upload failed");
    editor.view.dom
      .querySelector<HTMLButtonElement>("button:last-child")!
      .click();
    expect(editor.view.dom.textContent).not.toContain("Upload failed");
    expect(order()).toEqual(["A", "B", "C"]);
  });
});
