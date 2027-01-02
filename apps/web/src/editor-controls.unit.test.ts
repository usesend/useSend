// @vitest-environment jsdom
import React, { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";
import { Editor as TipTapEditor } from "@tiptap/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor } from "@usesend/email-editor/src/editor";
import { startImageUpload } from "@usesend/email-editor/src/extensions/ImageExtension";
import { LinkEditorPanel } from "@usesend/email-editor/src/components/panels/LinkEditorPanel";
import { TextEditorPanel } from "@usesend/email-editor/src/components/panels/TextEditorPanel";
import { TextMenuButton } from "@usesend/email-editor/src/menus/TextMenuButton";
import { BoldIcon } from "lucide-react";
import EditCampaignPage from "~/app/(dashboard)/campaigns/[campaignId]/edit/page";
import EditTemplatePage from "~/app/(dashboard)/templates/[templateId]/edit/page";
import DoubleOptInEditorPage from "~/app/(dashboard)/contacts/[contactBookId]/double-opt-in/page";
import ScheduleCampaign from "~/app/(dashboard)/campaigns/schedule-campaign";
import { DEFAULT_DOUBLE_OPT_IN_CONTENT } from "~/lib/constants/double-opt-in";

const { query, mutate, books, push } = vi.hoisted(() => ({
  push: vi.fn(),
  query: vi.fn(),
  mutate: vi.fn(),
  books: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("~/trpc/react", () => {
  const read = { useQuery: query };
  const edit = { useMutation: () => ({ mutate, mutateAsync: mutate }) };
  return {
    api: {
      useUtils: () => ({}),
      campaign: {
        getCampaign: read,
        updateCampaign: edit,
        generateImagePresignedUrl: edit,
        scheduleCampaign: edit,
      },
      template: {
        getTemplate: read,
        updateTemplate: edit,
        generateImagePresignedUrl: edit,
      },
      contacts: {
        getContactBookDetails: read,
        getContactBooks: { useQuery: books },
        updateContactBook: edit,
      },
    },
  };
});

let root: Root;
beforeEach(() => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  books.mockReturnValue({});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.assign(Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const current = () =>
  document.querySelector<HTMLElement & { editor: TipTapEditor }>(
    ".ProseMirror",
  )!.editor;
const labeled = (name: string) =>
  document.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!;
function change(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function checkControls() {
  expect(document.querySelector("button button, button input")).toBeNull();
  for (const button of document.querySelectorAll("button")) {
    expect(
      button.getAttribute("aria-label") || button.textContent?.trim(),
    ).toBeTruthy();
    expect(button.getAttribute("type")).toMatch(/button|submit/);
  }
}

it("labels toolbar, URL and alt controls and submits decorative alt explicitly", async () => {
  const save = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        "div",
        {},
        createElement(TextMenuButton, {
          icon: BoldIcon,
          name: "Bold",
          command: vi.fn(),
          isActive: () => true,
        }),
        createElement(LinkEditorPanel, { onSetLink: vi.fn() }),
        createElement(TextEditorPanel, {
          initialText: "Photo",
          onSetInitialText: save,
        }),
      ),
    ),
  );
  checkControls();
  expect(labeled("Bold").getAttribute("aria-pressed")).toBe("true");
  expect(labeled("URL")).toBeTruthy();
  expect(labeled("Alt text").placeholder).not.toMatch(/url/i);
  await act(async () =>
    document.querySelector<HTMLInputElement>("[type=checkbox]")!.click(),
  );
  await act(async () => labeled("Save alt text").click());
  expect(save).toHaveBeenCalledWith("");
});

it("commits width on blur and Enter, cancels on Escape, and follows undo and reopen", async () => {
  const image = {
    type: "image",
    attrs: {
      src: "https://example.com/test.png",
      width: 48,
      height: 24,
      alt: "",
    },
  };
  await act(async () =>
    root.render(
      createElement(Editor, {
        initialContent: {
          type: "doc",
          content: [image, { type: "paragraph" }],
        },
      }),
    ),
  );
  const editor = current();
  await act(async () => {
    editor.commands.setNodeSelection(0);
  });
  const img = editor.view.dom.querySelector("img")!;
  expect(img.alt).toBe("");
  Object.defineProperties(img, {
    naturalWidth: { value: 200 },
    naturalHeight: { value: 100 },
  });
  Object.defineProperty(img.closest(".node-image")!, "clientWidth", {
    value: 550,
  });
  checkControls();
  const width = labeled("Image width");
  await act(async () => {
    width.focus();
    change(width, "140");
  });
  await act(async () => width.blur());
  expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({
    width: 140,
    height: 70,
  });
  await act(async () => {
    editor.commands.undo();
  });
  expect(labeled("Image width").value).toBe("48");
  for (const key of ["Escape", "Enter"]) {
    await act(async () => change(labeled("Image width"), "140"));
    await act(async () => {
      labeled("Image width").dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
    expect(labeled("Image width").value).toBe(key === "Escape" ? "48" : "140");
  }
  const saved = editor.getJSON();
  const handle = labeled("Resize image from right");
  handle.setPointerCapture = vi.fn();
  Object.defineProperty(img, "width", { value: 140 });
  await act(async () => {
    handle.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientX: 0 }),
    );
    handle.dispatchEvent(
      new MouseEvent("pointermove", { bubbles: true, clientX: 20 }),
    );
  });
  expect(labeled("Image width").value).toBe("160");
  await act(async () => {
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    handle.dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true, clientX: 20 }),
    );
  });
  expect(labeled("Image width").value).toBe("140");
  expect(editor.getJSON()).toEqual(saved);
  for (const [type, clientX] of [
    ["pointerdown", 0],
    ["pointermove", 20],
    ["pointerup", 20],
  ] as const) {
    await act(async () => {
      handle.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX }));
    });
  }
  expect(editor.getJSON().content?.[0]?.attrs).toMatchObject({
    width: 160,
    height: 80,
  });
  await act(async () =>
    root.render(
      createElement(Editor, { key: "reopen", initialContent: saved }),
    ),
  );
  expect(current().getJSON().content?.[0]?.attrs).toMatchObject({
    width: 140,
    height: 70,
  });
  await act(async () => {
    current().commands.setContent({
      type: "doc",
      content: [{ type: "button" }],
    });
  });
  await act(async () => {
    current().commands.setNodeSelection(0);
  });
  expect(labeled("Button text")).toBeTruthy();
  checkControls();
});

it("updates the active suggestion without remounting or clearing undo", async () => {
  const render = (variables: string[]) =>
    root.render(createElement(Editor, { variables }));
  await act(async () => render(["first"]));
  const editor = current();
  await act(async () => {
    editor.commands.insertContent("{{");
  });
  expect(document.body.textContent).toContain("first");
  const selection = editor.state.selection;
  await act(async () => render(["second"]));
  expect(current()).toBe(editor);
  expect(editor.state.selection.eq(selection)).toBe(true);
  expect(document.body.textContent).toContain("second");
  await act(async () => {
    editor.commands.undo();
  });
  expect(editor.getText()).toBe("");
});

it("limits slash navigation to the active suggestion and ignores empty results", async () => {
  await act(async () => root.render(createElement(Editor)));
  const editor = current();
  await act(async () => {
    editor.commands.insertContent("/");
  });
  const key = (target: EventTarget, key: string) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  expect(key(document, "ArrowDown")).toBe(true);
  await act(async () => {
    expect(key(editor.view.dom, "ArrowDown")).toBe(false);
  });
  await act(async () => {
    key(editor.view.dom, "Enter");
  });
  expect(editor.isActive("heading", { level: 1 })).toBe(true);
  await act(async () => {
    editor.commands.insertContent("/no-such-command");
  });
  expect(key(editor.view.dom, "ArrowDown")).toBe(true);
});

it("closes the fallback editor on submit and synchronizes undo", async () => {
  const variable = {
    type: "variable",
    attrs: { id: "test", name: "test", fallback: "old" },
  };
  await act(async () =>
    root.render(
      createElement(Editor, {
        initialContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [variable] }],
        },
      }),
    ),
  );
  const editor = current();
  const open = () => editor.view.dom.querySelector("button")!.click();
  await act(async () => open());
  await act(async () => change(labeled("Fallback value"), "new"));
  await act(async () => labeled("Save fallback").click());
  expect(labeled("Fallback value")).toBeNull();
  expect(editor.getHTML()).toContain('data-fallback="new"');
  await act(async () => {
    editor.commands.undo();
  });
  await act(async () => open());
  expect(labeled("Fallback value").value).toBe("old");
});

const params = Promise.resolve({
  campaignId: "draft",
  templateId: "draft",
  contactBookId: "draft",
});
const record = {
  id: "draft",
  updatedAt: new Date(),
  name: "Draft",
  from: "a@example.com",
  subject: "Hello",
  replyTo: [],
};

it.each([EditCampaignPage, EditTemplatePage, DoubleOptInEditorPage])(
  "shows recovery without mounting or writing malformed content in $name",
  async (Page) => {
    query.mockReturnValue({
      data: {
        ...record,
        content: "{broken",
        doubleOptInContent: "{broken",
        html: "old",
      },
    });
    await act(async () =>
      root.render(createElement<{ params: typeof params }>(Page, { params })),
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Download draft JSON",
    );
    expect(document.querySelector(".ProseMirror")).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
  },
);

it.each([EditCampaignPage, EditTemplatePage, DoubleOptInEditorPage])(
  "offers a downloadable original before opening a draft with a broken image in $name",
  async (Page) => {
    const doc = JSON.parse(DEFAULT_DOUBLE_OPT_IN_CONTENT);
    doc.content.unshift({
      type: "image",
      attrs: { src: "blob:expired", isUploading: true },
    });
    const content = JSON.stringify(doc);
    query.mockReturnValue({
      data: { ...record, content, doubleOptInContent: content },
    });
    await act(async () =>
      root.render(createElement<{ params: typeof params }>(Page, { params })),
    );
    expect(document.querySelector(".ProseMirror")).toBeNull();
    const repair = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Edit without broken images",
    )!;
    await act(async () => repair.click());
    expect(document.body.textContent).toContain("Download draft JSON");
    expect(current().getText()).toContain("Thank you for signing up");
    expect(JSON.stringify(current().getJSON())).not.toMatch(
      /blob:|isUploading/,
    );
    expect(mutate).not.toHaveBeenCalled();
    vi.useFakeTimers();
    await act(async () => {
      current().commands.insertContent("repaired");
    });
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    const data = mutate.mock.calls[0]?.[0];
    const saved = data.content ?? data.doubleOptInContent;
    expect(saved).toContain("repaired");
    expect(saved).not.toMatch(/blob:|isUploading/);
  },
);

it("shows HTML-only templates as inert source", async () => {
  query.mockReturnValue({
    data: { ...record, content: null, html: "<b>Source</b>" },
  });
  await act(async () =>
    root.render(createElement(EditTemplatePage, { params })),
  );
  expect(document.querySelector("pre")?.textContent).toBe("<b>Source</b>");
  expect(document.querySelector(".ProseMirror")).toBeNull();
  expect(mutate).not.toHaveBeenCalled();
});

it("keeps the campaign mounted after audience data loads and edits all reply addresses and preview", async () => {
  query.mockReturnValue({
    data: {
      ...record,
      previewText: "Preview",
      replyTo: ["one@example.com", "two@example.com"],
      contactBookId: "book",
    },
  });
  const render = () => root.render(createElement(EditCampaignPage, { params }));
  await act(async () => render());
  const editor = current();
  await act(async () => {
    editor.commands.insertContent("draft");
  });
  books.mockReturnValue({
    data: [{ id: "book", variables: ["city"], _count: { contacts: 1 } }],
  });
  await act(async () => render());
  expect(current()).toBe(editor);
  expect(current().getText()).toBe("draft");
  await act(async () => labeled("Campaign details").click());
  const preview = document.querySelector<HTMLInputElement>("#preview-text")!;
  const addresses = document.querySelector<HTMLTextAreaElement>("#reply-to")!;
  expect(addresses.value).toBe("one@example.com\ntwo@example.com");
  await act(async () => {
    preview.focus();
    change(preview, "");
  });
  await act(async () => preview.blur());
  expect(mutate.mock.calls[0]?.[0]).toMatchObject({ previewText: null });
  await act(async () => {
    addresses.focus();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(addresses, 'one@example.com\n"Doe, Jane" <jane@example.com>');
    addresses.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => addresses.blur());
  expect(mutate.mock.calls[1]?.[0]).toMatchObject({
    replyTo: ["one@example.com", '"Doe, Jane" <jane@example.com>'],
  });
});

it("warns while opt-in work is incomplete and saves the retained edits once repaired", async () => {
  query.mockReturnValue({ data: { ...record, doubleOptInContent: null } });
  await act(async () =>
    root.render(createElement(DoubleOptInEditorPage, { params })),
  );
  const editor = current();
  vi.useFakeTimers();
  await act(async () => {
    editor.commands.setContent("<p>Keep this</p>", true);
  });
  expect(document.body.textContent).toContain("Restore the confirmation link");
  expect(editor.getText()).toContain("Keep this");
  const sidebar = document.createElement("a");
  sidebar.href = "/campaigns";
  document.body.append(sidebar);
  const navigate = vi.fn((event: MouseEvent) => event.preventDefault());
  sidebar.addEventListener("click", navigate);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  sidebar.click();
  expect(confirm).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => {
    editor.commands.insertContent(
      JSON.parse(DEFAULT_DOUBLE_OPT_IN_CONTENT).content[2],
    );
  });
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  expect(document.body.textContent).not.toContain(
    "Restore the confirmation link",
  );
  expect(mutate.mock.calls[0]?.[0].doubleOptInContent).toContain("Keep this");
  sidebar.click();
  expect(navigate).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledOnce();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const button = (label: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (el) => el.textContent === label,
  )!;

it.each([true, false])(
  "guards immediately after opt-in repair until persistence (success: %s)",
  async (success) => {
    query.mockReturnValue({ data: { ...record, doubleOptInContent: null } });
    await act(async () =>
      root.render(createElement(DoubleOptInEditorPage, { params })),
    );
    vi.useFakeTimers();
    const save = deferred<void>();
    mutate.mockReturnValueOnce(save.promise);
    await act(async () => {
      current().commands.setContent("<p>Retained draft</p>", true);
    });
    await act(async () => {
      current().commands.insertContent(
        JSON.parse(DEFAULT_DOUBLE_OPT_IN_CONTENT).content[2],
      );
    });
    const sidebar = document.createElement("a");
    sidebar.href = "/campaigns";
    document.body.append(sidebar);
    const navigate = vi.fn((event: MouseEvent) => event.preventDefault());
    sidebar.addEventListener("click", navigate);
    expect(mutate).not.toHaveBeenCalled();
    await act(async () => sidebar.click());
    expect(navigate).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(mutate.mock.calls[0]?.[0].doubleOptInContent).toContain(
      "Retained draft",
    );
    const unload = () =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(unload()).toBe(false);
    await act(async () => {
      if (success) save.resolve();
      else save.reject(new Error("offline"));
    });
    if (success) expect(push).toHaveBeenCalledWith(sidebar.href);
    else {
      expect(push).not.toHaveBeenCalled();
      expect(unload()).toBe(false);
      await act(async () => button("Save failed. Retry").click());
      expect(mutate).toHaveBeenCalledTimes(2);
    }
    expect(unload()).toBe(true);
  },
);

it.each([true, false])(
  "only flushes valid opt-in edits on a route unmount (repaired: %s)",
  async (repaired) => {
    query.mockReturnValue({ data: { ...record, doubleOptInContent: null } });
    await act(async () =>
      root.render(createElement(DoubleOptInEditorPage, { params })),
    );
    vi.useFakeTimers();
    await act(async () => {
      current().commands.setContent("<p>Keep this</p>", true);
      if (repaired)
        current().commands.insertContent(
          JSON.parse(DEFAULT_DOUBLE_OPT_IN_CONTENT).content[2],
        );
    });
    expect(mutate).not.toHaveBeenCalled();
    await act(async () => root.render(null));
    expect(mutate).toHaveBeenCalledTimes(repaired ? 1 : 0);
  },
);

async function mountCampaign() {
  query.mockReturnValue({ data: { ...record, status: "DRAFT" } });
  await act(async () =>
    root.render(createElement(EditCampaignPage, { params })),
  );
  return current();
}

it("flushes the campaign debounce and awaits the newest body before Send Now", async () => {
  const editor = await mountCampaign();
  vi.useFakeTimers();
  const first = deferred<void>();
  const second = deferred<void>();
  mutate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await act(async () => {
    editor.commands.insertContent("latest");
  });
  await act(async () => button("Schedule Campaign").click());
  await act(async () => button("Send Now").click());
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => button("Yes").click());
  expect(button("Yes").disabled).toBe(true);
  expect(mutate.mock.calls[0]?.[0].content).toContain("latest");
  await act(async () => {
    editor.commands.insertContent(" change");
  });
  expect(mutate).toHaveBeenCalledOnce();
  await act(async () => first.resolve());
  expect(mutate.mock.calls[1]?.[0].content).toContain("latest change");
  expect(mutate).toHaveBeenCalledTimes(2);
  await act(async () => second.resolve());
  expect(mutate.mock.calls[2]?.[0]).toEqual({
    campaignId: "draft",
    scheduledAt: undefined,
  });
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  expect(mutate).toHaveBeenCalledTimes(3);
});

it("waits for an in-flight autosave and refuses to schedule on failure", async () => {
  const editor = await mountCampaign();
  vi.useFakeTimers();
  const save = deferred<void>();
  mutate.mockReturnValueOnce(save.promise);
  await act(async () => {
    editor.commands.insertContent("important edit");
  });
  await act(async () => {
    vi.advanceTimersByTime(1100);
  });
  expect(mutate).toHaveBeenCalledOnce();
  await act(async () => button("Schedule Campaign").click());
  await act(async () =>
    change(
      document.querySelector<HTMLInputElement>("#scheduledAt")!,
      "tomorrow 9am",
    ),
  );
  await act(async () => button("Schedule").click());
  await act(async () => save.reject(new Error("offline")));
  expect(mutate).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("Couldn’t save");
  await act(async () => button("Schedule").click());
  expect(mutate.mock.calls[1]?.[0].content).toContain("important edit");
  expect(mutate.mock.calls[2]?.[0].scheduledAt).toBeInstanceOf(Date);
});

it("blocks scheduling while an upload is pending and flushes its hosted URL", async () => {
  const editor = await mountCampaign();
  vi.useFakeTimers();
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:preview"),
    revokeObjectURL: vi.fn(),
  });
  const upload = deferred<string>();
  await act(async () => {
    startImageUpload(
      editor.view,
      1,
      new File(["a"], "a.png"),
      () => upload.promise,
    );
  });
  expect(button("Schedule Campaign").disabled).toBe(true);
  expect(document.body.textContent).toContain("pending image uploads");
  await act(async () => upload.resolve("https://example.com/hosted"));
  expect(button("Schedule Campaign").disabled).toBe(false);
  await act(async () => button("Schedule Campaign").click());
  await act(async () => button("Send Now").click());
  await act(async () => button("Yes").click());
  expect(mutate.mock.calls[0]?.[0].content).toContain(
    "https://example.com/hosted",
  );
  expect(mutate.mock.calls[1]?.[0]).toEqual({
    campaignId: "draft",
    scheduledAt: undefined,
  });
});

it.each(["close", "upload", "timeout"])(
  "abandons a pending schedule on %s while saving",
  async (reason) => {
    const editor = await mountCampaign();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 1, 9));
    const save = deferred<void>();
    mutate.mockReturnValueOnce(save.promise);
    await act(async () => {
      editor.commands.insertContent("latest");
    });
    await act(async () => button("Schedule Campaign").click());
    await act(async () =>
      change(
        document.querySelector<HTMLInputElement>("#scheduledAt")!,
        "2027-01-01 09:01",
      ),
    );
    await act(async () => button("Schedule").click());
    expect(mutate).toHaveBeenCalledOnce();
    await act(async () => {
      if (reason === "close") {
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      } else if (reason === "upload") {
        Object.assign(URL, {
          createObjectURL: vi.fn(() => "blob:preview"),
          revokeObjectURL: vi.fn(),
        });
        startImageUpload(
          editor.view,
          1,
          new File(["a"], "a.png"),
          () => deferred<string>().promise,
        );
      } else {
        vi.advanceTimersByTime(61000);
      }
    });
    await act(async () => save.resolve());
    expect(mutate).toHaveBeenCalledOnce();
  },
);

it("never turns an invalid calendar day into today when picking a time", async () => {
  vi.setSystemTime(new Date(2027, 0, 1, 8));
  await act(async () =>
    root.render(createElement(ScheduleCampaign, { campaign: { id: "draft" } })),
  );
  await act(async () => button("Schedule Campaign").click());
  const input = document.querySelector<HTMLInputElement>("#scheduledAt")!;
  await act(async () => change(input, "2027-02-29 10:00"));
  await act(async () => labeled("Open date picker").click());
  await act(async () => button("2:00 PM").click());
  expect(input.value).toBe("2027-02-29 10:00");
  expect(button("Schedule").disabled).toBe(true);
  expect(mutate).not.toHaveBeenCalled();
});

it("keeps the chosen day when correcting an invalid clock time", async () => {
  vi.setSystemTime(new Date(2027, 2, 14, 1, 30));
  await act(async () =>
    root.render(createElement(ScheduleCampaign, { campaign: { id: "draft" } })),
  );
  await act(async () => document.querySelector("button")!.click());
  const input = document.querySelector<HTMLInputElement>("#scheduledAt")!;
  await act(async () => change(input, "2038-03-14 25:30"));
  await act(async () => labeled("Open date picker").click());
  const times = Array.from(document.querySelectorAll("button")).filter(
    (button) => button.textContent === "3:30 AM",
  );
  expect(times).toHaveLength(1);
  await act(async () => times[0]!.click());
  expect(input.value).toBe("2038-03-14 03:30");
});

it("clears a previously valid time on invalid input and requires confirmation for Send Now", async () => {
  await act(async () =>
    root.render(createElement(ScheduleCampaign, { campaign: { id: "draft" } })),
  );
  await act(async () => button("Schedule Campaign").click());
  const input = document.querySelector<HTMLInputElement>("#scheduledAt")!;
  expect(button("Schedule").disabled).toBe(true);
  await act(async () => change(input, "tomorrow 9am"));
  expect(button("Schedule").disabled).toBe(false);
  expect(document.body.textContent).toContain(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  await act(async () => change(input, "invalid"));
  expect(button("Schedule").disabled).toBe(true);
  await act(async () => button("Send Now").click());
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => button("Yes").click());
  expect(mutate.mock.calls[0]?.[0]).toEqual({
    campaignId: "draft",
    scheduledAt: undefined,
  });
});
