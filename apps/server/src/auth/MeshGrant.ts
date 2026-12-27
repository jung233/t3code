import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Headers from "effect/http/Headers";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

const grantHeader = "x-t3-mesh-grant";
export const Current = Context.Reference<string>("t3/auth/MeshGrant", { defaultValue: () => "" });

export const prefix = Effect.fnUntraced(function* (grant: string) {
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(grant)),
  );
  return "mesh233-" + Hex.encode(new Uint8Array(digest)) + "-";
});

export const matches = (id: string, binding: string) =>
  binding ? id.startsWith(binding) : !id.startsWith("mesh233-");

// The host supplies a new capability on each approval. Only its hash reaches
// signed session IDs, WebSocket tickets, session records and downstream routes.
export const layer = HttpRouter.middleware(
  (app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const grant = request.headers[grantHeader];
      if (grant === undefined) return yield* app;
      const filtered = request.modify({ headers: Headers.remove(request.headers, grantHeader) });
      return yield* app.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, filtered),
        Effect.provideService(Current, /^[0-9a-f]{64}$/u.test(grant) ? yield* prefix(grant) : ""),
      );
    }),
  { global: true },
);
