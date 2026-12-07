import * as Schema from "effect/Schema";

export class TopGitUnavailableError extends Schema.TaggedError<TopGitUnavailableError>()(
  "TopGitUnavailableError",
  {
    message: Schema.String,
  },
) {}

export class TopGitBlockedError extends Schema.TaggedError<TopGitBlockedError>()(
  "TopGitBlockedError",
  {
    message: Schema.String,
  },
) {}
