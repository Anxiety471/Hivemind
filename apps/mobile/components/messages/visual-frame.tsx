import type { VisualFrameProps } from "@rakazo/chat-ui/native";
import { useNativeLinkConfirm } from "@rakazo/chat-ui/native";
import { visualDocument, visualHeight, visualThemeFromPalette } from "@rakazo/chat-ui/visual";
import { withSandboxedArtifactCsp } from "@rakazo/core";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";

function isVisualDocument(url: string): boolean {
  return url === "about:blank" || url === "about:blank/";
}

/** The height a visual's own script reported, or undefined for any other message. */
function reportedHeight(data: string): unknown {
  try {
    const message = JSON.parse(data) as { type?: unknown; height?: unknown };
    return message.type === "rakazo-page:height" ? message.height : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Draws a ```visual fence in a WebView with the same sandbox as the web frame: a fresh document
 * with no storage, no file access and no new windows, under the content policy that blocks
 * network requests. Only the document itself may load; a tapped link opens through the app's
 * link prompt. The code block stays until the visual reports its height.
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
          const reported = reportedHeight(event.nativeEvent.data);
          if (reported !== undefined) setHeight(visualHeight(reported));
        }}
        onShouldStartLoadWithRequest={({ url, navigationType }) => {
          if (isVisualDocument(url)) return true;
          if (navigationType === "click") openLink(url);
          return false;
        }}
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
