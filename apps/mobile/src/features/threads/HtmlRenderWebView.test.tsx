import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

interface Page {
  readonly source: { uri: string };
  readonly onError: () => void;
  readonly onHttpError: (event: { nativeEvent: { url: string } }) => void;
  readonly onLoad: (event: { nativeEvent: { loading: boolean } }) => void;
}

const host = vi.hoisted(() => ({
  uri: "http://host.t3mesh.invalid/api/assets/initial.token/page.html",
  refresh: vi.fn<(_id: string, _resource: unknown, signal: AbortSignal) => Promise<string | null>>(),
  session: null as (() => void) | null,
  page: null as Page | null,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>{children}</button>
  ),
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: Page) => {
    host.page = props;
    return <div data-source={props.source.uri.split("#")[0]} />;
  },
}));
vi.mock("../../state/assets", async () => {
  const { useEffect } = await import("react");
  return {
    useAssetUrlState: () => ({ _tag: "Success", url: host.uri }),
    refreshAssetUrl: host.refresh,
    useNewSession: (_id: string, onSession: () => void) => {
      useEffect(() => {
        host.session = onSession;
        return () => { host.session = null; };
      }, [onSession]);
    },
  };
});
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => vi.fn() }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({}),
}));
vi.mock("../../lib/htmlRenderTheme", () => ({
  mobileHtmlRenderTheme: () => ({ variables: {}, appearance: "light" }),
}));

import { ThreadHtmlRender } from "./HtmlRenderWebView";

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const root = createRoot(element);
  onTestFinished(() => {
    act(() => root.unmount());
    host.refresh.mockReset();
    host.page = null;
    vi.unstubAllGlobals();
  });
  act(() => root.render(
    <ThreadHtmlRender
      citeItemId={undefined}
      environmentId={EnvironmentId.make("host")}
      threadId={ThreadId.make("thread")}
      render={{ attachmentId: "page.html", title: "Page", height: 400 }}
      frameWidth={360}
      iconColor="black"
    />,
  ));
  return element;
}

it("retries the main document once and reauthorizes before a manual reload", async () => {
  const element = mount();
  const initial = host.page!;
  act(() => initial.onHttpError({ nativeEvent: { url: "https://example.com/image.png" } }));
  expect(host.refresh).toHaveBeenCalledTimes(0);
  host.refresh.mockResolvedValueOnce(host.uri);
  await act(async () => {
    initial.onError();
    initial.onHttpError({ nativeEvent: { url: host.uri + "#theme" } });
  });
  expect(host.refresh).toHaveBeenCalledTimes(1);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(host.uri);
  act(() => host.page!.onError());
  expect(element.textContent).toContain("Page unavailable");

  const next = "https://pc.example.ts.net/api/assets/current.token/page.html";
  host.refresh.mockResolvedValueOnce(next);
  await act(async () => element.querySelector("button")!.click());
  expect(host.refresh).toHaveBeenCalledTimes(2);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(next);
  act(() => host.page!.onLoad({ nativeEvent: { loading: false } }));
  expect(host.session).toBeNull();
});

it("a new session supersedes a pending refresh and keeps the new route", async () => {
  const element = mount();
  const refresh = Promise.withResolvers<string | null>();
  const current = "https://pc.example.ts.net/api/assets/new.token/page.html";
  host.refresh.mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(current);
  act(() => host.page!.onError());
  expect(element.querySelector("[data-source]")).toBeNull();
  await act(async () => host.session!());
  expect(host.refresh.mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => refresh.resolve(host.uri));
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(current);
});
