import { useEffect, useRef, useState } from "react";

type HtmlRenderAssetPage =
  | { readonly phase: "initial" | "refreshing" | "failed" }
  | {
      readonly phase: "loading" | "loaded";
      readonly uri: string;
      readonly retried: boolean;
      readonly attempt: number;
    };

type RefreshAssetUrl = (signal: AbortSignal) => Promise<string | null>;

export function useHtmlRenderAsset(refresh: RefreshAssetUrl) {
  const [page, setPage] = useState<HtmlRenderAssetPage>({ phase: "initial" });
  const pending = useRef<AbortController | null>(null);
  const attempt = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the pending signed URL request when the WebView unmounts
  useEffect(() => () => pending.current?.abort(), []);

  const reload = (retried: boolean) => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const id = ++attempt.current;
    setPage({ phase: "refreshing" });
    void refresh(request.signal)
      .catch(() => null)
      .then((uri) => {
        if (request.signal.aborted) return;
        pending.current = null;
        setPage(
          uri === null ? { phase: "failed" } : { phase: "loading", uri, retried, attempt: id },
        );
      });
  };

  const visible = page.phase === "loading" || page.phase === "loaded" ? page : null;
  return {
    initial: page.phase === "initial",
    start: (uri: string) => setPage({ phase: "loading", uri, retried: false, attempt: 0 }),
    visible,
    failed: page.phase === "failed",
    listeningForSession: page.phase !== "initial" && page.phase !== "loaded",
    reload,
    onNewSession: () => reload(false),
    onLoad: (id: number) => {
      if (id !== attempt.current) return;
      setPage((current) =>
        current.phase === "loading" && current.attempt === id
          ? { ...current, phase: "loaded" }
          : current,
      );
    },
    onLoadError: (id: number, retried: boolean) => {
      if (id !== attempt.current) return;
      if (retried) setPage({ phase: "failed" });
      else reload(true);
    },
  };
}

const withoutFragment = (url: string) => url.split("#", 1)[0];

function sameDocument(a: string, b: string) {
  if (withoutFragment(a) === withoutFragment(b)) return true;
  // Chromium can normalize the display filename; the signed path identifies the document.
  const signedPath = /^(https?:\/\/[^/]+\/api\/assets\/[\w-]+\.[\w-]+\/)\S+$/u;
  const prefix = signedPath.exec(a)?.[1];
  return prefix !== undefined && b.startsWith(prefix);
}

export function useHtmlRenderDocumentLoad(options: {
  readonly uri: string;
  readonly onLoad: () => void;
  readonly onLoadError: () => void;
}) {
  const failed = useRef(false);
  const fail = (url?: string) => {
    if (failed.current || (url && !sameDocument(url, options.uri))) return;
    failed.current = true;
    options.onLoadError();
  };

  return {
    hasFailed: () => failed.current,
    shouldStartLoad: (url: string, isTopFrame: boolean | undefined) =>
      isTopFrame === false || withoutFragment(url) === withoutFragment(options.uri),
    onLoad: (loading: boolean) => {
      if (!failed.current && !loading) options.onLoad();
    },
    onError: () => fail(),
    onHttpError: (url: string) => fail(url),
    onDocumentError: () => fail(),
    onRenderProcessGone: () => fail(),
  };
}
