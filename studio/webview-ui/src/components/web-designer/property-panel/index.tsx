/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type React from "react";
import type materials from "../material";
import type { Binding, DataSource, DesignerNode, NodePatch, PropertyValue, Variable } from "../types";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";

import { SETTER_MAP } from "../setter";
import { BindingSelector } from "../ext/binding-selector";

type MaterialAsset = typeof materials.assets[number];

interface PropertyPanelProps {
  asset: MaterialAsset | null | undefined;
  selectedNode: DesignerNode | null;
  onUpdate: (nodeId: string, updates: NodePatch) => void;
  variables?: Variable[];
  dataSources?: DataSource[];
}

// 表单字段组件
const FormField: React.FC<{
  label: string;
  children: React.ReactNode;
}> = ({ label, children }) => (
  <div className="space-y-1.5">
    <Label className="text-xs text-muted-foreground">{label}</Label>
    {children}
  </div>
);

// 属性编辑器工厂
const PropertyEditor: React.FC<{
  attr: MaterialAsset["configure"]["props"][number];
  value: PropertyValue;
  binding?: Binding;
  onChange: (value: PropertyValue, binding?: Binding) => void;
  variables?: Variable[];
  dataSources?: DataSource[];
}> = ({ attr, value, binding, onChange, variables, dataSources }) => {
  const { name, title, setter } = attr;
  const setterName = setter.name;
  const setterProps = "props" in setter ? setter.props : {};

  // 获取对应的 Setter 组件
  const SetterComponent = SETTER_MAP[setterName as keyof typeof SETTER_MAP];

  if (!SetterComponent) {
    return <div className="text-xs text-destructive">未知 Setter</div>;
  }

  // The HTML tag is a renderer choice, so only the material's declared tags may be selected.
  if (name === "as") {
    return <SetterComponent value={value} onChange={onChange} {...setterProps} />;
  }

  return (
    <BindingSelector
      value={value}
      binding={binding}
      onChange={onChange}
      variables={variables}
      dataSources={dataSources}
      setterComponent={SetterComponent}
      setterProps={{
        placeholder: `请输入${title || name}`,
        ...setterProps,
      }}
    />
  );
};

const PropertyPanel: React.FC<PropertyPanelProps> = ({
  asset,
  selectedNode,
  onUpdate,
  variables = [],
  dataSources = [],
}) => {
  if (!selectedNode) {
    return (
      <aside className="w-80 shrink-0 bg-card border-l border-border p-5 hidden sm:flex items-center justify-center text-muted-foreground">
        <div className="text-center">
          <svg
            className="mx-auto h-12 w-12 text-muted-foreground/50 mb-3"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
            />
          </svg>
          <p className="text-sm">请选择一个组件</p>
          <p className="text-xs mt-1 text-muted-foreground/80">点击画布中的组件进行编辑</p>
        </div>
      </aside>
    );
  }

  // Always send a field-level patch. Replacing a stale property bag would
  // silently discard changes to sibling properties made in a different view.
  const { props: localProps = {}, style: localStyle = {}, bindings: localBindings = {} } = selectedNode;
  const configProps = asset?.configure.props ?? [];
  const handlePropChange = (key: string, value: PropertyValue, binding?: Binding) => {
    const patch: NodePatch = {};
    if (binding || localBindings[key]) {
      patch.bindings = { [key]: binding };
    }
    if (!binding && value !== undefined) {
      patch.props = { [key]: value };
    }
    onUpdate(selectedNode.id, patch);
  };
  const handleStyleChange = (key: string, value: string) => {
    onUpdate(selectedNode.id, { style: { [key]: value } });
  };

  return (
    <aside className="h-[42%] w-full shrink-0 bg-card border-t border-border flex flex-col sm:h-full sm:w-80 sm:border-t-0 sm:border-l">
      <div className="flex items-center gap-2 px-4 py-2 sm:block sm:p-5 border-b border-border">
        <h3 className="sm:text-lg font-semibold text-card-foreground">属性设置</h3>
        <p className="text-xs text-muted-foreground sm:mt-1">
          {selectedNode.componentName}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-6">
        <section>
          <h4 className="text-sm font-medium mb-3 text-card-foreground flex items-center">
            <span className="w-1 h-4 bg-blue-500 rounded mr-2" />
            基本信息
          </h4>
          <div className="space-y-3">
            <FormField label="组件ID">
              <Input
                value={selectedNode.id}
                disabled
                className="w-full bg-muted"
              />
            </FormField>
            <FormField label="标题">
              <Input
                value={selectedNode.title ?? ""}
                onChange={(e) =>
                  onUpdate(selectedNode.id, { title: e.target.value })
                }
                placeholder="请输入组件标题"
                className="w-full"
              />
            </FormField>
          </div>
        </section>

        {configProps.length > 0 && (
          <section>
            <h4 className="text-sm font-medium mb-3 text-card-foreground flex items-center">
              <span className="w-1 h-4 bg-green-500 rounded mr-2" />
              组件属性
            </h4>
            <div className="space-y-3">
              {configProps.map(attr => (
                <FormField key={selectedNode.id + "/" + attr.name} label={attr.title || attr.name}>
                  <PropertyEditor
                    attr={attr}
                    value={localProps[attr.name]}
                    binding={localBindings[attr.name]}
                    onChange={(value, binding) =>
                      handlePropChange(attr.name, value, binding)
                    }
                    variables={variables}
                    dataSources={dataSources}
                  />
                </FormField>
              ))}
            </div>
          </section>
        )}

        <section>
          <h4 className="text-sm font-medium mb-3 text-card-foreground flex items-center">
            <span className="w-1 h-4 bg-purple-500 rounded mr-2" />
            样式设置
          </h4>
          <div className="space-y-3">
            <FormField label="宽度">
              <Input
                value={localStyle.width || ""}
                onChange={(e) => handleStyleChange("width", e.target.value)}
                placeholder="auto / 100px / 100%"
                className="w-full"
              />
            </FormField>
            <FormField label="高度">
              <Input
                value={localStyle.height || ""}
                onChange={(e) => handleStyleChange("height", e.target.value)}
                placeholder="auto / 100px / 100%"
                className="w-full"
              />
            </FormField>
            <FormField label="背景颜色">
              <div className="flex gap-2">
                <Input
                  type="color"
                  value={localStyle.backgroundColor || "#ffffff"}
                  onChange={(e) =>
                    handleStyleChange("backgroundColor", e.target.value)
                  }
                  className="w-12 h-9 p-1"
                />
                <Input
                  type="text"
                  value={localStyle.backgroundColor || ""}
                  onChange={(e) =>
                    handleStyleChange("backgroundColor", e.target.value)
                  }
                  placeholder="#ffffff"
                  className="flex-1"
                />
              </div>
            </FormField>
          </div>
        </section>

        <section>
          <h4 className="text-sm font-medium mb-3 text-card-foreground flex items-center">
            <span className="w-1 h-4 bg-orange-500 rounded mr-2" />
            数据预览
          </h4>
          <div className="p-3 bg-muted rounded-lg border border-border">
            <pre className="text-xs text-muted-foreground whitespace-pre-wrap break-words font-mono">
              {JSON.stringify(
                {
                  id: selectedNode.id,
                  title: selectedNode.title,
                  componentName: selectedNode.componentName,
                  props: localProps,
                  style: localStyle,
                  bindings: localBindings,
                },
                null,
                2,
              )}
            </pre>
          </div>
        </section>
      </div>
    </aside>
  );
};

export default PropertyPanel;
