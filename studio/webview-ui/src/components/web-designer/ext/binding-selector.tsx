/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import React, { useState } from "react";
import type { Binding, BindingType, Variable, DataSource, PropertyValue } from "../types";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface BindingSelectorProps {
  value: PropertyValue;
  binding?: Binding;
  onChange: (value: PropertyValue, binding?: Binding) => void;
  variables?: Variable[];
  dataSources?: DataSource[];
  setterComponent: React.ComponentType<any>;
  setterProps?: any;
}

export const BindingSelector: React.FC<BindingSelectorProps> = ({
  value,
  binding,
  onChange,
  variables = [],
  dataSources = [],
  setterComponent: SetterComponent,
  setterProps = {},
}) => {
  // A binding is valid only once its source is selected. Do not submit an
  // incomplete selection or each intermediate character of a variable path.
  const [draft, setDraft] = useState<Binding>();
  const localBinding: Binding = draft ?? binding ?? { type: "static" };
  const mode = localBinding.type;
  const handleModeChange = (type: BindingType) => {
    if (type === mode) {
      return;
    }
    if (type === "static") {
      setDraft(undefined);
      if (binding) {
        onChange(value);
      }
    } else {
      setDraft({ type });
    }
  };
  const updateBinding = (updates: Partial<Binding>) => {
    setDraft(undefined);
    onChange(value, { ...localBinding, ...updates, value });
  };

  const hasBinding = mode !== "static";

  return (
    <div className="space-y-2">
      {/* 绑定模式切换 */}
      <div className="flex gap-1 bg-muted p-1 rounded-md">
        <Button
          variant={mode === "static" ? "default" : "ghost"}
          size="sm"
          className="flex-1 h-7 text-xs"
          onClick={() => handleModeChange("static")}
        >
          静态值
        </Button>
        <Button
          variant={mode === "variable" ? "default" : "ghost"}
          size="sm"
          className="flex-1 h-7 text-xs"
          onClick={() => handleModeChange("variable")}
        >
          变量
        </Button>
        <Button
          variant={mode === "expression" ? "default" : "ghost"}
          size="sm"
          className="flex-1 h-7 text-xs"
          onClick={() => handleModeChange("expression")}
        >
          表达式
        </Button>
        <Button
          variant={mode === "datasource" ? "default" : "ghost"}
          size="sm"
          className="flex-1 h-7 text-xs"
          onClick={() => handleModeChange("datasource")}
        >
          数据源
        </Button>
      </div>

      {/* 绑定配置区域 */}
      <div
        className={cn(
          "border border-border rounded-md p-3",
          hasBinding && "bg-primary/5 border-primary/30"
        )}
      >
        {mode === "static" && (
          <SetterComponent
            value={value}
            onChange={onChange}
            {...setterProps}
          />
        )}

        {mode === "variable" && (
          <div className="space-y-2">
            <Label className="text-xs">选择变量</Label>
            {variables.length > 0 ? (
              <Select
                value={localBinding.variablePath || ""}
                onValueChange={variablePath => updateBinding({ variablePath })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择变量" />
                </SelectTrigger>
                <SelectContent>
                  {variables.map((variable) => (
                    <SelectItem key={variable.id} value={variable.name}>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono bg-muted px-1 rounded">
                          {variable.type}
                        </span>
                        <span>{variable.name}</span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <div className="text-xs text-muted-foreground p-2 bg-muted rounded">
                当前页面没有可用变量
              </div>
            )}

            {localBinding.variablePath && (
              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <span className="font-mono bg-muted px-2 py-1 rounded">
                  {`{{${localBinding.variablePath}}}`}
                </span>
              </div>
            )}
          </div>
        )}

        {mode === "expression" && (
          <div className="space-y-2">
            <Label className="text-xs">表达式</Label>
            <Input
              value={localBinding.expression || ""}
              onChange={event => setDraft({ type: "expression", expression: event.target.value })}
              onBlur={() => {
                if (draft?.expression !== undefined) {
                  updateBinding(draft);
                }
              }}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.currentTarget.blur();
                }
              }}
              placeholder="例如 {{user.name}}"
              className="font-mono text-xs"
            />
            <div className="text-xs text-muted-foreground">
              填写变量路径，例如 {`{{items[0].title}}`}
            </div>
          </div>
        )}

        {mode === "datasource" && (
          <div className="space-y-3">
            <div className="space-y-2">
              <Label className="text-xs">选择数据源</Label>
              {dataSources.length > 0 ? (
                <Select
                  value={localBinding.datasourceId || ""}
                  onValueChange={(id) => {
                    updateBinding({ datasourceId: id });
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择数据源" />
                  </SelectTrigger>
                  <SelectContent>
                    {dataSources.map((ds) => (
                      <SelectItem key={ds.id} value={ds.id}>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono bg-muted px-1 rounded">
                            {ds.type}
                          </span>
                          <span>{ds.name}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="text-xs text-muted-foreground p-2 bg-muted rounded">
                  当前页面没有可用数据源
                </div>
              )}
            </div>

            {localBinding.datasourceId && (
              <div className="space-y-2">
                <Label className="text-xs">数据路径</Label>
                <Input
                  value={localBinding.dataPath || ""}
                  onChange={(e) => {
                    updateBinding({ dataPath: e.target.value });
                  }}
                  placeholder="例如: data.items[0].title"
                  className="font-mono text-xs"
                />
                <div className="text-xs text-muted-foreground">
                  使用点号访问对象属性，方括号访问数组元素
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 绑定预览 */}
      {hasBinding && (
        <div className="text-xs bg-muted p-2 rounded-md font-mono">
          <span className="text-muted-foreground">绑定: </span>
          <span className="text-primary">
            {mode === "variable" && localBinding.variablePath}
            {mode === "expression" && localBinding.expression}
            {mode === "datasource" && [localBinding.datasourceId, localBinding.dataPath].filter(Boolean).join(".")}
          </span>
        </div>
      )}
    </div>
  );
};
