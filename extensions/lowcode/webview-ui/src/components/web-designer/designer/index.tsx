/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo, type DragEvent, type MouseEvent as ReactMouseEvent, type WheelEvent as ReactWheelEvent } from "react";
import { DndProvider, useDragDropManager } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type {
  DesignerNode,
  DropResult,
  NodePatch,
  PageOperation,
  PageSchema,
  ViewMode,
} from "../types";
import materials, { nativeComponentDragMimeType } from "../material";
import { findAsset, findNode, findParentNodeId, generateNodeId } from "../utils/tools";
import { NodeSelector } from "../node-selector";
import { NodeItem } from "./node-item";
import { PositionIndicator } from "../position-indicator";
import type { PageDocument } from "../../../pageDocument";
import { copyNode, useClipboard } from "../hooks/use-clipboard";
import { getDropResult, getPlacement } from "./drop";
import { getBindingContext, SafeRenderer } from "../renderer";
import PropertyPanel from "../property-panel";

const { snippets } = materials;
// Keep the document at 100% scale. The sheet reflows with the editor split,
// and manual pan/zoom continues to use the viewport as its coordinate origin.
const initialPanOffset = { x: 20, y: 20 };

interface DesignerProps {
  schema: PageSchema;
  editor: PageDocument;
  vscode: Pick<ReturnType<typeof acquireVsCodeApi>, "postMessage">;
}

/**
 * 必须在 DndProvider 内挂载：任意拖拽结束（释放、取消、放回不可投放处）时清空插入线状态。
 */
function ClearDropIndicatorOnDragEnd({
  setDropInfo,
}: {
  setDropInfo: React.Dispatch<React.SetStateAction<DropResult | null>>;
}) {
  const manager = useDragDropManager();
  const wasDraggingRef = useRef(false);

  useEffect(() => {
    const monitor = manager.getMonitor();
    return monitor.subscribeToStateChange(() => {
      const dragging = monitor.isDragging();
      if (wasDraggingRef.current && !dragging) {
        setDropInfo(null);
      }
      wasDraggingRef.current = dragging;
    });
  }, [manager, setDropInfo]);

  return null;
}

/** Keep only interaction state in React. Document edits, AI updates and undo all replace the page tree. */
export default function Designer({ schema, editor, vscode }: DesignerProps) {
  const items = schema.components;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedNode = useMemo(
    () => selectedId ? findNode(selectedId, items) ?? null : null,
    [items, selectedId]
  );
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [dropInfo, setDropInfo] = useState<DropResult | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>("design");
  const [zoom, setZoom] = useState(100);
  const [viewportTool, setViewportTool] = useState<"select" | "pan">("select");
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [panOffset, setPanOffset] = useState(initialPanOffset);

  const canvasRef = useRef<HTMLDivElement>(null);
  const panSessionRef = useRef<{
    lastClientX: number;
    lastClientY: number;
  } | null>(null);
  const viewportPanDeltaRef = useRef({ x: 0, y: 0 });
  const viewportPanRafRef = useRef<number | null>(null);
  const viewportPanIdleTimerRef = useRef<number | null>(null);
  const viewportZoomIdleTimerRef = useRef<number | null>(null);
  const [isViewportPanning, setIsViewportPanning] = useState(false);
  const [isWheelZooming, setIsWheelZooming] = useState(false);

  const dropContextContainerId = useMemo(() => {
    if (!dropInfo?.id) return null;
    if (dropInfo.position === "inside") return null;
    return findParentNodeId(items, dropInfo.id);
  }, [dropInfo, items]);

  const dropHintLabel = useMemo(() => {
    if (!dropInfo?.id) return null;
    const lbl = (n: DesignerNode | undefined) =>
      n?.title || n?.componentName || n?.id || "";
    const self = findNode(dropInfo.id, items);
    if (dropInfo.position === "inside") {
      return `放入容器内：${lbl(self)}`;
    }
    const pid = findParentNodeId(items, dropInfo.id);
    if (pid) {
      return `仍在父容器「${lbl(findNode(pid, items))}」内 · 蓝线为插入位置`;
    }
    return `在「${lbl(self)}」附近插入`;
  }, [dropInfo, items]);

  const selectedAsset = useMemo(() => {
    if (!selectedNode) return null;
    return findAsset(selectedNode.componentName);
  }, [selectedNode]);

  const isPanToolActive = viewportTool === "pan" || spacePanActive;
  const hideSelectionAffordance = isViewportPanning || !!dropInfo;
  const hideHoverAffordance = hideSelectionAffordance || isWheelZooming;

  useEffect(() => {
    vscode.postMessage({
      command: "viewportState",
      payload: {
        tool: viewportTool,
        panActive: viewportTool === "pan",
        zoom,
      },
    });
  }, [viewportTool, vscode, zoom]);

  const setBoundedZoom = useCallback((nextZoom: number) => {
    setZoom(Math.min(200, Math.max(10, Math.round(nextZoom))));
  }, []);

  const queueViewportPan = useCallback((deltaX: number, deltaY: number) => {
    if (!deltaX && !deltaY) return;

    viewportPanDeltaRef.current.x += deltaX;
    viewportPanDeltaRef.current.y += deltaY;
    setIsViewportPanning(true);

    if (viewportPanRafRef.current === null) {
      viewportPanRafRef.current = requestAnimationFrame(() => {
        const delta = viewportPanDeltaRef.current;
        viewportPanDeltaRef.current = { x: 0, y: 0 };
        viewportPanRafRef.current = null;

        setPanOffset((prev) => ({
          x: prev.x + delta.x,
          y: prev.y + delta.y,
        }));
      });
    }

    if (viewportPanIdleTimerRef.current !== null) {
      window.clearTimeout(viewportPanIdleTimerRef.current);
    }
    viewportPanIdleTimerRef.current = window.setTimeout(() => {
      setIsViewportPanning(false);
      viewportPanIdleTimerRef.current = null;
    }, 80);
  }, []);

  const zoomViewportAtPoint = useCallback(
    (nextZoom: number, point: { clientX: number; clientY: number }) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        setBoundedZoom(nextZoom);
        return;
      }

      const boundedZoom = Math.min(200, Math.max(10, Math.round(nextZoom)));
      if (boundedZoom === zoom) return;

      const canvasRect = canvas.getBoundingClientRect();
      const oldScale = zoom / 100;
      const nextScale = boundedZoom / 100;
      const pointerX = point.clientX - canvasRect.left;
      const pointerY = point.clientY - canvasRect.top;
      const worldX = (pointerX - panOffset.x) / oldScale;
      const worldY = (pointerY - panOffset.y) / oldScale;

      setZoom(boundedZoom);
      setPanOffset({
        x: pointerX - worldX * nextScale,
        y: pointerY - worldY * nextScale,
      });
    },
    [panOffset, setBoundedZoom, zoom]
  );

  const resetViewport = useCallback(() => {
    setPanOffset(initialPanOffset);
    setBoundedZoom(100);
  }, [setBoundedZoom]);

  const bindingContext = useMemo(() => getBindingContext(schema), [schema]);
  const { entry, setEntry } = useClipboard();

  /** Commit exactly one model operation per gesture, including cut-and-paste moves. */
  const apply = useCallback((operation: PageOperation) => {
    try {
      editor.edit([operation]);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [editor]);

  // ============================================
  // 画布交互监听
  // ============================================

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleMouseMove = (e: globalThis.MouseEvent) => {
      if (isPanToolActive || isPanning || hideHoverAffordance) {
        setHoveredNodeId(null);
        return;
      }

      const el = document.elementFromPoint(e.clientX, e.clientY);
      const nodeId = el
        ?.closest?.("[data-node-id]")
        ?.getAttribute("data-node-id");
      setHoveredNodeId(nodeId || null);
    };

    const handleClickCapture = (e: globalThis.MouseEvent) => {
      if (isPanToolActive) {
        return;
      }

      const el = e.target as HTMLElement;
      const nodeEl = el.closest?.("[data-node-id]");
      const id = nodeEl?.getAttribute("data-node-id");

      setSelectedId(id ?? null);
    };

    canvas.addEventListener("mousemove", handleMouseMove, { capture: true });
    canvas.addEventListener("click", handleClickCapture, { capture: true });

    return () => {
      canvas.removeEventListener("mousemove", handleMouseMove, {
        capture: true,
      });
      canvas.removeEventListener("click", handleClickCapture, {
        capture: true,
      });
    };
  }, [viewMode, isPanToolActive, isPanning, hideHoverAffordance]);

  /** Double-click and paste insert inside a selected container or after a selected leaf. */
  const placeNode = useCallback((item: DesignerNode | string, target?: DropResult) => {
    const destination: DropResult = target ?? {
      id: selectedNode?.id ?? "root",
      position: !selectedNode || selectedNode.isContainer ? "inside" : "right",
    };
    setDropInfo(null);
    if (typeof item === "string" && destination.id === item) {
      return false;
    }
    const position = getPlacement(items, destination, typeof item === "string" ? item : undefined);
    const success = typeof item === "string"
      ? apply({ type: "move", id: item, ...position })
      : apply({ type: "insert", node: item, ...position });
    if (success) {
      setSelectedId(typeof item === "string" ? item : item.id);
    }
    return success;
  }, [apply, items, selectedNode]);

  const insertSnippet = useCallback((snippetId: string, target?: DropResult) => {
    const template = snippets.find(snippet => snippet.id === snippetId);
    if (!template) {
      toast.error(`找不到组件模板 ${snippetId}`);
      return;
    }
    const { schema: templateSchema, title } = template;
    const { isContainer } = findAsset(templateSchema.componentName)!.configure.component;
    placeNode({
      ...templateSchema,
      id: generateNodeId(),
      title,
      isContainer,
      ...(isContainer && { children: [] }),
    }, target);
  }, [placeNode]);

  const calculateNativeComponentDropResult = useCallback((event: DragEvent<HTMLDivElement>) => {
    const canvas = event.currentTarget;
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-node-id]");
    const element = hit && canvas.contains(hit) ? hit : canvas.querySelector<HTMLElement>('[data-node-id="root"]');
    if (!element) {
      return null;
    }
    const node = findNode(element.dataset.nodeId!, items);
    return node ? getDropResult(node, element, { x: event.clientX, y: event.clientY }) : null;
  }, [items]);

  const handleNativeComponentDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(nativeComponentDragMimeType)) {
      // The HTML5 backend owns tree moves and otherwise overrides dropEffect
      // for unrecognised types at the window. Palette drops are native copies.
      event.stopPropagation();
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      const result = calculateNativeComponentDropResult(event);
      setDropInfo(result);
      setHoveredNodeId(result?.id ?? null);
    }
  }, [calculateNativeComponentDropResult]);

  const handleNativeComponentDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropInfo(null);
    }
  }, []);

  const handleNativeComponentDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
    const raw = event.dataTransfer.getData(nativeComponentDragMimeType);
    if (!raw) return;

    event.preventDefault();

    try {
      const payload = JSON.parse(raw) as { snippetId?: string };
      if (!payload.snippetId) return;

      const result = calculateNativeComponentDropResult(event);
      if (result) {
        insertSnippet(payload.snippetId, result);
      }
    } catch (error) {
      console.error("[WigglyCode] Invalid component drag payload:", error);
      toast.error("组件拖拽数据无效");
    }
  }, [calculateNativeComponentDropResult, insertSnippet]);

  const updateNode = useCallback((id: string, patch: NodePatch) => {
    apply({ type: "update", id, patch });
  }, [apply]);

  const handleResize = useCallback((id: string, style: { width?: string; height?: string }) => {
    updateNode(id, { style });
  }, [updateNode]);

  const handleShare = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(schema, null, 2));
      toast.success("页面内容已复制到剪贴板");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [schema]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (editor.reviewing || viewMode !== "design" || event.isComposing || target.matches("input, textarea, select") || target.isContentEditable) {
        return;
      }
      if (event.key === "Escape") {
        setSelectedId(null);
        setViewportTool("select");
        setSpacePanActive(false);
      }
      if (event.code === "Space") {
        event.preventDefault();
        setSpacePanActive(true);
      }
      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && key === "v" && entry) {
        event.preventDefault();
        if (entry.operation === "copy") {
          placeNode(copyNode(entry.node));
        } else if (placeNode(entry.id)) {
          setEntry(undefined);
        }
      }
      if (!selectedNode || selectedNode.id === "root") {
        return;
      }
      if (event.key === "Delete") {
        event.preventDefault();
        if (apply({ type: "remove", id: selectedNode.id })) {
          setSelectedId(null);
        }
      }
      if (modifier && (key === "c" || key === "x")) {
        event.preventDefault();
        setEntry(key === "c" ? { operation: "copy", node: selectedNode } : { operation: "cut", id: selectedNode.id });
        toast.success(key === "c" ? "已复制" : "已剪切");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [apply, editor, entry, placeNode, selectedNode, setEntry, viewMode]);

  useEffect(() => {
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setSpacePanActive(false);
      }
    };
    const handleWindowBlur = () => {
      setSpacePanActive(false);
      panSessionRef.current = null;
      setIsPanning(false);
    };

    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, []);

  const handleViewportMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!isPanToolActive || event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    panSessionRef.current = {
      lastClientX: event.clientX,
      lastClientY: event.clientY,
    };
    setIsPanning(true);
    setIsViewportPanning(true);
  }, [isPanToolActive]);

  useEffect(() => {
    if (!isPanning) return;

    const handleMouseMove = (event: globalThis.MouseEvent) => {
      const session = panSessionRef.current;
      if (!session) return;

      queueViewportPan(
        event.clientX - session.lastClientX,
        event.clientY - session.lastClientY
      );
      panSessionRef.current = {
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      };
    };

    const handleMouseUp = () => {
      panSessionRef.current = null;
      setIsPanning(false);
      setIsViewportPanning(false);
      if (viewportPanIdleTimerRef.current !== null) {
        window.clearTimeout(viewportPanIdleTimerRef.current);
        viewportPanIdleTimerRef.current = null;
      }
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);

    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isPanning, queueViewportPan]);

  const handleViewportWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (viewMode !== "design") return;

      const shouldZoom = event.metaKey || event.ctrlKey || event.altKey;

      event.preventDefault();
      event.stopPropagation();

      if (!shouldZoom) {
        queueViewportPan(-event.deltaX, -event.deltaY);
        return;
      }

      setIsWheelZooming(true);
      if (viewportZoomIdleTimerRef.current !== null) {
        window.clearTimeout(viewportZoomIdleTimerRef.current);
      }
      viewportZoomIdleTimerRef.current = window.setTimeout(() => {
        setIsWheelZooming(false);
        viewportZoomIdleTimerRef.current = null;
      }, 100);

      const direction = event.deltaY > 0 ? -1 : 1;
      const factor = direction > 0 ? 1.08 : 0.92;
      zoomViewportAtPoint(zoom * factor, {
        clientX: event.clientX,
        clientY: event.clientY,
      });
    },
    [queueViewportPan, viewMode, zoom, zoomViewportAtPoint]
  );

  useEffect(() => {
    return () => {
      if (viewportPanRafRef.current !== null) {
        cancelAnimationFrame(viewportPanRafRef.current);
      }
      if (viewportPanIdleTimerRef.current !== null) {
        window.clearTimeout(viewportPanIdleTimerRef.current);
      }
      if (viewportZoomIdleTimerRef.current !== null) {
        window.clearTimeout(viewportZoomIdleTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const handleMessage = (event: MessageEvent<{ command?: string; payload?: { snippetId?: string } }>) => {
      if (editor.reviewing) return;
      switch (event.data?.command) {
        case "designMode":
          setViewMode("design");
          break;
        case "previewMode":
          setViewMode("preview");
          break;
        case "codeMode":
          setViewMode("code");
          break;
        case "selectTool":
          setViewMode("design");
          setViewportTool("select");
          setSpacePanActive(false);
          setHoveredNodeId(null);
          break;
        case "panTool":
          setViewMode("design");
          setViewportTool((current) => current === "pan" ? "select" : "pan");
          setSpacePanActive(false);
          setHoveredNodeId(null);
          break;
        case "zoomOut":
          setViewMode("design");
          {
            const rect = canvasRef.current?.getBoundingClientRect();
            zoomViewportAtPoint(zoom - 10, {
              clientX: rect ? rect.left + rect.width / 2 : window.innerWidth / 2,
              clientY: rect ? rect.top + rect.height / 2 : window.innerHeight / 2,
            });
          }
          break;
        case "zoomIn":
          setViewMode("design");
          {
            const rect = canvasRef.current?.getBoundingClientRect();
            zoomViewportAtPoint(zoom + 10, {
              clientX: rect ? rect.left + rect.width / 2 : window.innerWidth / 2,
              clientY: rect ? rect.top + rect.height / 2 : window.innerHeight / 2,
            });
          }
          break;
        case "resetViewport":
          setViewMode("design");
          resetViewport();
          break;
        case "share":
          void handleShare();
          break;
        case "insertComponent":
          if (event.data.payload?.snippetId) {
            setViewMode("design");
            insertSnippet(event.data.payload.snippetId);
          }
          break;
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [editor, handleShare, insertSnippet, resetViewport, zoom, zoomViewportAtPoint]);

  // ============================================
  // 预览模式 UI
  // ============================================

  if (viewMode === "preview") {
    return (
      <div className="h-screen flex flex-col bg-background text-foreground overflow-hidden">
        <div className="flex-1 overflow-auto p-4 sm:p-8 bg-muted/20">
          <div className="mx-auto bg-card rounded-lg shadow-xl p-4 sm:p-6 min-h-full max-w-6xl">
            <SafeRenderer
              schema={items}
              preview={true}
              variables={bindingContext.variables}
              dataSources={bindingContext.dataSources}
              onError={(error, node) => {
                console.error(`[Preview] Error in ${node.componentName}:`, error);
                toast.error(`预览错误: ${node.componentName}`);
              }}
            />
          </div>
        </div>
      </div>
    );
  }

  // ============================================
  // 代码模式 UI
  // ============================================

  if (viewMode === "code") {
    return (
      <div className="h-screen flex flex-col bg-background text-foreground overflow-hidden">
        <div className="flex-1 overflow-auto p-4 sm:p-8 bg-muted/20">
          <pre className="bg-card text-sm font-mono p-6 rounded-lg border max-w-6xl mx-auto">
            <code>{JSON.stringify(schema, null, 2)}</code>
          </pre>
        </div>
      </div>
    );
  }

  return (
    <DndProvider backend={HTML5Backend}>
      <ClearDropIndicatorOnDragEnd setDropInfo={setDropInfo} />
      <div className="h-screen flex flex-col bg-background text-foreground overflow-hidden">
        <div className="flex-1 flex flex-col sm:flex-row overflow-hidden">
          <main className="min-h-0 min-w-0 flex-1 relative bg-background flex flex-col overflow-hidden">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2">
              <h1 className="truncate font-medium" title={schema.meta.name}>{schema.meta.name}</h1>
              <span className="text-xs text-muted-foreground tabular-nums">{zoom}%</span>
            </header>
            <div
              ref={canvasRef}
              onMouseDownCapture={handleViewportMouseDown}
              onWheel={handleViewportWheel}
              onDragOver={handleNativeComponentDragOver}
              onDragLeave={handleNativeComponentDragLeave}
              onDrop={handleNativeComponentDrop}
              className={cn(
                "flex-1 overflow-hidden custom-scrollbar relative select-none",
                isPanToolActive && !isPanning && "cursor-grab",
                isPanning && "cursor-grabbing"
              )}
              style={{
                backgroundImage:
                  "radial-gradient(var(--vscode-editorWhitespace-foreground) 1px, transparent 1px)",
                backgroundSize: "24px 24px",
              }}
            >
              <div data-design-surface
                className={cn(
                  "absolute top-0 left-0 bg-card p-4 ring-1 ring-border",
                  !isViewportPanning && "transition-transform duration-150"
                )}
                style={{
                  width: `calc(100% - ${2 * initialPanOffset.x}px)`,
                  maxWidth: "1200px",
                  minHeight: `calc(100% - ${2 * initialPanOffset.y}px)`,
                  transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom / 100})`,
                  transformOrigin: "top left",
                }}
              >
                {items.map(item => (
                  <NodeItem
                    key={item.id}
                    item={item}
                    onDrop={placeNode}
                    onHover={setDropInfo}
                    bindingContext={bindingContext}
                  />
                ))}
              </div>

              {/* Overlay 高亮层 */}
              <div className="absolute inset-0 pointer-events-none">
                {!hideHoverAffordance && !isPanToolActive && hoveredNodeId && findNode(hoveredNodeId, items) && hoveredNodeId !== selectedNode?.id && (
                  <NodeSelector nodeId={hoveredNodeId} canvasRef={canvasRef} />
                )}
                {!hideSelectionAffordance && selectedNode && (
                  <NodeSelector
                    nodeId={selectedNode.id}
                    canvasRef={canvasRef}
                    zoom={zoom}
                    isSelected
                    onResize={handleResize}
                  />
                )}
                {dropContextContainerId && (
                  <PositionIndicator
                    variant="context"
                    canvasRef={canvasRef}
                    nodeId={dropContextContainerId}
                    position="inside"
                  />
                )}
                {dropInfo?.id && (
                  <PositionIndicator
                    canvasRef={canvasRef}
                    nodeId={dropInfo.id}
                    position={dropInfo.position}
                  />
                )}
                {dropHintLabel && (
                  <div
                    className="pointer-events-none absolute bottom-3 left-1/2 z-[1001] max-w-[min(28rem,90%)] -translate-x-1/2 rounded-md border border-border bg-popover/95 px-3 py-2 text-center text-xs text-popover-foreground shadow-md"
                  >
                    {dropHintLabel}
                  </div>
                )}
              </div>
            </div>
          </main>

          <PropertyPanel
            asset={selectedAsset}
            selectedNode={selectedNode}
            onUpdate={updateNode}
            variables={schema.variables}
            dataSources={schema.dataSources}
          />
        </div>
      </div>
    </DndProvider>
  );
}
