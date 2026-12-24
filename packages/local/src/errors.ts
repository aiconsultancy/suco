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

/** SQLite refused some work. If the file was `locked`, a later try can succeed. */
export class DatabaseFailed extends Schema.TaggedError<DatabaseFailed>()(
  "DatabaseFailed",
  { reason: Schema.String, locked: Schema.Boolean },
) {
  override get message() {
    return this.reason;
  }
}
