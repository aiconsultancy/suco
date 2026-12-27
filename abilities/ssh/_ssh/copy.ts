const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

export interface PreparedFile {
  readonly destination: string;
  readonly mode?: string;
  /** The rights if there is no file yet, and no `mode`. */
  readonly newMode: string;
  /** In Base64. */
  readonly contents: string;
}

/** What a program prints on stderr is the reason, so nothing hides it. */
const FUNCTIONS = `set -u
base64 </dev/null >/dev/null || exit 1
# Old versions of macOS have only -D.
decode=-d; base64 -d </dev/null >/dev/null 2>&1 || decode=-D
# With it, mv never puts the file into a folder that came there a moment ago.
exact=; if mv --help 2>/dev/null | grep -q -- -T; then exact=-T; fi

# It has its own shell, so its temporary file always goes. 3 is unchanged, and 4 is kept.
put() (
  target=$1 mode=$2 new_mode=$3 folder=$(dirname "$1") old_mode= owner= tmp=
  trap 'rm -f "$tmp"' EXIT
  trap 'exit 1' HUP INT PIPE TERM
  fail() { echo "$1" >&2; exit 1; }
  check() {
    [ ! -L "$target" ] || fail "The destination is a symbolic link"
    [ ! -d "$target" ] || fail "The destination is a folder"
    [ ! -e "$target" ] || [ -f "$target" ] || fail "The destination is not a normal file"
  }
  [ -d "$folder" ] || fail "The folder $folder is not there"
  check
  if [ -e "$target" ]; then
    seen=$(stat -c '%a %u:%g' "$target" 2>/dev/null || stat -f '%Lp %u:%g' "$target" 2>/dev/null) ||
      fail "Cannot read the rights and the owner of the file that is there"
    old_mode=\${seen% *} owner=\${seen#* }
  fi
  tmp=$(mktemp "$folder/.suco-copy.XXXXXX") && base64 $decode >"$tmp" || exit 1
  if [ -e "$target" ]; then
    cmp -s "$tmp" "$target"
    case $? in
      0)
        [ -n "$mode" ] && [ $((0$mode)) != $((0$old_mode)) ] || exit 3
        chmod "$mode" "$target"
        exit;;
      1) [ -n "$replace" ] || exit 4;;
      *) fail "Cannot read the file that is there";;
    esac
  fi
  [ -z "$owner" ] || chown "$owner" "$tmp" 2>/dev/null
  chmod "\${mode:-\${old_mode:-$new_mode}}" "$tmp" || exit 1
  check
  mv -f $exact "$tmp" "$target"
)
copy() {
  reason=$(put "$@" 2>&1)
  case $? in 0) status=written;; 3) status=unchanged;; 4) status=kept;; *) status=failed;; esac
  printf '{"status":"%s","reason":"%s"}\\n' $status "$(printf %s "$reason" | base64 | tr -d '\\n')"
}`;

/**
 * A script that copies each file beside its name and then into place, and prints a line of JSON for
 * each. The shell reads all up to the last `}` before it starts. So if the connection ends while the
 * script arrives, it does nothing, and never writes a part of a file.
 */
export const copyScript = (
  files: ReadonlyArray<PreparedFile>,
  replace: boolean,
) => `{
replace=${replace ? "yes" : ""}
${FUNCTIONS}
${files
  .map(
    ({ destination, mode = "", newMode, contents }) =>
      `copy ${quote(destination)} ${quote(mode)} ${newMode} <<'END_OF_FILE'
${contents.replaceAll(/.{76}/gu, "$&\n")}
END_OF_FILE`,
  )
  .join("\n")}
}
`;
