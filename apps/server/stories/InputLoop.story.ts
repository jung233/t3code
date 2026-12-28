import { assert, describe, it } from "@effect/vitest";
import { CommandId, RunId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

describe("Input Loop dispatch", () => {
  it.effect(
    "admits one automatic follow-up, replays the other device's receipt and rejects a stale source",
    () => {
      const story = Story.make({ name: "input-loop" });
      const threadId = Thread.ref("input-loop");
      let source = RunId.make("missing-source");
      const followUp = (id: string): CommandBuilder => ({
        _tag: "CommandBuilder",
        threadId,
        label: "conditional follow-up",
        build: (ctx, threadId) =>
          Effect.succeed({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make(id),
            messageId: ctx.nextMessageId("loop"),
            expectedLatestRunId: source,
            text: "Run the tests",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          }),
      });
      return story(
        Story.runningTurn(threadId, "Make the change"),
        Story.projection(threadId, (projection) => {
          const run = projection.runs[0];
          assert.isDefined(run);
          source = run.id;
        }),
        Story.when(followUp("early")),
        Story.rejected("OrchestratorDispatchError", /conversation changed/),
        Story.emit(Provider.turnCompleted(threadId)),
        Story.when(followUp("shared")),
        Story.turnStarts(threadId, "Run the tests"),
        Story.when(followUp("shared")),
        Story.emit(Provider.turnCompleted(threadId)),
        Story.when(followUp("late")),
        Story.rejected("OrchestratorDispatchError", /conversation changed/),
        Story.runs(threadId, ["completed", "completed"]),
      );
    },
  );
});
