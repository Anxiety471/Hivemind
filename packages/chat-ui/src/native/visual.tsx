import type { ColorTokens, ResolvedAppearance } from "@rakazo/ui-tokens";
import type { ComponentType, ReactNode } from "react";
import { createContext, useContext } from "react";
import { DiagramSurfaceContext } from "./code";

export type VisualFrameProps = {
  source: string;
  palette: ColorTokens;
  colorScheme: ResolvedAppearance;
  /** The code block, for the app to show while the visual draws or when it cannot. */
  fallback: ReactNode;
};

/**
 * Draws a ```visual fence. The app supplies the frame (a sandboxed WebView); without one, a fence
 * stays a code block.
 */
export const VisualFrameContext = createContext<ComponentType<VisualFrameProps> | null>(null);

/** A ```visual fence: the app's frame once the reply has finished, the code block until then. */
export function VisualFence({ source, fallback }: { source: string; fallback: ReactNode }) {
  const Frame = useContext(VisualFrameContext);
  const { streaming, palette, colorScheme } = useContext(DiagramSurfaceContext);
  // A streaming reply may still be writing the fence, so it reads as code until the reply ends.
  if (!Frame || streaming || !source.trim()) return fallback;
  return <Frame source={source} palette={palette} colorScheme={colorScheme} fallback={fallback} />;
}
