import { ReactNodeViewRenderer } from "@tiptap/react";
import TipTapImage from "@tiptap/extension-image";
import {
  AllSelection,
  EditorState,
  PluginKey,
  Plugin,
  Transaction,
} from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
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

// History retains the image node, but not the upload transaction's metadata.
// Remember only relative positions and IDs, never files, URLs or widget DOM.
type UploadCompletion = {
  id: number;
  peers: Set<number>;
  offset: number;
  oldSize: number;
  newSize: number;
};
const completions = new WeakMap<Node, UploadCompletion>();

function siblingPosition(tr: Transaction, slot: Decoration) {
  let pos = slot.from;
  let matched = false;
  for (const [i, step] of tr.steps.entries()) {
    if (step instanceof ReplaceStep) {
      const removed = tr.docs[i]!.slice(step.from, step.to);
      let restored: number | undefined;
      for (const [slice, undo] of [
        [removed, true],
        [step.slice, false],
      ] as const) {
        slice.content.forEach((node, offset) => {
          const completion = completions.get(node);
          if (!completion?.peers.has(slot.spec.id)) return;
          // Moving a larger block containing this image is a separate edit.
          if (
            slice.size !== completion.newSize ||
            (undo ? step.slice : removed).size !== completion.oldSize
          )
            return;
          const imagePos = step.from + offset - slice.openStart;
          const before = step.from + completion.offset;
          const after =
            slot.spec.id < completion.id ? imagePos : imagePos + node.nodeSize;
          if (pos === (undo ? after : before)) restored = undo ? before : after;
        });
      }
      if (restored !== undefined) {
        pos = restored;
        matched = true;
        continue;
      }
    }
    const result = tr.mapping.maps[i]!.mapResult(pos, -1);
    if (result.deletedAcross) return;
    pos = result.pos;
  }
  if (matched) return pos;
}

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

// TipTap widens a block insertion on an empty line to replace the paragraph.
// This can cover the entire document without being a draft reset.
function replacesEmptyLine(doc: Node, step: ReplaceStep) {
  const line = doc.nodeAt(step.from);
  const blocks = step.slice.content;
  return (
    line?.isTextblock &&
    !line.content.size &&
    step.to === step.from + line.nodeSize &&
    blocks.firstChild?.isBlock &&
    (blocks.childCount > 1 || !blocks.firstChild.eq(line))
  );
}

function mapUploads(
  tr: Transaction,
  set: DecorationSet,
  previous: EditorState
) {
  const action: UploadAction | undefined = tr.getMeta(uploadKey);
  if (action && "add" in action) return set.add(tr.doc, [action.add]);
  if (action) {
    const slot = findSlot(set, action.remove);
    if (slot) set = set.remove([slot]);
  }
  if (!tr.docChanged || set === DecorationSet.empty) return set;

  const history = isHistoryTransaction(tr);
  const reset =
    previous.selection instanceof AllSelection ||
    tr.getMeta("preventUpdate") !== undefined;
  const replacedLines: number[] = [];
  for (const [i, step] of tr.steps.entries()) {
    if (!(step instanceof ReplaceStep)) continue;
    const doc = tr.docs[i]!;
    if (!reset && replacesEmptyLine(doc, step)) {
      replacedLines.push(i);
    } else if (
      !history &&
      !action?.image &&
      step.from === 0 &&
      step.to === doc.content.size
    ) {
      return DecorationSet.empty;
    }
  }

  // Replacing an empty paragraph consumes every widget at that position.
  // Keep concurrent uploads in insertion order, regardless of completion order.
  const peers = action?.image ? set.find(action.position, action.position) : [];
  set = set.remove([...peers]);
  let mapped = set.map(tr.mapping, tr.doc);
  const restored: Decoration[] = [];
  if (action?.image && peers.length) {
    tr.doc.descendants((node, pos) => {
      if (node !== action.image) return;
      const step = tr.steps[0];
      if (step instanceof ReplaceStep) {
        completions.set(node, {
          id: action.remove,
          peers: new Set(peers.map((peer) => peer.spec.id)),
          offset: action.position! - step.from,
          oldSize: step.to - step.from,
          newSize: step.slice.size,
        });
      }
      for (const { spec } of peers) {
        const side = spec.id < action.remove ? pos : pos + node.nodeSize;
        restored.push(Decoration.widget(side, spec.dom, spec));
      }
    });
  }

  for (const slot of set.find()) {
    const { from, spec } = slot;
    const current = findSlot(mapped, spec.id);
    const sibling = history ? siblingPosition(tr, slot) : undefined;
    if (sibling != null) {
      if (current) mapped = mapped.remove([current]);
      restored.push(Decoration.widget(sibling, spec.dom, spec));
      continue;
    }
    if (current) continue;
    // A left-associated widget disappears even when Backspace ends exactly
    // at its position. Only deleting across the slot should cancel it.
    const result = tr.mapping.mapResult(from, -1);
    let pos: number | undefined = result.pos;
    if (result.deletedAcross) {
      if (history || tr.getMeta("uiEvent") === "drop") {
        pos = movedPosition(tr, from);
      } else {
        // Preserve the original left association only for line insertions.
        const replaced = replacedLines.some(
          (i) =>
            tr.mapping.maps[i]!.mapResult(
              tr.mapping.slice(0, i).map(from, -1),
              -1
            ).deletedAcross
        );
        if (!replaced) continue;
      }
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
  void reserveImageUpload(view, pos, upload).start(file);
}

export function reserveImageUpload(
  view: EditorView,
  pos: number,
  upload: UploadFn
) {
  const id = ++nextId;
  const container = document.createElement("span");
  container.dataset.imageUpload = "";
  container.className = "inline-flex items-center gap-2 p-2 text-sm";
  const preview = document.createElement("img");
  preview.hidden = true;
  preview.width = 80;
  preview.alt = "Uploading image";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  status.textContent = "Choosing image…";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry";
  retry.hidden = true;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove upload";
  function cancel() {
    if (!view.isDestroyed && findSlot(slots(view), id))
      view.dispatch(view.state.tr.setMeta(uploadKey, { remove: id }));
  }
  remove.onclick = cancel;
  container.append(preview, status, retry, remove);

  let url: string | undefined;
  function release() {
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    preview.hidden = true;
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

  async function run(file: File) {
    if (view.isDestroyed || !findSlot(slots(view), id)) return;
    retry.onclick = () => void run(file);
    retry.hidden = true;
    status.textContent = "Uploading…";
    try {
      url = URL.createObjectURL(file);
      preview.src = url;
      preview.hidden = false;
      const src = await upload(file);
      if (view.isDestroyed) return;
      const slot = findSlot(slots(view), id);
      if (!slot) return;
      if (!src.trim() || /^\s*blob:/i.test(src)) throw new Error();
      const { state } = view;
      const image = state.schema.nodes.image!.create({ src });
      const tr = closeHistory(state.tr).replaceRangeWith(
        slot.from,
        slot.from,
        image
      );
      if (!tr.docChanged) throw new Error();
      view.dispatch(
        tr.setMeta(uploadKey, { remove: id, position: slot.from, image })
      );
    } catch (error) {
      if (!view.isDestroyed && findSlot(slots(view), id)) {
        status.textContent =
          error instanceof Error && error.message.trim()
            ? `Upload failed: ${error.message}`
            : "Upload failed";
        retry.hidden = false;
      }
    } finally {
      release();
    }
  }
  return { start: run, cancel };
}

export const ResizableImageExtension = TipTapImage.extend<{
  uploadImage?: UploadFn;
  onPendingUploadsChange?: (pending: boolean) => void;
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
    const onPendingUploadsChange = this.options.onPendingUploadsChange;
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
            const previous = uploadKey.getState(prev)?.find() ?? [];
            const pending = slots(view).find().length > 0;
            if (pending !== Boolean(previous.length))
              onPendingUploadsChange?.(pending);
            for (const slot of previous) {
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
