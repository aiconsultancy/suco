# Browser

Suco does not have these abilities built in. Add them first:

```sh
suco add browser
```

Two abilities use a real browser, so they see a page as a person does, after its scripts ran:

| Ability             | What it does                                                             |
| ------------------- | ------------------------------------------------------------------------ |
| `read-browser-page` | Gives the text of a page, what went wrong in it, and pictures of it      |
| `run-browser-steps` | Opens, fills in, clicks and waits, and says at which step it had to stop |

They need Chrome, Chromium or Edge on this computer. Suco looks for it in the usual places. For another program, set
`CHROME_PATH` to its path. Chrome does not start as root, for example in a container, so use another user there.

These abilities were tried with Chrome 157 and Chromium 155 on Linux. macOS, Windows and Edge were not tried.

## Read a page

```sh
suco run read-browser-page --input '{"url":"http://localhost:3000","widths":[1280,390]}'
```

- **`log`** has the errors in the console, the requests that failed, the dialogs, and each new window or download that the
  page wanted. Errors of a worker are not there. So an empty list says that the browser told Suco of nothing that went
  wrong in the time that it looked.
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
