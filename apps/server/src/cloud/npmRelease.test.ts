import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as NpmRelease from "./npmRelease.ts";

const version = "0.1.18-nightly.20261223.6670-raymond-branch-0.4";
const root = "https://raw.githubusercontent.com/jung233/t3code/raymond-updates/";
const manifest = () => Response.json({ version, t3code: { databaseMigration: 42 } });
const makeService = (read: (url: string) => Response) =>
  NpmRelease.make().pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, read(request.url))),
      ),
    ),
  );

it.effect.each([
  { spec: "nightly", path: "server-nightly.json" },
  { spec: version, path: `versions/${version}.json` },
])("reads $spec from the fork and caches successful lookups for one minute", ({ spec, path }) =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const service = yield* makeService((url) => {
      calls.push(url);
      return manifest();
    });
    const expected = { version, databaseMigration: 42 };
    expect(yield* service.get({ spec })).toEqual(expected);
    expect(yield* service.get({ spec })).toEqual(expected);
    expect(calls).toEqual([root + path]);
    yield* TestClock.adjust("1 minute");
    expect(yield* service.get({ spec })).toEqual(expected);
    expect(calls).toEqual([root + path, root + path]);
  }),
);

it.effect("retries a failed branch feed immediately and validates the channel", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* makeService(() =>
      ++calls === 1 ? new Response(null, { status: 503 }) : manifest(),
    );
    const nightly = service.get({ spec: "nightly" });
    expect(yield* Effect.flip(nightly)).toBeInstanceOf(ServerNpmReleaseError);
    expect(yield* nightly).toEqual({ version, databaseMigration: 42 });
    expect(calls).toBe(2);
    expect(yield* Effect.flip(service.get({ spec: "latest" }))).toBeInstanceOf(ServerNpmReleaseError);
    expect(yield* Effect.flip(service.get({ spec: "1.0.0-raymond-branch-0.2" }))).toBeInstanceOf(
      ServerNpmReleaseError,
    );
  }),
);

it.effect("keeps missing releases and invalid specs away from other registries", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const service = yield* makeService((url) => {
      calls.push(url);
      return new Response(null, { status: 404 });
    });
    expect(yield* service.get({ spec: "latest" })).toBeNull();
    expect(yield* service.get({ spec: "9.9.9" })).toBeNull();
    expect(yield* Effect.flip(service.get({ spec: "../other" }))).toBeInstanceOf(ServerNpmReleaseError);
    expect(calls).toEqual([root + "server-latest.json"]);
  }),
);
