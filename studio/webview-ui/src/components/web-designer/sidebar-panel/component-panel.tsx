/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from "@/components/ui/button";
import type { ComponentTemplate } from "../types";
import materials, { nativeComponentDragMimeType } from "../material";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui/tabs";
import Collapsible from "../../ui/collapsible";
import { cn } from "@/lib/utils";

/** Use the same native drag payload for the palette and the canvas drop target. */
const ComponentPanel: React.FC<{
  onInsert: (template: ComponentTemplate) => void;
}> = ({ onInsert }) => {
  const templates = materials.categories;
  return (
    <div className="w-full h-full min-w-0 bg-background flex flex-col">
      {/* Header */}
      <div className="p-4 border-b border-border bg-muted/30">
        <h3 className="text-sm font-semibold text-foreground">组件库</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          拖到画布或双击插入
        </p>
      </div>

      <Tabs
        defaultValue={templates[0]?.type}
        className="flex-1 overflow-hidden"
      >
        {/* Tabs */}
        <div className="px-3 pt-3">
          <TabsList className="w-full bg-muted/50">
            {templates.map((template) => (
              <TabsTrigger
                key={template.type}
                value={template.type}
                className="flex-1 text-xs data-[state=active]:bg-background"
              >
                {template.title}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto px-2 pb-4">
          {templates.map((template) => (
            <TabsContent
              key={template.type}
              value={template.type}
              className="mt-3 space-y-3"
            >
              {template.children.map(group => (
                <Collapsible
                  key={group.type}
                  defaultValue
                  content={
                    <div
                      className={cn(
                        "mt-1",
                        "grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]",
                        "gap-x-2 gap-y-1.5"
                      )}
                    >
                      {group.children.flatMap(com =>
                        com.snippet.snippets.map(
                          (snippet: ComponentTemplate) => (
                            <DraggableComponentItem
                              key={snippet.id}
                              template={snippet}
                              title={com.asset.title}
                              subtitle={
                                snippet.title !== com.asset.title
                                  ? snippet.title
                                  : undefined
                              }
                              onInsert={() => onInsert(snippet)}
                            />
                          )
                        )
                      )}
                    </div>
                  }
                >
                  {/* Group Header */}
                  <div
                    className={cn(
                      "flex items-center justify-between",
                      "px-2 py-1.5 rounded-md",
                      "text-xs font-medium text-muted-foreground",
                      "cursor-pointer transition-colors",
                      "hover:bg-accent/50"
                    )}
                  >
                    <span>{group.title}</span>
                    <span className="text-[10px]">
                      {group.children.reduce(
                        (acc, com) =>
                          acc + com.snippet.snippets.length,
                        0
                      )}
                    </span>
                  </div>
                </Collapsible>
              ))}
            </TabsContent>
          ))}
        </div>
      </Tabs>
    </div>
  );
};

/* ================= Item ================= */

const DraggableComponentItem: React.FC<{
  template: ComponentTemplate;
  title: string;
  subtitle?: string;
  onInsert: () => void;
}> = ({ template, title, subtitle, onInsert }) => {
  return (
    <Button size="tool" variant="tool"
      type="button"
      draggable
      onDragStart={event => {
        const payload = JSON.stringify({ snippetId: template.id });
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(nativeComponentDragMimeType, payload);
        event.dataTransfer.setData("text/plain", payload);
      }}
      onDoubleClick={onInsert}
      onClick={event => {
        if (event.detail === 0) {
          onInsert();
        }
      }}
      className={cn(
        "group flex items-center gap-1.5",
        "px-2 py-1.5 rounded-md",
        "bg-background",
        "cursor-move transition-colors",
        "ring-1 ring-border/30",
        "hover:bg-accent/50 hover:ring-border/50",
        "text-left active:opacity-50"
      )}
    >
      {/* Drag Handle */}
      <span aria-hidden="true" className="material-icon gripper h-3.5 w-3.5 text-muted-foreground shrink-0" />

      {/* Icon */}
      <div className="flex items-center justify-center h-6 w-6 rounded bg-muted text-muted-foreground shrink-0">
        <span aria-hidden="true" className="material-icon extensions h-3.5 w-3.5" />
      </div>

      {/* Text */}
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-foreground truncate">
          {title}
        </div>
        {subtitle && (
          <div className="text-[10px] text-muted-foreground truncate">
            {subtitle}
          </div>
        )}
      </div>
    </Button>
  );
};

export default ComponentPanel;
