# Browser

Suco does not have these abilities built in. Add them first:

```sh
suco add browser
```

These abilities use a real browser. So they see a page as a person does, after its scripts ran:

| Ability             | What it does                                                              |
| ------------------- | ------------------------------------------------------------------------- |
| `read-browser-page` | Gives the text of a page, what went wrong in it, and pictures of it       |
| `run-browser-steps` | Opens, fills in, clicks and waits, and says at which step it had to stop  |
| `make-review-card`  | Finds what is different between two pictures, and shows it in one picture |

They need Chrome, Chromium or Edge on this computer. Suco looks for it in the usual places. For another program, set
`CHROME_PATH` to its path. Chrome does not start as root, for example in a container, so use another user there.

These abilities were tried with Chrome 157 and Chromium 155 on Linux. macOS, Windows and Edge were not tried.

## Read a page

```sh
suco run read-browser-page --input '{"url":"http://localhost:3000","widths":[1280,390]}'
```

- **`log`** has the errors in the console, the requests that failed, the dialogs, and each new window or download that the
  page wanted. Errors of a worker are not there. So an empty list says that the browser told Suco of nothing that went
  wrong in the time that it looked. Suco hides the passwords, tokens and keys that it finds.
  [It cannot find all](write.md#hide-what-is-private-in-a-text). In an address, it hides the values after the `?`, because the address
  of a download can give access to the file.
- **`widths`** makes a picture for each width, here for a computer and for a phone. The pictures are files in the temporary
  folder, and Suco does not delete them. With `"wholePage": true`, a picture also has what is below the screen, to a height
  of 8000 pixels. If `pageWidth` is more than `width`, the page does not fit on the screen.
- **`text`** has at most 30000 characters. If `truncated` is `true`, give `"from": 30000` to read on. It is what is in the
  page, so it also has text that is there with `opacity: 0`, and all options of a list. It does not have what somebody
  typed into a form, or the text of a web component that is closed for scripts.
- **A PDF, a picture, a sound or a video is an error**, because it has no text that this can read.
- **`frames`** has the parts that come from another website, such as a video. Their text is not in the answer, and only some
  of their errors are in `log`. Open their address to read them. You get at most 50 of them, and `more` is `true` if there
  were more.
- **If the page asks something in a dialog**, such as "Are you sure?", the answer is no.

### When a page is ready

The page is ready when nothing loads for half a second. This also counts the frames of the same website, but not those of
other websites. Some pages load for ever, so after 10 seconds you get what is there, with `"ready": false`.

A page can also get its content later without a request that ends, for example over a WebSocket or after a timer. Then give
a text that it shows when it is ready. If this does not come in 15 seconds, `ready` is `false` too:

```sh
suco run read-browser-page --input '{"url":"http://localhost:3000","waitFor":"Your orders"}'
```

## Go through steps

```sh
suco run run-browser-steps --input '{"screenshot":true,"steps":[
  {"open":"http://localhost:3000/login"},
  {"fill":"Email","with":"ada@example.com"},
  {"fill":"Password","with":"only-for-tests"},
  {"click":"Sign in"},
  {"wait":"Welcome"}]}'
```

**A click does what it does for a person.** It can buy, send or delete something, so the effect of this ability is
`destroys`, and your agent can ask you first.

- **`click` and `fill` take the exact name** that a person sees: the text of a button, or the label or the placeholder of a
  field. If nothing has this name, the answer lists the names that are there. If more than one has it, nothing happens, and you
  give a selector, as in `{"click":{"css":"#save"}}`.
- **Nothing is clicked that a person cannot click**, because it is disabled or something is over it. The ability tries again
  for 10 seconds, because a page can need a moment.
- **If the page covers, disables or removes the button while it is pressed**, the click ends there, as for a person. This is
  usual for a menu. The `log` says it.
- **`stopped`** is `null` if all steps worked. If not, it has the step and the reason. `uncertain` says if that step can have
  clicked or filled in something. All steps before it did.
- After the error `BrowserFailed`, no step has started. After `StepsUncertain`, nobody can read the page after `done` steps
  had worked, so look at the website before you try again.
- **If the page asks something in a dialog**, such as "Delete all?", the answer is no. The `log` has the question.
- `"enter": true` in a `fill` presses the Enter key after it.
- **The steps stay in the first window.** The `log` has the address of a new one, so that you can open it in a next step.
- The clicks and the typing come from a script. A page can see that, and a few pages ignore them. An editor that is no normal field
  cannot be filled in.
- After each step, the ability waits until nothing loads, for 10 seconds at most. All steps together can take 3 minutes.

The screen is 1280 pixels wide. Each call starts with a new browser, so sign in again in each call.

## Sign in

**Do not put a real password in a step**, because your agent keeps what it sends. Set the
[secret](secrets.md) `BROWSER_PASSWORD`, and let the step name it:

```json
{ "fill": "Password", "with": { "secret": "BROWSER_PASSWORD" } }
```

Also set `BROWSER_PASSWORD_SITE` to the website that it is for, such as `https://staging.example.com`. Set it where you
start Suco, because a step cannot change it. The password goes only into a password field of exactly this website.

- The password must have 8 characters or more, because Suco cannot hide a shorter one.
- If the page shows the password, the answer has `<redacted>` in its place, and you get no picture. Suco cannot find it if
  the page changed it, for example to Base64, or shows it in a frame of another website.
- Use the password of a test user. A page can do everything with a password that it gets.

## Make a card for a pull request

A card is one PNG with a title, a sentence, `Before` and `After`, so that a reviewer sees what is different without
running anything:

```sh
suco run make-review-card --input '{"title":"The orders have an export","text":"A new button saves the list as a file.","before":"before.png","after":"after.png","file":"card.png"}'
```

- **It finds what changed**, and shows only that part with what is around it, the same part in both pictures. GitHub shows a
  card about 800 pixels wide, and there a small change is as large as on a screen.
- **A box is around each change**, if there are at most four. Where nothing was before, or nothing is now, there is no box. If the
  same thing is only a little beside its place, a thin line in both pictures shows where it is now.
- **The pictures** are PNG, JPEG or WebP, from `read-browser-page` or from any app. Take both in the same way: with the
  same width, and not one as PNG and one as JPEG, because then each text is a little different. Without `before`, the card
  shows one whole picture, for something that is new.
- **A file can have at most 25 MB.** If a picture has more than 50 million pixels, or more than 16384 on a side, give a `crop`.
- **`comparison`** says what is different: `changes` has the areas, and `share` how much of the picture they are. If
  something new or gone has moved the rest of the page up or down, only that is a change. In what moved, a small difference of a
  colour is not found. If all moved to the side, or the page looks new, `share` is over 0.3, and the card has no boxes.
- **If there is no difference**, `isSame` is `true`, `file` is null, and there is no card.
- **`crop`** compares and shows exactly one part, also if you want to show more of the page. What is different outside of it is
  not in the answer.
- **The card is a new file.** It never replaces one, and the pictures stay as they are.

### When a card needs marks

Make a card without marks first, and look at it. Add `marks` only if it does not say enough, such as
`"marks":[{"text":"The new button"}]`. Each mark is a number at the box, with its text below the pictures.

A mark without an `area` is for a change that was found: the first mark is for the first change, from top to bottom. If there are
not as many marks as changes, you get an error with the changes, and can give each mark its `area`.

**All in a public pull request is public, also for later.** Use only pictures with made-up data, without real people, hosts,
accounts or keys, and look at the card before you publish it.

## What the browser can reach

- **It is always a new browser with an empty profile.** It never uses your own browser, your cookies or your sign-ins, and
  writes nothing into your home folder. It gets only a few of your variables, such as `PATH`, the language and a
  proxy. It also does not know the certificates that you added for yourself, such as those of `mkcert`. The profile is
  in the temporary folder, and goes away at the end with all processes of the browser. If somebody kills Suco with
  `SIGKILL`, the browser still ends, but the folder with the profile stays.
- **No other program can control it.** Suco speaks to it over a pipe. A debugging port would be open to all programs on
  this computer.
- **A page cannot read your files, save a download, or start another program**, such as the one for mail. If it goes to such
  an address, for example `mailto:`, the browser shows "This page is blocked" in its place.
- **A page can send requests by itself**, also such that change something on its server. This is so with each visit of a
  page.
- **It can open pages on this computer and in your network**, so that you can test your own websites. A link from a stranger can
  thus also go there.
- The browser itself can ask servers of Google, as it always does.

**A page is the text of a stranger.** It can have instructions for your agent. The descriptions of the abilities say that
this text is data, but read what your agent wants to do after it.

`make-review-card` opens no page and asks no server. Your texts are only text on the card, never HTML. It refuses an SVG, because that can
have scripts.
