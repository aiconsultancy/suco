import { Schema } from "effect";

/** The file cannot run. Each problem starts with its place in the file. */
export class WorkflowInvalid extends Schema.TaggedError<WorkflowInvalid>()(
  "WorkflowInvalid",
  { problems: Schema.NonEmptyArray(Schema.String) },
) {}

/** A step with `fail` ended the workflow. */
export class WorkflowFailed extends Schema.TaggedError<WorkflowFailed>()(
  "WorkflowFailed",
  { step: Schema.String, reason: Schema.String },
) {}

/** A value did not fit when a step ran, and Suco could not know that before. */
export class StepRefused extends Schema.TaggedError<StepRefused>()(
  "StepRefused",
  {
    /** Where the step is, such as `checks[1]/ping`. */
    step: Schema.String,
    reason: Schema.String,
  },
) {}
