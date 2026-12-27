import { createContext } from "react";

export const ProjectListTargetContext = createContext<(node: HTMLDivElement | null) => void>(
  () => {},
);
