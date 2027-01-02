import { ReactNodeViewRenderer } from "@tiptap/react";
import TipTapImage from "@tiptap/extension-image";
import { PluginKey, Plugin, Transaction } from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { toast } from "@usesend/ui/src/toaster";
import { ResizableImageTemplate } from "../nodes/image-resize";

export type UploadFn = (image: File) => Promise<string>;

const uploadKey = new PluginKey<DecorationSet>("upload-image");
let nextId = 0;

function slots(view: EditorView) {
  return uploadKey.getState(view.state) ?? DecorationSet.empty;
}

function findSlot(set: DecorationSet, id: number) {
  return set.find(undefined, undefined, (spec) => spec.id === id)[0];
}

type UploadAction =
  { add: Decoration } | { remove: number; position?: number; image?: Node };

// Moves and their inverses delete a slice and insert it at another position.
// A copy can share node identity, so only consider the newly inserted slice
// and match the widget's offset within it.
function movedPosition(tr: Transaction, from: number) {
  for (const [i, deletion] of tr.steps.entries()) {
    if (!(deletion instanceof ReplaceStep) || deletion.slice.size) continue;
    const pos = tr.mapping.slice(0, i).map(from, -1);
    if (pos <= deletion.from || pos >= deletion.to) continue;
    const removed = tr.docs[i]!.slice(deletion.from, deletion.to);
    for (const [j, insertion] of tr.steps.entries()) {
      if (
        !(insertion instanceof ReplaceStep) ||
        insertion.from !== insertion.to
      )
        continue;
      const inserted = insertion.slice;
      // A widget between blocks has the document as its parent. Match the
      // actual blocks instead, including when undo inserts before deleting.
      if (
        !removed.eq(inserted) ||
        removed.content.firstChild !== inserted.content.firstChild
      )
        continue;
      const target = tr.mapping
        .slice(j + 1)
        .mapResult(insertion.from + pos - deletion.from, -1);
      if (!target.deletedAcross) return target.pos;
    }
  }
}

function mapUploads(tr: Transaction, set: DecorationSet) {
  const action: UploadAction | undefined = tr.getMeta(uploadKey);
  if (action && "add" in action) return set.add(tr.doc, [action.add]);
  if (action) {
    const slot = findSlot(set, action.remove);
    if (slot) set = set.remove([slot]);
  }
  if (!tr.docChanged || set === DecorationSet.empty) return set;

  // A whole-draft replacement also discards slots at either boundary.
  // An upload completing in the only empty paragraph can span the same range.
  if (
    !action?.image &&
    tr.steps.some(
      (step, i) =>
        step instanceof ReplaceStep &&
        step.from === 0 &&
        step.to === tr.docs[i]!.content.size
    )
  ) {
    return DecorationSet.empty;
  }

  // Replacing an empty paragraph consumes every widget at that position.
  // Keep concurrent uploads in insertion order, regardless of completion order.
  const peers = action?.image ? set.find(action.position, action.position) : [];
  set = set.remove([...peers]);
  const mapped = set.map(tr.mapping, tr.doc);
  const restored: Decoration[] = [];
  if (action?.image && peers.length) {
    tr.doc.descendants((node, pos) => {
      if (node !== action.image) return;
      for (const { spec } of peers) {
        const side = spec.id < action.remove ? pos : pos + node.nodeSize;
        restored.push(Decoration.widget(side, spec.dom, spec));
      }
    });
  }

  for (const { from, spec } of set.find()) {
    if (findSlot(mapped, spec.id)) continue;
    // A left-associated widget disappears even when Backspace ends exactly
    // at its position. Only deleting across the slot should cancel it.
    const result = tr.mapping.mapResult(from, -1);
    let pos: number | undefined = result.pos;
    if (result.deletedAcross) {
      if (tr.getMeta("uiEvent") !== "drop" && !isHistoryTransaction(tr))
        continue;
      pos = movedPosition(tr, from);
    }
    if (pos != null) restored.push(Decoration.widget(pos, spec.dom, spec));
  }
  return mapped.add(tr.doc, restored);
}

export function startImageUpload(
  view: EditorView,
  pos: number,
  file: File,
  upload: UploadFn
) {
  const id = ++nextId;
  const container = document.createElement("span");
  container.className = "inline-flex items-center gap-2 p-2 text-sm";
  const preview = document.createElement("img");
  preview.width = 80;
  preview.alt = "Uploading image";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove upload";
  remove.onclick = () =>
    view.dispatch(view.state.tr.setMeta(uploadKey, { remove: id }));
  container.append(preview, status, retry, remove);

  let url: string | undefined;
  function release() {
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    preview.removeAttribute("src");
  }
  const widget = Decoration.widget(pos, container, {
    id,
    release,
    dom: container,
    side: -1,
    stopEvent: () => true,
  });
  view.dispatch(view.state.tr.setMeta(uploadKey, { add: widget }));

  async function run() {
    retry.hidden = true;
    status.textContent = "Uploading…";
    try {
      url = URL.createObjectURL(file);
      preview.src = url;
      const src = await upload(file);
      if (view.isDestroyed) return;
      const slot = findSlot(slots(view), id);
      if (!slot) return;
      if (!src.trim() || /^\s*blob:/i.test(src)) throw new Error();
      const { state } = view;
      const image = state.schema.nodes.image!.create({ src });
      const tr = state.tr.replaceRangeWith(slot.from, slot.from, image);
      if (!tr.docChanged) throw new Error();
      view.dispatch(
        tr.setMeta(uploadKey, { remove: id, position: slot.from, image })
      );
    } catch {
      if (!view.isDestroyed && findSlot(slots(view), id)) {
        status.textContent = "Upload failed";
        retry.hidden = false;
      }
    } finally {
      release();
    }
  }
  retry.onclick = run;
  void run();
}

export const ResizableImageExtension = TipTapImage.extend<{
  uploadImage?: UploadFn;
}>({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: "600" },
      height: { default: null },
      borderRadius: { default: "0" },
      borderWidth: { default: "0" },
      borderColor: { default: "rgb(0, 0, 0)" },
      alignment: {
        default: "center",
        renderHTML: ({ alignment }) => ({ "data-alignment": alignment }),
        parseHTML: (element) =>
          element.getAttribute("data-alignment") || "center",
      },
      externalLink: {
        default: null,
        renderHTML: ({ externalLink }) =>
          externalLink ? { "data-external-link": externalLink } : {},
        parseHTML: (element) => element.getAttribute("data-external-link"),
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageTemplate);
  },
  onDestroy() {
    slots(this.editor.view)
      .find()
      .forEach((slot) => slot.spec.release());
  },
  addProseMirrorPlugins() {
    const upload = this.options.uploadImage;
    return [
      new Plugin<DecorationSet>({
        key: uploadKey,
        filterTransaction(tr) {
          if (!tr.docChanged) return true;
          const start = tr.before.content.findDiffStart(tr.doc.content);
          if (start == null) return true;
          const end =
            tr.before.content.findDiffEnd(tr.doc.content)?.b ??
            tr.doc.content.size;
          let valid = true;
          tr.doc.nodesBetween(start, Math.max(start, end), (node) => {
            if (node.type.name === "image" && /^\s*blob:/i.test(node.attrs.src))
              valid = false;
            return valid;
          });
          return valid;
        },
        state: {
          init: () => DecorationSet.empty,
          apply: mapUploads,
        },
        view: () => ({
          update(view, prev) {
            for (const slot of uploadKey.getState(prev)?.find() ?? []) {
              if (!findSlot(slots(view), slot.spec.id)) slot.spec.release();
            }
          },
        }),
        props: {
          decorations: (state) => uploadKey.getState(state),
          handleDOMEvents: {
            drop(view, event) {
              if (!event.dataTransfer?.files.length) return false;
              event.preventDefault();
              const file = Array.from(event.dataTransfer.files).find((f) =>
                f.type.startsWith("image/")
              );
              if (!upload || !file) {
                toast.error(
                  upload
                    ? "Only images are supported"
                    : "Image upload is not supported"
                );
                return true;
              }
              const target = view.posAtCoords({
                left: event.clientX,
                top: event.clientY,
              });
              startImageUpload(
                view,
                target?.pos ?? view.state.selection.from,
                file,
                upload
              );
              return true;
            },
          },
        },
      }),
    ];
  },
});
