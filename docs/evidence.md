# Show what a change does

A pull request is easier to review if it shows what is different, before and after. These abilities make that evidence, so
that a reviewer sees it without running anything.

| What changed                | Evidence                              | Ability                                       |
| --------------------------- | ------------------------------------- | --------------------------------------------- |
| What a program prints       | The difference between both outputs   | `compare-command-output`, with `suco add git` |
| What people see             | One picture with `Before` and `After` | `make-review-card`, with `suco add browser`   |
| How the parts work together | A diagram                             | None: GitHub draws [Mermaid](#a-diagram)      |
| Nothing that somebody sees  | The checks that ran                   | None: write what they would have found        |

`add-pull-request-evidence`, with `suco add github`, puts it into the pull request. It keeps one section `## Evidence`,
replaces it when you call it again, and leaves the rest of the text as it is.

## From the pictures to the pull request

Take one picture before your change and one after it, in the same way. `read-browser-page` says where its picture is. Then make
the card, look at it, and add it:

```sh
suco run read-browser-page --input '{"url":"http://localhost:3000/orders","widths":[1280]}'
suco run make-review-card --input '{"title":"The orders have an export","text":"A new button saves the list as a file.","before":"before.jpg","after":"after.jpg","file":"card.png"}'
suco run add-pull-request-evidence --input '{"repository":"acme/web","number":42,"commit":"1a2b3c4","items":[{"title":"The orders have an export","file":"card.png"}]}'
```

For the output of a program, one call runs it before and after your work, and gives the Markdown for an item:

```sh
suco run compare-command-output --input '{"base":"origin/main","setup":["bun","install"],"command":["bun","run","report"]}'
```

## What makes it good

- **Show what is there, not what you think.** Both sides come from the same command or the same page.
- **Keep it small.** One output or one picture that shows the change is better than five that show everything.
- **Add marks only for what a card does not say by itself.** It already has a box around each change.
- **No difference is no evidence.** The abilities say so clearly. Look for what does show the change.
- **Make it again** if you change what it shows.

> [!WARNING]
> In a public repository, the evidence is public too. A picture that you uploaded stays on GitHub, also if you take it out of
> the text. Use made-up data, and look at each picture and each output first.

## A diagram

Use one if a change moves work from one part to another, or changes the order of steps. Show what is new and what is gone
in one diagram, and not in two that a reader must compare:

```mermaid
flowchart LR
  app[Web app] -.->|gone| mail[Mail server]
  app -->|new| queue[Queue]
  queue --> worker[Worker]
  worker --> mail
  classDef new stroke:#1a7f37,stroke-width:3px
  class queue,worker new
```

An arrow with dots is gone, and a thick frame is new. The words on the arrows say it too, because not everybody sees the
colours. After you save the pull request, look at it once: GitHub shows an error in place of a diagram that it cannot draw.
