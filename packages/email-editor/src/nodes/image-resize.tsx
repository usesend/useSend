import { NodeViewProps } from "@tiptap/core";
import { useEffect, useRef, useState } from "react";
import { NodeViewWrapper } from "@tiptap/react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@usesend/ui/src/popover";
import {
  ExpandIcon,
  ScanIcon,
  LinkIcon,
  ImageIcon,
  TypeIcon,
} from "lucide-react";
import { Input } from "@usesend/ui/src/input";
import { BorderWidth } from "../components/ui/icons/BorderWidth";
import { ColorPickerPopup } from "../components/ui/ColorPicker";
import { AllowedAlignments } from "../types";
import { Button } from "@usesend/ui/src/button";
import { AlignmentIcon } from "../components/ui/icons/AlignmentIcon";
import {
  Tooltip,
  TooltipProvider,
  TooltipContent,
  TooltipTrigger,
} from "@usesend/ui/src/tooltip";
import { Separator } from "@usesend/ui/src/separator";
import { LinkEditorPanel } from "../components/panels/LinkEditorPanel";
import { TextEditorPanel } from "../components/panels/TextEditorPanel";

const alignments: Array<AllowedAlignments> = ["left", "center", "right"];

export function imageSize(
  value: number,
  limit: number,
  image: HTMLImageElement
) {
  if (
    !Number.isFinite(value) ||
    value <= 0 ||
    !Number.isFinite(limit) ||
    limit <= 0
  )
    return null;
  const width = Math.max(1, Math.min(Math.round(value), Math.floor(limit)));
  const scaled = (width * image.naturalHeight) / image.naturalWidth;
  const height =
    Number.isFinite(scaled) && scaled > 0
      ? Math.max(1, Math.round(scaled))
      : null;
  return { width, height };
}

export function ResizableImageTemplate(props: NodeViewProps) {
  const { node, updateAttributes, selected } = props;

  const imgRef = useRef<HTMLImageElement>(null);

  const [preview, setPreview] = useState<number>();
  const drag = useRef<{
    x: number;
    width: number;
    cancel: AbortController;
  } | null>(null);
  const {
    alignment = "center",
    width,
    alt,
    externalLink,
    borderRadius,
    borderWidth,
    borderColor,
    src,
  } = node.attrs || {};

  const savedWidth = String(width ?? "").replace(/px$/, "");
  const [widthState, setWidthState] = useState(savedWidth);
  useEffect(() => {
    setWidthState(savedWidth);
    setPreview(undefined);
    return () => {
      drag.current?.cancel.abort();
      drag.current = null;
    };
  }, [savedWidth]);
  const [openLink, setOpenLink] = useState(false);
  const [openImgSrc, setOpenImgSrc] = useState(false);
  const [openAltText, setOpenAltText] = useState(false);

  function sizeFor(value: number) {
    const image = imgRef.current;
    const column = image?.closest(".node-image") ?? props.editor.view.dom;
    return image && imageSize(value, column.clientWidth, image);
  }

  function revert() {
    drag.current?.cancel.abort();
    drag.current = null;
    setPreview(undefined);
    setWidthState(savedWidth);
  }

  function commitSize(value: number) {
    const size = sizeFor(value);
    revert();
    if (!size || value === Number(savedWidth)) return;
    setWidthState(String(size.width));
    if (size.width !== Number(savedWidth)) updateAttributes(size);
  }

  function dragButton(direction: "left" | "right") {
    function pointerWidth(x: number) {
      const start = drag.current!;
      return Math.max(
        1,
        start.width + (direction === "left" ? -1 : 1) * (x - start.x)
      );
    }
    return (
      <button
        type="button"
        aria-label={`Resize image from ${direction}`}
        onPointerDown={(event) => {
          event.preventDefault();
          if (drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const cancel = new AbortController();
          drag.current = {
            x: event.clientX,
            width: imgRef.current!.width,
            cancel,
          };
          event.currentTarget.ownerDocument.addEventListener(
            "keydown",
            (key) => {
              if (key.key !== "Escape") return;
              key.preventDefault();
              key.stopPropagation();
              revert();
            },
            { capture: true, signal: cancel.signal }
          );
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          const size = sizeFor(pointerWidth(event.clientX));
          if (size) {
            setPreview(size.width);
            setWidthState(String(size.width));
          }
        }}
        onPointerUp={(event) => {
          if (drag.current) commitSize(pointerWidth(event.clientX));
        }}
        onPointerCancel={revert}
        onLostPointerCapture={() => {
          if (drag.current) revert();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") revert();
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            commitSize(
              Math.max(
                1,
                imgRef.current!.width + (event.key === "ArrowRight" ? 1 : -1)
              )
            );
          }
        }}
        className="touch-none bg-white bg-opacity-40 border rounded-3xl"
        style={{
          position: "absolute",
          height: "60px",
          width: "7px",
          [direction]: 5,
          top: "50%",
          transform: "translateY(-50%)",
          cursor: "ew-resize",
        }}
      />
    );
  }

  return (
    <NodeViewWrapper
      as="div"
      draggable
      data-drag-handle
      style={{
        width: preview ?? (Number(savedWidth) || width),
        maxWidth: "100%",
        borderRadius: Number(borderRadius),
        borderWidth: Number(borderWidth),
        borderColor,
        overflow: "hidden",
        position: "relative",
        // Weird! Basically tiptap/prose wraps this in a span and the line height causes an annoying buffer.
        lineHeight: "0px",
        display: "block",
        ...({
          center: { marginLeft: "auto", marginRight: "auto" },
          left: { marginRight: "auto" },
          right: { marginLeft: "auto" },
        }[alignment as string] || {}),
      }}
    >
      <Popover open={selected}>
        <PopoverTrigger asChild>
          <img
            src={src}
            alt={alt ?? undefined}
            ref={imgRef}
            style={{
              width: "100%",
              height: "auto",
              cursor: "default",
              marginBottom: 0,
            }}
          />
        </PopoverTrigger>
        {selected && (
          <>
            {dragButton("left")}
            {dragButton("right")}
          </>
        )}
        <PopoverContent
          align="start"
          side="top"
          className="light border-gray-200 px-2 py-2 w-[32rem]"
          sideOffset={10}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <TooltipProvider>
            <div className="flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <label className="flex items-center border border-transparent focus-within:border-border gap-2 px-1 py-0.5 rounded-md">
                    <ExpandIcon className="text-slate-700 h-4 w-4" />
                    <Input
                      value={widthState}
                      aria-label="Image width"
                      inputMode="numeric"
                      onChange={(e) => setWidthState(e.target.value)}
                      onBlur={(e) => commitSize(Number(e.currentTarget.value))}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          if (event.key === "Escape") revert();
                          else commitSize(Number(event.currentTarget.value));
                        }
                      }}
                      className="border-0 focus-visible:ring-0 h-6 p-0 w-8"
                    />
                  </label>
                </TooltipTrigger>
                <TooltipContent>Width</TooltipContent>
              </Tooltip>
              <Separator orientation="vertical" className="h-6 my-auto" />
              {alignments.map((alignment) => (
                <Tooltip key={alignment}>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      key={alignment}
                      aria-label={`Align ${alignment}`}
                      aria-pressed={node.attrs.alignment === alignment}
                      className=""
                      size="sm"
                      type="button"
                      onClick={() => {
                        props.updateAttributes({
                          alignment,
                        });
                      }}
                    >
                      <AlignmentIcon alignment={alignment} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Align {alignment}</TooltipContent>
                </Tooltip>
              ))}
              <Separator orientation="vertical" className="h-6 my-auto" />

              <Tooltip>
                <TooltipTrigger asChild>
                  <label className="flex items-center border border-transparent focus-within:border-border gap-2 px-1 py-0.5 rounded-md">
                    <ScanIcon className="text-slate-700 h-4 w-4" />
                    <Input
                      value={borderRadius}
                      aria-label="Border radius"
                      onChange={(e) =>
                        props.updateAttributes({
                          borderRadius: e.target.value,
                        })
                      }
                      className="border-0 focus-visible:ring-0 h-6 p-0 w-5"
                    />
                  </label>
                </TooltipTrigger>
                <TooltipContent>Border radius</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <label className="flex items-center border border-transparent focus-within:border-border gap-2 px-1 py-0.5 rounded-md">
                    <BorderWidth className="text-slate-700 h-4 w-4" />
                    <Input
                      value={borderWidth}
                      aria-label="Border width"
                      onChange={(e) =>
                        props.updateAttributes({
                          borderWidth: e.target.value,
                        })
                      }
                      className="border-0 focus-visible:ring-0 h-6 p-0 w-5"
                    />
                  </label>
                </TooltipTrigger>
                <TooltipContent>Border width</TooltipContent>
              </Tooltip>
              <ColorPickerPopup
                label="Border color"
                trigger={
                  <div
                    className="h-4 w-4 rounded border"
                    style={{
                      backgroundColor: borderColor,
                    }}
                  />
                }
                color={borderColor}
                onChange={(color) => {
                  props.updateAttributes({
                    borderColor: color,
                  });
                }}
              />
              <Separator orientation="vertical" className="h-6 my-auto" />
              <Popover open={openImgSrc} onOpenChange={setOpenImgSrc}>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    className="px-2"
                    size="sm"
                    type="button"
                    onClick={() => setOpenImgSrc(true)}
                    aria-label="Image source"
                  >
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <ImageIcon className="h-4 w-4 " />
                      </TooltipTrigger>
                      <TooltipContent>Image source</TooltipContent>
                    </Tooltip>
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="light border-gray-200 px-4 py-2">
                  <LinkEditorPanel
                    initialUrl={src}
                    onSetLink={(u) => {
                      props.updateAttributes({
                        src: u,
                      });
                      setOpenImgSrc(false);
                    }}
                  />
                </PopoverContent>
              </Popover>
              <Popover open={openAltText} onOpenChange={setOpenAltText}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost"
                        className="px-2"
                        size="sm"
                        type="button"
                        onClick={() => setOpenAltText(true)}
                        aria-label="Alt text"
                      >
                        <TypeIcon className="h-4 w-4 " />
                      </Button>
                    </PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent>Alt text</TooltipContent>
                </Tooltip>
                <PopoverContent className="light border-gray-200 px-4 py-2">
                  <TextEditorPanel
                    initialText={alt}
                    onSetInitialText={(t) => {
                      props.updateAttributes({
                        alt: t,
                      });
                      setOpenAltText(false);
                    }}
                  />
                </PopoverContent>
              </Popover>
              <Popover open={openLink} onOpenChange={setOpenLink}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost"
                        className="px-2"
                        size="sm"
                        type="button"
                        onClick={() => setOpenLink(true)}
                        aria-label="Image link"
                      >
                        <LinkIcon className="h-4 w-4 " />
                      </Button>
                    </PopoverTrigger>
                  </TooltipTrigger>

                  <TooltipContent>Link</TooltipContent>
                </Tooltip>
                <PopoverContent className="light border-gray-200 px-4 py-2">
                  <LinkEditorPanel
                    initialUrl={externalLink}
                    onSetLink={(u) => {
                      props.updateAttributes({
                        externalLink: u,
                      });
                      setOpenLink(false);
                    }}
                  />
                </PopoverContent>
              </Popover>
            </div>
          </TooltipProvider>
        </PopoverContent>
      </Popover>
    </NodeViewWrapper>
  );
}
