import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

type ShouldStartLoad = (request: { url: string; isTopFrame?: boolean }) => boolean;

interface LoadHandlers {
  readonly onLoadStart: (event: { nativeEvent: { url: string } }) => void;
  readonly onLoadProgress: (event: { nativeEvent: { progress: number; url: string } }) => void;
  readonly onLoadEnd: () => void;
  readonly onHttpError: (event: { nativeEvent: { url: string; statusCode: number } }) => void;
  readonly onError: (event: { nativeEvent: { url: string; description: string } }) => void;
  readonly onLoad: (event: { nativeEvent: { loading: boolean } }) => void;
  readonly injectedJavaScript?: string;
  readonly onMessage?: (event: { nativeEvent: { url: string; data: string } }) => void;
  readonly renderError?: () => ReactNode;
}

const webView = vi.hoisted(() => ({
  shouldStartLoad: null as ShouldStartLoad | null,
  load: null as LoadHandlers | null,
}));
// Match the platform Metro inlines when the mobile tests compile the preview.
const platform = vi.hoisted(() => ({
  OS: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios",
}));
const openURL = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("react-native", () => {
  const Slot = (props: { readonly children?: ReactNode }) => <div>{props.children}</div>;
  return {
    View: Slot,
    Text: Slot,
    Platform: platform,
    Linking: { openURL },
  };
});
vi.mock("expo-file-system", () => ({ File: vi.fn() }));
vi.mock("react-native-webview", () => ({
  WebView: (props: LoadHandlers & { readonly onShouldStartLoadWithRequest: ShouldStartLoad }) => {
    webView.shouldStartLoad = props.onShouldStartLoadWithRequest;
    webView.load = props;
    return null;
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../components/ui/LoadingStrip", () => ({ LoadingStrip: () => null }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/PdfPreview", () => ({ PdfPreview: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({
  useContentTopInset: () => 0,
  useUnadjustedBottomInset: () => 0,
}));
vi.mock("../../lib/backHandler", () => ({ useHardwareBack: () => {} }));
vi.mock("../../lib/attachmentDownload", () => ({ downloadAttachmentForPreview: vi.fn() }));
vi.mock("./FilePreviewFeedback", () => ({ FilePreviewLoading: () => null }));

import { WorkspaceFileWebPreview } from "./WorkspaceFileWebPreview";
import { DOCUMENT_ERROR } from "../threads/useHtmlRenderLoad";

it("hands top-frame links to other sites to the system browser", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const documentUri = "http://192.168.1.20:3773/api/assets/abc/report.html?token=t";
  act(() => root.render(<WorkspaceFileWebPreview uri={documentUri} />));
  const shouldStartLoad = webView.shouldStartLoad!;

  expect(shouldStartLoad({ url: "https://example.com/", isTopFrame: true })).toBe(false);
  await act(async () => {});
  expect(openURL).toHaveBeenCalledWith("https://example.com/");

  openURL.mockClear();
  const sameServer = "http://192.168.1.20:3773/api/assets/abc/other.html?token=t";
  expect(shouldStartLoad({ url: sameServer, isTopFrame: true })).toBe(true);
  expect(shouldStartLoad({ url: `${documentUri}#bottom`, isTopFrame: true })).toBe(true);
  expect(openURL).not.toHaveBeenCalled();
});

it("reports a signed Android document failure once and hides the private error URL", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const url = "http://paired.t3mesh.invalid/api/assets/workspace.signature/plot.html";
  const onLoad = vi.fn();
  const onLoadError = vi.fn();
  act(() =>
    root.render(<WorkspaceFileWebPreview uri={url} onLoad={onLoad} onLoadError={onLoadError} />),
  );
  const view = webView.load!;
  act(() => {
    view.onLoadStart({ nativeEvent: { url } });
    view.onHttpError({
      nativeEvent: { url: url.replace("plot.html", "missing.png"), statusCode: 404 },
    });
  });
  expect(onLoadError).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Preview failed");
  act(() => {
    view.onHttpError({ nativeEvent: { url: url.replace("plot", "%70lot"), statusCode: 502 } });
    view.onError({
      nativeEvent: { url, description: "net::ERR_HTTP_RESPONSE_CODE_FAILURE " + url },
    });
    view.onLoad({ nativeEvent: { loading: false } });
    view.onLoadEnd();
  });
  expect(onLoadError).toHaveBeenCalledTimes(1);
  expect(onLoad).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("workspace.signature");
  expect(view.renderError).toBeTypeOf("function");
});

it("recovers a synthetic Android error and keeps navigation errors separate", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const url = "http://paired.t3mesh.invalid/api/assets/workspace.signature/plot.htm?revision=3";
  const onLoadError = vi.fn();
  act(() => root.render(<WorkspaceFileWebPreview uri={url} onLoadError={onLoadError} />));
  const initial = webView.load!;
  if (platform.OS === "android") {
    expect(initial.injectedJavaScript).toContain(DOCUMENT_ERROR);
    expect(initial.onMessage).toBeTypeOf("function");
  } else {
    expect(initial.onMessage).toBeUndefined();
  }
  act(() => {
    initial.onLoadStart({ nativeEvent: { url } });
    initial.onMessage?.({ nativeEvent: { url, data: "unrelated" } });
    initial.onLoad({ nativeEvent: { loading: false } });
  });
  expect(onLoadError).not.toHaveBeenCalled();
  if (platform.OS === "android") {
    act(() => initial.onMessage!({ nativeEvent: { url, data: DOCUMENT_ERROR } }));
    expect(onLoadError).toHaveBeenCalledTimes(1);
    act(() => initial.onLoadStart({ nativeEvent: { url: "chrome-error://chromewebdata/" } }));
    expect(onLoadError).toHaveBeenCalledTimes(1);
  }
  onLoadError.mockClear();

  const restored = "https://pc.example.ts.net/api/assets/next.signature/plot.htm";
  act(() => root.render(<WorkspaceFileWebPreview uri={restored} onLoadError={onLoadError} />));
  const next = webView.load!;
  const link = restored.replace("plot.htm", "other.htm");
  act(() => {
    next.onLoadStart({ nativeEvent: { url: restored } });
    next.onLoad({ nativeEvent: { loading: false } });
    next.onLoadStart({ nativeEvent: { url: link } });
    next.onHttpError({ nativeEvent: { url: link, statusCode: 404 } });
  });
  expect(onLoadError).not.toHaveBeenCalled();
  act(() =>
    root.render(<WorkspaceFileWebPreview uri={restored.replace("plot.htm", "icon.svg")} />),
  );
  expect(webView.load!.onMessage).toBeUndefined();
});

it("uses the cut-page timer only on iOS and only for unfinished loads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const url = "http://192.168.1.20:3773/api/assets/abc/report.html?token=t";
  const onLoadError = vi.fn();
  act(() => root.render(<WorkspaceFileWebPreview uri={url} onLoadError={onLoadError} />));
  const progress = (value: number) =>
    webView.load!.onLoadProgress({ nativeEvent: { progress: value, url } });

  act(() => {
    webView.load!.onLoadStart({ nativeEvent: { url } });
    progress(0.5);
    progress(1);
    webView.load!.onLoadEnd();
  });
  // A frame that the finished page adds later.
  act(() => progress(1));
  act(() => vi.advanceTimersByTime(5_000));
  expect(onLoadError).not.toHaveBeenCalled();

  act(() => {
    webView.load!.onLoadStart({ nativeEvent: { url } });
    // The page changes its own address while it loads.
    webView.load!.onLoadEnd();
    progress(1);
  });
  act(() => vi.advanceTimersByTime(5_000));
  expect(onLoadError).toHaveBeenCalledTimes(platform.OS === "ios" ? 1 : 0);
});
