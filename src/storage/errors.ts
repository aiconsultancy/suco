import { Schema } from "effect";

/** Suco cannot open its data directory, or a file in it. */
export class StorageUnavailable extends Schema.TaggedError<StorageUnavailable>()(
  "StorageUnavailable",
  { directory: Schema.String, reason: Schema.String },
) {
  override get message() {
    return `Cannot keep data in ${this.directory}: ${this.reason}`;
  }
}
