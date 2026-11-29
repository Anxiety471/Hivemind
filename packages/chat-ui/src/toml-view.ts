import { useEffect, useState } from "react";
import type { ValueView } from "./data-view";
import { dataViewFromValue } from "./data-view";

/**
 * A TOML document as a view. Its parser loads only when a document needs it; a document that does
 * not parse gives null, so the caller keeps showing the text.
 */
export async function loadTomlView(text: string): Promise<ValueView | null> {
  try {
    const { parse } = await import("smol-toml");
    return dataViewFromValue(parse(text));
  } catch {
    return null;
  }
}

/** The view of a TOML text once loaded: undefined while loading, null when it does not parse. */
export function useTomlView(text: string): ValueView | null | undefined {
  const [loaded, setLoaded] = useState<{ text: string; view: ValueView | null }>();
  useEffect(() => {
    let current = true;
    void loadTomlView(text).then((view) => {
      if (current) setLoaded({ text, view });
    });
    return () => {
      current = false;
    };
  }, [text]);
  return loaded?.text === text ? loaded.view : undefined;
}
