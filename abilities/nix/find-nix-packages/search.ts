const MOST = 20;
/** Each needs memory. Some are not packages, or are gone. */
const MOST_EVALUATED = 100;

/**
 * A function in the Nix language. `nix search` evaluates all packages, and needs more than 4 GB for
 * that. The names alone need nearly nothing. For the descriptions, this reads `pkgs/by-name` as text,
 * which has a folder for most packages. The contract allows no character with a meaning in Nix.
 */
export const searchFor = (words: ReadonlyArray<string>, set = "") => `pkgs: let
  inherit (pkgs) lib;
  words = [ ${words.map((word) => `"${word.toLowerCase()}"`).join(" ")} ];
  path = lib.filter (part: part != "") (lib.splitString "." "${set}");
  set = lib.attrByPath path (throw "nixpkgs has no ${set}") pkgs;
  root = pkgs.path + "/pkgs/by-name";
  foldersIn = folder: lib.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir folder));
  descriptionIn = file:
    let parts = builtins.split "description = \\"([^\\"]*)\\"" (builtins.readFile file);
    in if lib.length parts > 1 then lib.head (lib.elemAt parts 1) else "";
  descriptions = lib.optionalAttrs (path == [ ]) (lib.listToAttrs (lib.concatMap
    (part: map (name: { inherit name; value = descriptionIn (root + "/\${part}/\${name}/package.nix"); })
      (foldersIn (root + "/\${part}")))
    (foldersIn root)));
  fits = text: lib.all (word: lib.hasInfix word (lib.toLower text)) words;
  rank = name: [ (if lib.elem (lib.toLower name) words then 0 else if fits name then 1 else 2) (lib.stringLength name) name ];
  names = lib.sort (a: b: rank a < rank b) (lib.filter (name: fits "\${name} \${descriptions.\${name} or ""}") (lib.attrNames set));
  # Null if Nix cannot evaluate it. The old name of a package can throw an error that says the new one.
  try = value: let result = builtins.tryEval value; in if result.success then result.value else null;
  read = name: let
    package = try set.\${name};
    meta = try (package.meta or { });
    from = field: default: if meta == null then null else try (meta.\${field} or default);
    reasons = lib.genAttrs [ "broken" "insecure" "unfree" "unsupported" ] (reason: from reason false);
  in lib.optional (try (lib.isDerivation package) == true) ({
    attribute = lib.concatMapStringsSep "." lib.strings.escapeNixIdentifier (path ++ [ name ]);
    version = try (lib.getVersion package);
    description = from "description" "";
    refused = if lib.elem null (lib.attrValues reasons) then null else lib.attrNames (lib.filterAttrs (_: is: is) reasons);
  } // lib.optionalAttrs (meta ? mainProgram) { program = from "mainProgram" null; });
  packages = lib.concatMap read (lib.take ${MOST_EVALUATED} names);
in {
  nixpkgs = lib.version;
  packages = lib.take ${MOST} packages;
  more = lib.length packages > ${MOST} || lib.length names > ${MOST_EVALUATED};
}`;
