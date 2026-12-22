/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Switch as Com } from "./switch";

const asset = {
  title: "开关",
  componentName: "Switch",
  library: Com,
  configure: {
    component: {
      isContainer: false,
    },
    props: [
      {
        name: "checked",
        title: "选中状态",
        setter: {
          name: "SwitchSetter",
          props: {
            placeholder: "是否选中",
          },
        },
      },
      {
        name: "disabled",
        title: "禁用状态",
        setter: {
          name: "SwitchSetter",
          props: {
            placeholder: "是否禁用",
          },
        },
      },
    ],
    supports: {
      style: true,
      loop: true,
    },
  },
};

const snippet = {
  snippets: [
    {
      id: "switch",
      title: "开关",
      screenshot: "ri-toggle-line",
      schema: {
        componentName: "Switch",
        props: {
          checked: false,
          disabled: false,
        },
      },
    },
  ],
};

export const Switch = { asset, snippet };
