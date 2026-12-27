import { DateTime, Effect, Schema } from "effect";
import { hideSecrets } from "suco/hide";
import { inTime, makeConnect } from "../_aws/index.ts";
import { ERRORS, LONGEST, MOST, ReadAwsLogErrors } from "./contract.ts";

const Events = Schema.Struct({
  time: Schema.DateTimeUtcFromMillis,
  stream: Schema.String,
  message: Schema.String,
}).pipe(Schema.Array);

export const ReadAwsLogErrorsImplementation = ReadAwsLogErrors.implement(
  Effect.map(makeConnect, (connect) =>
    Effect.fn(function* ({ profile, region, logGroup, ...input }) {
      const { minutes = 60, pattern = ERRORS } = input;
      const to = input.to ?? (yield* DateTime.now);
      const from = DateTime.subtract(to, { minutes });
      const { account, ask } = yield* connect(profile, region);
      const events = yield* ask({
        region,
        command: `logs filter-log-events --max-items=${MOST + 1}`,
        query:
          "events[].{time: timestamp, stream: logStreamName, message: message}",
        answer: Events,
        input: {
          logGroupName: logGroup,
          filterPattern: pattern,
          startTime: from.epochMilliseconds,
          endTime: to.epochMilliseconds,
          startFromHead: false,
        },
      });
      return {
        account,
        region,
        from: DateTime.formatIso(from),
        to: DateTime.formatIso(to),
        events: events.slice(0, MOST).map(({ time, stream, message }) => {
          const text = hideSecrets(message);
          return {
            time: DateTime.formatIso(time),
            stream,
            message: text.slice(0, LONGEST),
            truncated: text.length > LONGEST,
          };
        }),
        more: events.length > MOST,
      };
    }, inTime),
  ),
);
