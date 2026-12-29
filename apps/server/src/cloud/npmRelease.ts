import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts/server";
import { desktopUpdateChannelOf, npmReleaseDatabaseMigration } from "@t3tools/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);
const manifest = Schema.decodeUnknownEffect(
  Schema.Struct({
    version: Schema.String.check(
      Schema.isPattern(/^\d+\.\d+\.\d+(?:-nightly\.\d{8}\.\d+)?-raymond-branch(?:-\d+\.\d+)?$/),
    ),
    t3code: Schema.Struct({ databaseMigration: Schema.Int }),
  }),
);

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const cache = yield* Cache.makeWith(
    (spec: string) =>
      Effect.gen(function* () {
        const track = spec === "latest" || spec === "nightly";
        if (!track && !/-raymond-branch(?:-\d+\.\d+)?$/.test(spec)) return null;
        const url =
          "https://raw.githubusercontent.com/jung233/t3code/raymond-updates/" +
          (track ? "server-" + spec : "versions/" + encodeURIComponent(spec)) +
          ".json";
        const response = yield* http.get(url);
        if (response.status === 404) return null;
        if (response.status !== 200) return yield* Effect.fail("HTTP error");
        const data = yield* manifest(yield* response.json);
        if (track ? desktopUpdateChannelOf(data.version) !== spec : data.version !== spec) {
          return yield* Effect.fail("Version mismatch");
        }
        const databaseMigration = npmReleaseDatabaseMigration(data);
        return {
          version: data.version,
          ...(databaseMigration === undefined ? {} : { databaseMigration }),
        };
      }).pipe(
        Effect.timeout(Duration.seconds(15)),
        Effect.tapError((cause) =>
          Effect.logDebug("Branch release metadata lookup failed", {
            category: typeof cause === "string" ? cause : cause._tag,
          }),
        ),
        Effect.mapError(
          () =>
            new ServerNpmReleaseError({
              reason: "Could not read the raymond-branch release metadata.",
            }),
        ),
      ),
    {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
    },
  );
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Invalid branch release request", { category: cause._tag }),
        ),
        Effect.mapError(
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make());
