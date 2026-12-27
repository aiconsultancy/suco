import { Schema } from "effect";

/** Tailscale is not installed, not running, not signed in, or did not give what the ability needs. */
export class TailscaleUnavailable extends Schema.TaggedError<TailscaleUnavailable>()(
  "TailscaleUnavailable",
  { reason: Schema.String },
) {}

/** No device in the tailnet has this name or address. */
export class TailscaleDeviceNotFound extends Schema.TaggedError<TailscaleDeviceNotFound>()(
  "TailscaleDeviceNotFound",
  { host: Schema.String, reason: Schema.String },
) {}
