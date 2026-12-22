/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import React, { useMemo } from "react";
import { resolveBinding } from "../../../../../src/pageModel";
import type { DesignerNode, PageSchema } from "../types";
import { findAsset } from "../utils/tools";

/** Use the same page values for design, preview and uncommitted AI proposals. */
export function getBindingContext(page: PageSchema) {
  return {
    variables: Object.fromEntries(page.variables.map(variable => [variable.name, variable.defaultValue])),
    dataSources: Object.fromEntries(page.dataSources.map(source => [source.id, source.config.data])),
  };
}

// 解析节点的所有属性绑定
export const resolveNodeBindings = (
  node: DesignerNode,
  context: {
    variables: Record<string, any>;
    dataSources: Record<string, any>;
  }
): Record<string, any> => {
  const resolvedProps: Record<string, any> = { ...node.props };
  
  for (const [key, binding] of Object.entries(node.bindings ?? {})) {
    if (binding) {
      const value = resolveBinding(binding, context);
      if (value !== undefined) {
        resolvedProps[key] = value;
      }
    }
  }
  if (node.componentName === "Image" || node.componentName === "TextInput") {
    delete resolvedProps.children;
  }

  return resolvedProps;
};

// ============================================
// 2. Renderer 组件（支持绑定）
// ============================================

interface RendererProps {
  /**
   * 设计器产出的 Schema
   */
  schema: DesignerNode | DesignerNode[];
  /**
   * 是否为预览模式（禁用交互）
   */
  preview?: boolean;
  /**
   * 自定义组件映射（可选）
   */
  components?: Record<string, React.ComponentType<any>>;
  /**
   * 渲染错误时的回调
   */
  onError?: (error: Error, node: DesignerNode) => void;
  /**
   * 运行时变量（新增）
   */
  variables?: Record<string, any>;
  /**
   * 运行时数据源（新增）
   */
  dataSources?: Record<string, any>;
}

export const Renderer: React.FC<RendererProps> = ({
  schema,
  preview = false,
  components,
  onError,
  variables = {},
  dataSources = {},
}) => {
  // 创建绑定上下文
  const bindingContext = useMemo(() => ({
    variables,
    dataSources,
  }), [variables, dataSources]);

  // 如果是数组，渲染所有节点
  if (Array.isArray(schema)) {
    return (
      <>
        {schema.map((node) => (
          <NodeRenderer
            key={node.id}
            node={node}
            preview={preview}
            components={components}
            onError={onError}
            bindingContext={bindingContext}
          />
        ))}
      </>
    );
  }

  // 单个节点
  return (
    <NodeRenderer
      node={schema}
      preview={preview}
      components={components}
      onError={onError}
      bindingContext={bindingContext}
    />
  );
};

// ============================================
// 3. NodeRenderer（支持绑定解析）
// ============================================

interface NodeRendererProps {
  node: DesignerNode;
  preview?: boolean;
  components?: Record<string, React.ComponentType<any>>;
  onError?: (error: Error, node: DesignerNode) => void;
  bindingContext: {
    variables: Record<string, any>;
    dataSources: Record<string, any>;
  };
}

const NodeRenderer: React.FC<NodeRendererProps> = ({
  node,
  preview = false,
  components,
  onError,
  bindingContext,
}) => {
  const { id, componentName, style, children, isContainer } = node;

  // 获取组件
  const Component = useMemo(() => {
    // 优先使用自定义组件映射
    if (components && components[componentName]) {
      return components[componentName];
    }

    // 从物料库中查找
    const asset = findAsset(componentName);
    if (asset && asset.library) {
      return asset.library;
    }

    // 未找到组件
    console.error(`Component not found: ${componentName}`);
    return null;
  }, [componentName, components]);

  // 解析属性绑定
  const resolvedProps = useMemo(() => {
    return resolveNodeBindings(node, bindingContext);
  }, [node, bindingContext]);

  // 组件未找到时的错误处理
  if (!Component) {
    const error = new Error(`Component "${componentName}" not found`);
    onError?.(error, node);
    
    return (
      <div
        className="border-2 border-destructive bg-destructive/10 p-4 rounded text-destructive text-sm"
        data-renderer-id={id}
      >
        <strong>组件渲染错误:</strong> {componentName} 未找到
      </div>
    );
  }

  // 错误边界处理
  try {
    // 合并 props 和 style（使用解析后的 props）
    const finalProps: any = {
      ...resolvedProps,
      style: { ...resolvedProps?.style, ...style },
      "data-renderer-id": id, // 添加标识符，方便调试
    };

    // 如果是预览模式，禁用编辑相关的交互
    if (preview) {
      // 禁用内容编辑
      finalProps.contentEditable = false;
      finalProps.suppressContentEditableWarning = true;

      // 禁用拖拽等交互
      finalProps.onDragStart = (e: React.DragEvent) => e.preventDefault();
      finalProps.onDoubleClick = (e: React.MouseEvent) => e.preventDefault();
      finalProps.onContextMenu = (e: React.MouseEvent) => e.preventDefault();

      // 移除表单相关的编辑事件（但保留导航事件）
      const isFormComponent = componentName.toLowerCase().includes("input") ||
                             componentName.toLowerCase().includes("textarea") ||
                             componentName.toLowerCase().includes("select");
      
      if (!isFormComponent && resolvedProps?.onClick) {
        // 对于非表单组件的点击事件，仅保留导航能力
        finalProps.onClick = (e: React.MouseEvent) => {
          const href = resolvedProps?.href;
          if (href) {
            e.preventDefault();
            if (href.startsWith("http")) {
              window.open(href, "_blank");
            } else {
              window.location.href = href;
            }
          }
          // 其他点击事件不执行
        };
      } else if (isFormComponent) {
        // 禁用表单提交
        finalProps.onSubmit = (e: React.FormEvent) => e.preventDefault();
      }
    }

    // An input is a void element. Passing an array of conditional children,
    // even when every item is false, makes React reject a TextInput preview.
    if (!isContainer) {
      return <Component {...finalProps} />;
    }
    return (
      <Component {...finalProps}>
        {children?.map(child => (
          <NodeRenderer
            key={child.id}
            node={child}
            preview={preview}
            components={components}
            onError={onError}
            bindingContext={bindingContext}
          />
        ))}
      </Component>
    );
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    onError?.(err, node);
    
    return (
      <div
        className="border-2 border-destructive bg-destructive/10 p-4 rounded text-destructive text-sm"
        data-renderer-id={id}
      >
        <strong>渲染错误:</strong> {err.message}
      </div>
    );
  }
};

// ============================================
// 4. 错误边界（保持不变）
// ============================================

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
  errorInfo?: React.ErrorInfo;
}

class RenderErrorBoundary extends React.Component<
  { children: React.ReactNode; fallback?: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("Renderer Error:", error, errorInfo);
    this.setState({ errorInfo });
  }

  override render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="border-2 border-destructive bg-destructive/10 p-4 rounded text-destructive">
          <h3 className="font-bold mb-2">渲染出错</h3>
          <p className="text-sm">{this.state.error?.message}</p>
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer hover:text-destructive/80">详细信息</summary>
            <pre className="mt-2 overflow-auto p-2 bg-muted rounded text-muted-foreground">
              {this.state.errorInfo?.componentStack}
            </pre>
          </details>
        </div>
      );
    }

    return this.props.children;
  }
}

export const SafeRenderer: React.FC<
  RendererProps & { fallback?: React.ReactNode }
> = ({ fallback, ...props }) => {
  return (
    <RenderErrorBoundary fallback={fallback}>
      <Renderer {...props} />
    </RenderErrorBoundary>
  );
};
