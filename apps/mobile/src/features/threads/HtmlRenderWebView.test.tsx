import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { useHtmlRenderAsset, useHtmlRenderDocumentLoad } from "./useHtmlRenderLoad";

type DocumentLoad = ReturnType<typeof useHtmlRenderDocumentLoad>;

interface Host {
  document: DocumentLoad | null;
  readonly sessionListeners: Set<() => void>;
}

function mount(
  initialUrl: string | null,
  refresh: (signal: AbortSignal) => Promise<string | null>,
) {
  const host: Host = { document: null, sessionListeners: new Set() };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const root = createRoot(element);
  onTestFinished(() => {
    act(() => root.unmount());
    host.document = null;
    host.sessionListeners.clear();
    vi.unstubAllGlobals();
  });

  function DocumentHarness(props: {
    readonly uri: string;
    readonly attempt: number;
    readonly onLoad: () => void;
    readonly onLoadError: () => void;
  }) {
    const load = useHtmlRenderDocumentLoad({
      uri: props.uri,
      onLoad: props.onLoad,
      onLoadError: props.onLoadError,
    });
    host.document = load;
    return <div data-source={props.uri.split("#")[0]} data-attempt={props.attempt} />;
  }

  function Harness(props: { readonly url: string | null }) {
    const asset = useHtmlRenderAsset(refresh);
    if (asset.initial && props.url) asset.start(props.url);
    useEffect(() => {
      if (!asset.listeningForSession) return;
      host.sessionListeners.add(asset.onNewSession);
      return () => {
        host.sessionListeners.delete(asset.onNewSession);
      };
    }, [asset.listeningForSession, asset.onNewSession]);
    if (asset.visible) {
      const visible = asset.visible;
      return (
        <DocumentHarness
          key={visible.attempt}
          uri={visible.uri}
          attempt={visible.attempt}
          onLoad={() => asset.onLoad(visible.attempt)}
          onLoadError={() => asset.onLoadError(visible.attempt, visible.retried)}
        />
      );
    }
    host.document = null;
    return asset.failed ? (
      <button type="button" aria-label="reload" onClick={() => asset.reload(false)}>
        Retry
      </button>
    ) : (
      <div data-loading="true" />
    );
  }

  const render = (url: string | null) => act(() => root.render(<Harness url={url} />));
  render(initialUrl);
  return { element, host, render };
}

it("gates the initial asset, filters document failures, retries once, and supports reload", async () => {
  const uri = "http://host.t3mesh.invalid/api/assets/initial.token/page.html";
  const pending = Promise.withResolvers<string | null>();
  const manualUri = "https://pc.example.ts.net/api/assets/manual.token/page.html";
  const afterLoadUri = "https://pc.example.ts.net/api/assets/after-load.token/page.html";
  const signals: AbortSignal[] = [];
  const responses = [pending.promise, Promise.resolve(manualUri), Promise.resolve(afterLoadUri)];
  const refresh = (signal: AbortSignal) => {
    signals.push(signal);
    return responses.shift() ?? Promise.resolve(null);
  };
  const { element, host, render } = mount(null, refresh);
  expect(element.querySelector("[data-source]")).toBeNull();
  render(uri);
  const initial = host.document!;
  expect(initial.shouldStartLoad("https://host.t3mesh.invalid/image.png", false)).toBe(true);
  expect(initial.shouldStartLoad("https://other.example/page.html", true)).toBe(false);
  expect(initial.shouldStartLoad(`${uri}#theme`, true)).toBe(true);
  act(() => initial.onHttpError("https://host.t3mesh.invalid/image.png"));
  expect(signals).toHaveLength(0);

  await act(async () => {
    initial.onHttpError(`${uri.replace("page", "%70age")}#theme`);
    initial.onError();
    initial.onHttpError(`${uri}#theme`);
    initial.onDocumentError();
  });
  expect(signals).toHaveLength(1);
  expect(element.querySelector("[data-source]")).toBeNull();
  await act(async () => pending.resolve(manualUri));
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(manualUri);

  const retried = host.document!;
  await act(async () => retried.onError());
  expect(signals).toHaveLength(1);
  expect(element.querySelector("[aria-label=reload]")).not.toBeNull();

  await act(async () => element.querySelector<HTMLButtonElement>("[aria-label=reload]")!.click());
  expect(signals).toHaveLength(2);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(manualUri);
  const manual = host.document!;
  act(() => manual.onLoad(false));
  expect(host.sessionListeners.size).toBe(0);
  const callCount = signals.length;
  await act(async () => {
    for (const listener of host.sessionListeners) listener();
  });
  expect(signals).toHaveLength(callCount);

  await act(async () => manual.onRenderProcessGone());
  expect(signals).toHaveLength(3);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(afterLoadUri);
  const afterRenderer = host.document!;
  act(() => afterRenderer.onLoad(false));
  expect(host.sessionListeners.size).toBe(0);
  await act(async () => afterRenderer.onDocumentError());
  expect(signals).toHaveLength(3);
  expect(element.querySelector("[aria-label=reload]")).not.toBeNull();
});

it("recovers a failed URL refresh on reconnect and keeps the loaded page", async () => {
  const initial = "https://pc.example.ts.net/api/assets/first.token/page.html";
  const restored = "http://host.t3mesh.invalid/api/assets/restored.token/page.html";
  const refresh = vi
    .fn<() => Promise<string | null>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(restored);
  const { element, host, render } = mount(null, refresh);
  expect(host.sessionListeners.size).toBe(0);
  render(initial);
  await act(async () => host.document!.onError());
  expect(element.querySelector("[aria-label=reload]")).not.toBeNull();
  expect(host.sessionListeners.size).toBe(1);
  await act(async () => {
    for (const listener of host.sessionListeners) listener();
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(restored);
  act(() => host.document!.onLoad(false));
  render(initial);
  expect(host.sessionListeners.size).toBe(0);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(restored);
});

it("a new session supersedes and aborts an in-flight refresh", async () => {
  const uri = "http://host.t3mesh.invalid/api/assets/initial.token/page.html";
  const stale = Promise.withResolvers<string | null>();
  const current = "https://pc.example.ts.net/api/assets/new.token/page.html";
  const signals: AbortSignal[] = [];
  const refresh = (signal: AbortSignal) => {
    signals.push(signal);
    return signals.length === 1 ? stale.promise : Promise.resolve(current);
  };
  const { element, host } = mount(uri, refresh);
  const initial = host.document!;
  await act(async () => initial.onError());
  expect(element.querySelector("[data-source]")).toBeNull();
  await act(async () => {
    for (const listener of host.sessionListeners) listener();
  });
  expect(signals).toHaveLength(2);
  expect(signals[0]?.aborted).toBe(true);
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(current);
  await act(async () => stale.resolve(uri));
  expect(element.querySelector("[data-source]")?.getAttribute("data-source")).toBe(current);
  act(() => host.document!.onLoad(false));
  expect(host.sessionListeners.size).toBe(0);
});
