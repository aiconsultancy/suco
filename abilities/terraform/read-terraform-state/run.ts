import { Effect, Schema } from "effect";
import { failed, makeTerraform } from "../_terraform/index.ts";
import { LONGEST, MOST, ReadTerraformState } from "./contract.ts";

const { Array, optionalKey, String, Struct } = Schema;

const SCRIPT = `program=$1; shift
"$program" workspace show && printf '\\0' &&
  "$program" show -no-color -json && printf '\\0' && "$program" "$@"`;

const Resource = Struct({
  address: String,
  deposed_key: optionalKey(String),
});
interface Module {
  readonly resources?: ReadonlyArray<typeof Resource.Type>;
  readonly child_modules?: ReadonlyArray<Module>;
}
const Module = Struct({
  resources: optionalKey(Array(Resource)),
  child_modules: optionalKey(
    Array(Schema.suspend((): Schema.Codec<Module> => Module)),
  ),
});
const State = Struct({
  format_version: String.check(Schema.isPattern(/^1\./u)),
  terraform_version: optionalKey(String),
  // An empty state does not have it.
  values: optionalKey(Struct({ root_module: optionalKey(Module) })),
});
const addressesIn = (module: Module): ReadonlyArray<string> => [
  ...(module.resources ?? []).map(({ address, deposed_key: old }) =>
    old ? `${address} (the old one of a replacement, ${old})` : address,
  ),
  ...(module.child_modules ?? []).flatMap(addressesIn),
];

export const ReadTerraformStateImplementation = ReadTerraformState.implement(
  Effect.map(makeTerraform, (terraform) =>
    Effect.fn(function* ({ address, ...call }) {
      const { name, workspace, reply, text, hide } = yield* terraform(
        call,
        SCRIPT,
        address
          ? ["state", "show", "-no-color", address]
          : ["output", "-no-color", "-json=false"],
      );
      const state = yield* Schema.decodeUnknownEffect(State)(reply).pipe(
        Effect.mapError(({ message }) => failed(message)),
      );
      const all = addressesIn(state.values?.root_module ?? {}).filter(
        (one) => one === (address ?? one),
      );
      const shown = hide(text.trim());
      return {
        program: `${name} ${state.terraform_version ?? ""}`.trim(),
        workspace,
        found: all.length,
        resources: all.slice(0, MOST).map(hide),
        text: shown.slice(0, LONGEST).toWellFormed(),
        truncated: shown.length > LONGEST,
      };
    }),
  ),
);
