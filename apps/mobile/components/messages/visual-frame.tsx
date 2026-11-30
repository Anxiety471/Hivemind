import type { VisualFrameProps } from "@rakazo/chat-ui/native";
import { useNativeLinkConfirm } from "@rakazo/chat-ui/native";
import { visualDocument, visualHeight, visualThemeFromPalette } from "@rakazo/chat-ui/visual";
import { pageLinkRequest, withSandboxedArtifactCsp } from "@rakazo/core";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";

function isVisualDocument(url: string): boolean {
  return url === "about:blank" || url === "about:blank/";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A message the visual's script posted, or an empty one for anything that is not JSON. */
function readMessage(data: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(data);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Draws a ```visual fence in a WebView with the same sandbox as the web frame: a fresh document
 * with no storage, no file access and no new windows, under the content policy that blocks
 * network requests. The document never navigates. Its script posts its height and each link a
 * person taps; a link opens through the app's link prompt. The code block stays until the visual
 * reports its height.
 */
export function VisualFrame({ source, palette, colorScheme, fallback }: VisualFrameProps) {
  const openLink = useNativeLinkConfirm();
  const html = useMemo(
    () =>
      withSandboxedArtifactCsp(
        visualDocument(source, visualThemeFromPalette(palette, colorScheme)),
      ),
    [source, palette, colorScheme],
  );
  const [height, setHeight] = useState(0);
  return (
    <View style={styles.wrap}>
      {height > 0 ? null : fallback}
      <WebView
        source={{ html, baseUrl: "about:blank" }}
        style={[styles.webview, { height }]}
        onMessage={(event) => {
          const message = readMessage(event.nativeEvent.data);
          if (message.type === "rakazo-page:height") setHeight(visualHeight(message.height));
          // Only an http, https or mailto link the visual asked to open passes.
          const url = pageLinkRequest(message);
          if (url) openLink(url);
        }}
        // Every navigation is refused: links reach the app above, and the document stays put.
        onShouldStartLoadWithRequest={({ url }) => isVisualDocument(url)}
        javaScriptEnabled
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        javaScriptCanOpenWindowsAutomatically={false}
        domStorageEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        setSupportMultipleWindows={false}
        thirdPartyCookiesEnabled={false}
        sharedCookiesEnabled={false}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: "100%" },
  webview: { width: "100%", backgroundColor: "transparent" },
});
