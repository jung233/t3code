import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolvePathLinkTarget, systemDocumentMimeType } from "@t3tools/shared/fileLinks";
import { fileBasename, isAbsolutePath } from "@t3tools/shared/path";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { useRemoteOpenResolution } from "~/remoteOpen";
import { assetEnvironment } from "~/state/assets";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readEnvironmentScope, readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

/** Return false when the caller should keep its built-in preview. */
export function useOpenSystemDocument(environmentId: EnvironmentId | null) {
  const remote = useRemoteOpenResolution(environmentId);
  const hostId = useAtomValue(hostEnvironmentIdAtom);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openDocument = window.desktopBridge?.openDocument;
  if (!environmentId || !canRead || !remote.isResolved || !openDocument) return null;
  const local = remote.state.mode === "local-exec";
  if (local && !canOperate) return null;

  return async (cwd: string | undefined, filePath: string): Promise<boolean> => {
    const path = cwd ? resolvePathLinkTarget(filePath, cwd) : filePath;
    if (!isAbsolutePath(path) || !systemDocumentMimeType(path)) return false;
    if (!readEnvironmentScope(environmentId, AuthFilesystemReadScope)) return false;
    if (local) {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
      if (environmentId === hostId) return openDocument({ kind: "local", environmentId, path });
      // Local WSL environments translate their own paths for Explorer.
      const result = await openInEditor({
        environmentId,
        input: { cwd: path, editor: "file-manager", position: {} },
      });
      return result._tag === "Success";
    }
    const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
    if (!cwd || !httpBaseUrl) return false;
    const result = await createUrl({
      environmentId,
      input: { resource: { _tag: "draft-workspace-file", cwd, path, disposition: "attachment" } },
    });
    if (result._tag !== "Success") return false;
    const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    return url ? openDocument({ kind: "asset", name: fileBasename(path), url }) : false;
  };
}
