import { NodeViewProps, NodeViewWrapper, ReactRenderer } from "@tiptap/react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@usesend/ui/src/popover";
import { cn } from "@usesend/ui/lib/utils";
import { Input } from "@usesend/ui/src/input";
import { Button } from "@usesend/ui/src/button";
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { SuggestionOptions } from "@tiptap/suggestion";
import tippy, { GetReferenceClientRect } from "tippy.js";
import { CheckIcon, TriangleAlert } from "lucide-react";

export interface VariableOptions {
  id: string;
  name: string;
  fallback: string;
}

export const VariableList = forwardRef((props: any, ref) => {
  const [selectedIndex, setSelectedIndex] = useState(0);

  const selectItem = (index: number) => {
    const item = props.items[index];

    if (item) {
      props.command({ id: item, name: item, fallback: "" });
    }
  };

  useEffect(() => setSelectedIndex(0), [props.items]);

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }: { event: KeyboardEvent }) => {
      if (!props.items.length) return false;
      if (event.key === "ArrowUp") {
        setSelectedIndex(
          (selectedIndex + props.items.length - 1) % props.items.length
        );
        return true;
      }

      if (event.key === "ArrowDown") {
        setSelectedIndex((selectedIndex + 1) % props.items.length);
        return true;
      }

      if (event.key === "Enter") {
        selectItem(selectedIndex);
        return true;
      }

      return false;
    },
  }));

  return (
    <div className="z-50 h-auto min-w-[128px] rounded-md border border-gray-200 bg-white p-1 shadow-md transition-all">
      {props?.items?.length ? (
        props?.items?.map((item: string, index: number) => (
          <button
            type="button"
            key={index}
            onClick={() => selectItem(index)}
            className={cn(
              "flex w-full space-x-2 rounded-md px-2 py-1 text-left text-sm text-gray-900 hover:bg-gray-100",
              index === selectedIndex ? "bg-gray-200" : "bg-white"
            )}
          >
            {item}
          </button>
        ))
      ) : (
        <div className="px-2 py-1 text-sm text-gray-900">No result</div>
      )}
      {props.helperText ? (
        <div className="px-2 pt-1 text-[11px] text-gray-400">
          {props.helperText}
        </div>
      ) : null}
    </div>
  );
});

VariableList.displayName = "VariableList";

export function getVariableSuggestions(
  getVariables: () => { variables?: string[]; helperText?: string } = () => ({})
): Omit<SuggestionOptions, "editor"> {
  const matches = (query: string) =>
    [
      ...new Set([
        ...(getVariables().variables ?? []),
        ...(query ? [query] : []),
      ]),
    ]
      .filter((item) => item.toLowerCase().startsWith(query.toLowerCase()))
      .slice(0, 10);
  return {
    items: ({ query }) => matches(query),

    render: () => {
      let component: ReactRenderer<any>;
      let query = "";
      let popup: InstanceType<any> | null = null;
      let detach: (() => void) | undefined;

      return {
        onStart: (props) => {
          query = props.query;
          component = new ReactRenderer(VariableList, {
            props,
            editor: props.editor,
          });
          const dom = props.editor.view.dom;
          const refresh = () =>
            component.updateProps({
              items: matches(query),
              helperText: getVariables().helperText,
            });
          refresh();
          dom.addEventListener("variablesChanged", refresh);
          detach = () => dom.removeEventListener("variablesChanged", refresh);

          if (!props.clientRect) {
            return;
          }

          popup = tippy("body", {
            getReferenceClientRect: props.clientRect as GetReferenceClientRect,
            appendTo: () => document.body,
            content: component.element,
            showOnCreate: true,
            interactive: true,
            trigger: "manual",
            placement: "bottom-start",
          });
        },

        onUpdate(props) {
          query = props.query;
          component.updateProps({
            ...props,
            helperText: getVariables().helperText,
          });

          if (!props.clientRect) {
            return;
          }

          popup?.[0]?.setProps({
            getReferenceClientRect: props.clientRect as GetReferenceClientRect,
          });
        },

        onKeyDown(props) {
          if (!popup?.[0]?.state.isVisible) return false;
          if (props.event.key === "Escape") {
            popup?.[0].hide();

            return true;
          }

          return component.ref?.onKeyDown(props);
        },

        onExit() {
          detach?.();
          popup?.[0]?.destroy();
          popup = null;
          component?.destroy();
        },
      };
    },
  };
}

export function VariableComponent(props: NodeViewProps) {
  const { id, name, fallback } = props.node.attrs as VariableOptions;
  const [fallbackValue, setFallbackValue] = useState(fallback ?? "");
  useEffect(() => setFallbackValue(fallback ?? ""), [fallback]);
  const [open, setOpen] = useState(false);
  const { getPos, editor } = props;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    props.updateAttributes({
      fallback: fallbackValue,
    });
    setOpen(false);
  };

  return (
    <NodeViewWrapper
      className={`react-component inline-block ${
        props.selected && "ProseMirror-selectednode"
      }`}
      draggable="false"
      data-drag-handle=""
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              "inline-flex items-center justify-center rounded-md text-sm gap-1 ring-offset-white transition-colors",
              "px-2 border border-gray-300 shadow-sm  cursor-pointer text-foreground/80"
            )}
            onClick={(e) => {
              e.preventDefault();

              const pos = getPos();
              editor.commands.setNodeSelection(pos);

              setOpen(true);
            }}
          >
            <span>{`{{${name ?? id}}}`}</span>
            {!fallback ? (
              <TriangleAlert className="w-3 h-3 text-orange-400" />
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="top"
          className="space-y-2 light border-gray-200"
          sideOffset={10}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <form onSubmit={handleSubmit} className="flex gap-2 items-center">
            <Input
              aria-label="Fallback value"
              placeholder="Fallback value"
              value={fallbackValue}
              onChange={(e) => {
                setFallbackValue(e.target.value);
              }}
              autoFocus
            />
            <Button
              aria-label="Save fallback"
              variant="silent"
              size="sm"
              className="px-1"
              type="submit"
            >
              <CheckIcon className="h-4 w-4" />
            </Button>
          </form>
          <div className="text-sm text-muted-foreground">
            Fallback value will be used if the variable value is empty.
          </div>
        </PopoverContent>
      </Popover>
    </NodeViewWrapper>
  );
}
