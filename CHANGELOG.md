# Changelog

## [0.6.0](https://github.com/aiconsultancy/suco/compare/v0.5.0...v0.6.0) (2026-12-26)


### Features

* read secrets from 1Password, a cloud or an encrypted file ([#70](https://github.com/aiconsultancy/suco/issues/70)) ([eb24c02](https://github.com/aiconsultancy/suco/commit/eb24c02abfe054c17252fe89dc0afe57ba769479))

## [0.5.0](https://github.com/aiconsultancy/suco/compare/v0.4.0...v0.5.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* `RunLog.recent` of `suco/runs` takes a query, such as `{ ability: "ping-host" }`, and not a name. `RunHistoryUnavailable` has no field `ability` any more, `RootRun` has the new fields `session` and `trace`, and `readHistory` takes only the read.
* **workshop:** the field `import` in the output of `suco show` was a path, such as suco/hosts, and is now one or more lines of TypeScript.

### Features

* **cli:** join separate calls in one trace ([#55](https://github.com/aiconsultancy/suco/issues/55)) ([15c88ce](https://github.com/aiconsultancy/suco/commit/15c88ceb6054c58978fb9eee7d002ad4febf3738))
* **cli:** send traces and logs with OpenTelemetry ([#54](https://github.com/aiconsultancy/suco/issues/54)) ([5ab6ec9](https://github.com/aiconsultancy/suco/commit/5ab6ec9c182919bc63717b0a801922d59afeb69b))
* **cli:** tell agents which ability does the work of others ([#59](https://github.com/aiconsultancy/suco/issues/59)) ([b35dde1](https://github.com/aiconsultancy/suco/commit/b35dde1d55cc95fe9f4788a36ab888304d7c8b1e))
* **codex:** show the names of the abilities in Codex too ([#47](https://github.com/aiconsultancy/suco/issues/47)) ([88dd0e7](https://github.com/aiconsultancy/suco/commit/88dd0e75f121260e0fdb339f469f005d4dbeb0d1))
* find runs by the session of an agent and by name ([#56](https://github.com/aiconsultancy/suco/issues/56)) ([d5a659f](https://github.com/aiconsultancy/suco/commit/d5a659f1be3b6c0bb782f6b027a9d4fb9dd3bd42))
* **hosts:** run a script on servers over SSH ([#68](https://github.com/aiconsultancy/suco/issues/68)) ([fa1a9fc](https://github.com/aiconsultancy/suco/commit/fa1a9fccaec353a9cf67f40a7a75d0ae20887eab))
* let agents take pictures of pages and read traces ([#52](https://github.com/aiconsultancy/suco/issues/52)) ([421c6a4](https://github.com/aiconsultancy/suco/commit/421c6a47afe544e509b2ce7ed5c7b644fa4cca7f))
* list the nodes and guests of Proxmox ([#69](https://github.com/aiconsultancy/suco/issues/69)) ([44453f9](https://github.com/aiconsultancy/suco/commit/44453f947495f4887e433a660474fb6e3af4e03c))
* load workflows from YAML and JSONC files ([#58](https://github.com/aiconsultancy/suco/issues/58)) ([a0ce769](https://github.com/aiconsultancy/suco/commit/a0ce769640572fc8c986a9523fe75f4c00078ad3))
* make an ability of a workflow in YAML ([#57](https://github.com/aiconsultancy/suco/issues/57)) ([1e8c719](https://github.com/aiconsultancy/suco/commit/1e8c7195489ed077ced87ccd53ef5a5d6aa6be80))
* tell agents about workflows in YAML ([#64](https://github.com/aiconsultancy/suco/issues/64)) ([e5fe69c](https://github.com/aiconsultancy/suco/commit/e5fe69c39c989e8297178c22c520486a86f5f35f))
* **workshop:** give agents all they need to write an ability ([#50](https://github.com/aiconsultancy/suco/issues/50)) ([03b1426](https://github.com/aiconsultancy/suco/commit/03b1426938d89933442b733f7d541ba4f09d7d47))


### Bug Fixes

* **cli:** put all calls of a program in one trace ([#60](https://github.com/aiconsultancy/suco/issues/60)) ([9fa3f32](https://github.com/aiconsultancy/suco/commit/9fa3f32b6e2db54d3145a30f663a8ac78054a760))
* **core:** lose no field of an output that is one of two types ([#65](https://github.com/aiconsultancy/suco/issues/65)) ([eb68883](https://github.com/aiconsultancy/suco/commit/eb68883b88f3e66e0c7ec9527d4c4ec474b2d47a))
* **core:** report an ability whose code gives no effect ([#49](https://github.com/aiconsultancy/suco/issues/49)) ([15783fd](https://github.com/aiconsultancy/suco/commit/15783fdcd24eb67d576526957b1d20d48edd14f7))
* **library:** ask only once about code that did not change ([#62](https://github.com/aiconsultancy/suco/issues/62)) ([82f58c4](https://github.com/aiconsultancy/suco/commit/82f58c4b1b2781cafe4d810df5a7a95e78562eab))
* say only what is wrong in a workflow ([#63](https://github.com/aiconsultancy/suco/issues/63)) ([8935682](https://github.com/aiconsultancy/suco/commit/89356829c596b938e20e3bcf7b24a88777e6114f))

## [0.4.0](https://github.com/aiconsultancy/suco/compare/v0.3.0...v0.4.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* **core:** Suco ignored an unknown input field before, and now refuses the call.
* **cli:** if somebody else committed the code, `suco trust` fails for an agent and asks it to give the command to the user. This is guidance, and not a guarantee. On a build server, set `CI`.

### Features

* **cli:** add suco remind, which tells agents about Suco in AGENTS.md ([#37](https://github.com/aiconsultancy/suco/issues/37)) ([37fea43](https://github.com/aiconsultancy/suco/commit/37fea430f8018e6336468ae978372c7082bb5da7))
* **cli:** ask a person before `suco trust` takes code that others committed ([a0c5f35](https://github.com/aiconsultancy/suco/commit/a0c5f350ed9ea7c536bb1a5c33fbd6ac51844d54))
* **cli:** tell agents which abilities a project has ([#45](https://github.com/aiconsultancy/suco/issues/45)) ([ce2a659](https://github.com/aiconsultancy/suco/commit/ce2a65918b13bb7e9b97babab7a75d1ed21f855d))
* let agents trust what they wrote in the same session ([#38](https://github.com/aiconsultancy/suco/issues/38)) ([0d9fd59](https://github.com/aiconsultancy/suco/commit/0d9fd591a83aabc41f6dbdfa5157f83c851a0f74))


### Bug Fixes

* **core:** refuse input fields that an ability does not have ([#44](https://github.com/aiconsultancy/suco/issues/44)) ([d3bf24b](https://github.com/aiconsultancy/suco/commit/d3bf24b1c0af0435b504d3ae63f1d33a8f849768))
* **npm:** build the public @aiconsultancy/suco package ([#41](https://github.com/aiconsultancy/suco/issues/41)) ([5fdaf7c](https://github.com/aiconsultancy/suco/commit/5fdaf7c194c900f9749cf4f232fc868be589dd8d))

## [0.3.0](https://github.com/aiconsultancy/suco/compare/v0.2.0...v0.3.0) (2026-12-25)


### Features

* put the examples in the npm package ([#31](https://github.com/aiconsultancy/suco/issues/31)) ([83d1ce2](https://github.com/aiconsultancy/suco/commit/83d1ce22df536c00306899421737d92d6031cf9d))
* run commands in an ability with suco/commands ([#25](https://github.com/aiconsultancy/suco/issues/25)) ([d54ff96](https://github.com/aiconsultancy/suco/commit/d54ff960c644040b86a6c49b179773b03e44c9d3))

## [0.2.0](https://github.com/aiconsultancy/suco/compare/v0.1.0...v0.2.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **files:** `write-file` has no `overwrite`. Use `replace-file` to replace a file.
* **cli:** Install the Subspace collection and use owner-qualified names. The suco/subspace provider export and its Worker layer are removed. See SUBSPACE.md for the transition pin.

### Features

* **cli:** combine abilities in code ([#23](https://github.com/aiconsultancy/suco/issues/23)) ([448050c](https://github.com/aiconsultancy/suco/commit/448050c7620f58315999dbdfecd6ea0761f502ed))
* **cli:** make Subspace an optional collection ([#6](https://github.com/aiconsultancy/suco/issues/6)) ([8231593](https://github.com/aiconsultancy/suco/commit/82315930ca1e9b21f14243373b7de782b8a80708))
* **files:** write only new files, and replace one with replace-file ([#24](https://github.com/aiconsultancy/suco/issues/24)) ([82e3a46](https://github.com/aiconsultancy/suco/commit/82e3a463ea0643d812554044da8ec9bef74f4837))
* **workshop:** create an ability in any project ([#21](https://github.com/aiconsultancy/suco/issues/21)) ([aadb429](https://github.com/aiconsultancy/suco/commit/aadb429c1f62c3f3a9ffd421f74a1a7b2378bac2))


### Bug Fixes

* **library:** keep the old abilities if suco add cannot put them back ([#11](https://github.com/aiconsultancy/suco/issues/11)) ([041d3b4](https://github.com/aiconsultancy/suco/commit/041d3b4484ffcf5054b506e12460789351e3d79d))


### Performance Improvements

* **runs:** keep a run as a row, without Alchemy Domain ([#14](https://github.com/aiconsultancy/suco/issues/14)) ([1b42140](https://github.com/aiconsultancy/suco/commit/1b42140d45005e325cc410cdcca879c3f2faa820))

## 0.1.0 (2026-12-24)


### Features

* a package for each part of Suco, and a provider for each area ([3e959c4](https://github.com/aiconsultancy/suco/commit/3e959c4aa86daade9bfe7c876d3c8dbff1d95c98))
* add a binary for each system to a release ([#2](https://github.com/aiconsultancy/suco/issues/2)) ([a3fb867](https://github.com/aiconsultancy/suco/commit/a3fb86785d531fe4b07f1489a603c65251796c5e))
* add abilities for Subspace issues ([13fbfb1](https://github.com/aiconsultancy/suco/commit/13fbfb14f7ede480663f1609a5f3cb9e2888a2aa))
* add abilities for Subspace projects and decisions ([2c06167](https://github.com/aiconsultancy/suco/commit/2c061679f0425a1351e06ce75a501e6628cc5959))
* add abilities from a Git repository with suco add ([46f4953](https://github.com/aiconsultancy/suco/commit/46f4953a6a82ce7ee349896c6e8084f185841395))
* add typed abilities with a CLI and MCP server ([bb16b57](https://github.com/aiconsultancy/suco/commit/bb16b578d85a270d40760d5c1292321955c00e10))
* declare the secrets that an ability needs ([d22346f](https://github.com/aiconsultancy/suco/commit/d22346f479118aec446c2557e45d3fbb13b05360))
* find and create Linear issues ([7307d1e](https://github.com/aiconsultancy/suco/commit/7307d1e411d80f5f83e303089320cb27628ed8b4))
* find work that agents repeat ([a2d1ea1](https://github.com/aiconsultancy/suco/commit/a2d1ea190b01f0136759e9f9669bbad9023b73be))
* install suco as a plugin for Claude Code, Codex and OpenCode ([8486627](https://github.com/aiconsultancy/suco/commit/8486627d8a62e1e0b3b5c8d5ae6a76dd97d1f013))
* keep run history and state in the database of a program ([61d86c8](https://github.com/aiconsultancy/suco/commit/61d86c84500b387986821e7a014c75ccb2906d2b))
* keep run history on disk ([8d5ffb2](https://github.com/aiconsultancy/suco/commit/8d5ffb2d50b1ec21e0561f6ac6b35c284973a5bd))
* keep the last results of an ability ([37c13da](https://github.com/aiconsultancy/suco/commit/37c13daf2477dbb4ac804408fab2d88e50b4981c))
* let an ability remember data between calls ([13c033c](https://github.com/aiconsultancy/suco/commit/13c033c30470745e2594b35fe28557bad663f89f))
* **library:** install shared helpers with external collections ([2681d95](https://github.com/aiconsultancy/suco/commit/2681d95f60ccd8f4d692c3fccc1c72a6e1e4d4d1))
* **library:** put the owner before the name of an added ability ([10a3f8f](https://github.com/aiconsultancy/suco/commit/10a3f8ff695745f63085697883e7cf74b479d323))
* **library:** trust abilities that share code ([#3](https://github.com/aiconsultancy/suco/issues/3)) ([8805b1a](https://github.com/aiconsultancy/suco/commit/8805b1a4f600f609429052f018cabb6a1d440ae2))
* load a user's own abilities from ~/.agents/abilities ([c19aafe](https://github.com/aiconsultancy/suco/commit/c19aafe3df3aeefaf689bd92e3a29a4d91173cbd))
* run abilities of a project after the user trusts them ([3f61b76](https://github.com/aiconsultancy/suco/commit/3f61b76e0ec1519bcfcaec2c152d9d2963035d3c))
* share abilities, and find those of other people ([26d38df](https://github.com/aiconsultancy/suco/commit/26d38df9a14fea2440dd6541041669576ddcdc9a))
* **site:** add a website that suco builds and checks ([a119ece](https://github.com/aiconsultancy/suco/commit/a119ecebb0d3b56b3e123c95b1a2af67327e2b39))
* **site:** make the logo a word that is filled with juice ([a48c1db](https://github.com/aiconsultancy/suco/commit/a48c1dbac99ee461c1ff1e659b3139cb4519fd3c))
* **subspace:** use Subspace in a Worker, with a token ([7a9c7f3](https://github.com/aiconsultancy/suco/commit/7a9c7f3e745767b0c8803a6d199ece297bce4b90))
* use abilities as tools and workflow steps in Alchemy ([d7c246f](https://github.com/aiconsultancy/suco/commit/d7c246f91d4b0f1178daff0be09d594c929b125d))


### Bug Fixes

* close the history file when startup is stopped at any moment ([731fb97](https://github.com/aiconsultancy/suco/commit/731fb977f05b44b9c0b18f826cf63c4d31f4921e))
* do not let a project change how Suco runs ([38bf21c](https://github.com/aiconsultancy/suco/commit/38bf21c853cc5b500aa0e6d0078dbd41dc1b2d38))
* hide the secrets of used abilities, and other findings of a review ([8ee3f3c](https://github.com/aiconsultancy/suco/commit/8ee3f3cbe34cf820a2939ac69097ef2c705177dc))
* **library:** warn once about abilities that wait for trust ([#7](https://github.com/aiconsultancy/suco/issues/7)) ([d002b32](https://github.com/aiconsultancy/suco/commit/d002b32942691191bbb0763b6f7a66304cb866c2))
* use the user's project as the directory of the Codex plugin ([c704b72](https://github.com/aiconsultancy/suco/commit/c704b728592fa9ead74376a285200a4fbdc58c0a))


### Performance Improvements

* load less at start and free finished runs sooner ([cd432dc](https://github.com/aiconsultancy/suco/commit/cd432dc233afea5960c8b13188a1d459d3b46aa1))
* **runs:** write each run once, whatever the number of runs ([d2388d1](https://github.com/aiconsultancy/suco/commit/d2388d1ec43fe1f571f3b7593b1211d10e6213c8))
* start installed plugins from a compiled binary ([1de2fb1](https://github.com/aiconsultancy/suco/commit/1de2fb12fde6062b16005239aa5176a6a8639aff))
* wait less in host checks and ensure-linear-issue ([bfa07a4](https://github.com/aiconsultancy/suco/commit/bfa07a411be2b35f0d251ddaca5c8bd0d9a9e31a))
