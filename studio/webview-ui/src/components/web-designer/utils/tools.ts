import { customAlphabet } from "nanoid";
export { findNode, findParentNodeId } from "../../../../../src/pageModel";
import materials from "../material";

export const generateId = customAlphabet(
  "abcdefghijklmnopqrstuvwxyz0123456789",
  12
);

export const generateNodeId = () => `node_${generateId()}`;

export const findAsset = (componentName: string) => {
  const { assets } = materials;
  return assets.find((asset: any) => asset.componentName === componentName);
};
