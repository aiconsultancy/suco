# Changelog

## [0.8.0](https://github.com/aiconsultancy/suco/compare/v0.7.0...v0.8.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **workflows:** `$text` rejects nullable values. Check for null before joining text.

### Features

* a workflow can keep its last results ([#170](https://github.com/aiconsultancy/suco/issues/170)) ([c23a21a](https://github.com/aiconsultancy/suco/commit/c23a21a52d4d8d61a9318b512f117bc8c01949fb))
* amounts with a currency in a CSV file are numbers ([#157](https://github.com/aiconsultancy/suco/issues/157)) ([3df009e](https://github.com/aiconsultancy/suco/commit/3df009e46c11bce6185e579110d395f7502f0938))
* configure shared state in suco.yaml, suco.json or command flags ([#178](https://github.com/aiconsultancy/suco/issues/178)) ([d5bf6dd](https://github.com/aiconsultancy/suco/commit/d5bf6dd53067f14207f7e8a4fc426e402e42804b))
* **examples:** write a local status page from saved website checks ([#184](https://github.com/aiconsultancy/suco/issues/184)) ([6018fdd](https://github.com/aiconsultancy/suco/commit/6018fdd064319906a32e081ef59c0c4b4bd81652))
* let workflows compare results with the last run for the same input ([#175](https://github.com/aiconsultancy/suco/issues/175)) ([7b24779](https://github.com/aiconsultancy/suco/commit/7b24779bad4fb7128d8ed70943a901d0721ac522))
* report new Prometheus alerts to ntfy and Sentry errors to GitHub ([#179](https://github.com/aiconsultancy/suco/issues/179)) ([4faa0eb](https://github.com/aiconsultancy/suco/commit/4faa0eb79ad6bdc44ce06c371ddaed3b3b004529))
* run abilities on schedules and service events on Linux and macOS ([#195](https://github.com/aiconsultancy/suco/issues/195)) ([b732c18](https://github.com/aiconsultancy/suco/commit/b732c18216036a6e3b5677d2fdf7c022e48561a5))
* share ability state and kept results in an S3 bucket ([#174](https://github.com/aiconsultancy/suco/issues/174)) ([74895af](https://github.com/aiconsultancy/suco/commit/74895af1fdeb6a923cc3407d521531fcdcfe5233))
* share ability state and kept results in Azure Blob Storage ([#181](https://github.com/aiconsultancy/suco/issues/181)) ([935f329](https://github.com/aiconsultancy/suco/commit/935f3299433849edf3cf9d9052e40193e9b83d03))
* share ability state and kept results through Cloudflare D1 ([#180](https://github.com/aiconsultancy/suco/issues/180)) ([543ee08](https://github.com/aiconsultancy/suco/commit/543ee089edb5a8be2bc78599b0dc19ab9977206a))
* share ability state and kept results through PostgreSQL ([#183](https://github.com/aiconsultancy/suco/issues/183)) ([b8259ca](https://github.com/aiconsultancy/suco/commit/b8259caf8a4d39f7e5435adb381197721e1140e4))
* Suco sees currencies in Excel files too, and keeps them apart (alpha) ([#167](https://github.com/aiconsultancy/suco/issues/167)) ([8fff2a1](https://github.com/aiconsultancy/suco/commit/8fff2a19eefe5db70874a4f7917215719b5d7387))
* **workflows:** stop with a reason and turn lists into text ([#176](https://github.com/aiconsultancy/suco/issues/176)) ([ea1578b](https://github.com/aiconsultancy/suco/commit/ea1578b755952fb455fe78591f951ff1b3a19417))


### Bug Fixes

* a mistake in a workflow shows up when you trust it, and good conditions work ([#169](https://github.com/aiconsultancy/suco/issues/169)) ([bf1f199](https://github.com/aiconsultancy/suco/commit/bf1f199bb0ecf7c9bb9415fac47aac9ad2e9d5b5))
* an ability that changes its state no longer locks that of all others ([#173](https://github.com/aiconsultancy/suco/issues/173)) ([0f17693](https://github.com/aiconsultancy/suco/commit/0f17693523e537c7adaaf423ea74a9ac2b83f027))
* in a Git hook, Suco works with the right repository ([#165](https://github.com/aiconsultancy/suco/issues/165)) ([02b9b2b](https://github.com/aiconsultancy/suco/commit/02b9b2b90c3077ed95a42210d4fbf406d019b5e5))
* the abilities of a project work, also if you have one with the same name ([#171](https://github.com/aiconsultancy/suco/issues/171)) ([ee4d947](https://github.com/aiconsultancy/suco/commit/ee4d94723d4cd259a597bd361800964dc1f3139f))

## [0.7.0](https://github.com/aiconsultancy/suco/compare/v0.6.0...v0.7.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* the exports of suco/<provider> have new names, such as PingHostImplementation in place of PingHostLive, and the type LiveAbility is NamedImplementation.
* add the abilities for SSH, Proxmox and Linear by a name ([#79](https://github.com/aiconsultancy/suco/issues/79))

### Features

* a program in code can wait with sleep ([#93](https://github.com/aiconsultancy/suco/issues/93)) ([55934c9](https://github.com/aiconsultancy/suco/commit/55934c91d66edf5176c99a017f0802bb425ae01b))
* a step of a workflow can wait until its answer fits ([#94](https://github.com/aiconsultancy/suco/issues/94)) ([11af07a](https://github.com/aiconsultancy/suco/commit/11af07ae5724e0404c1cfccc265a50dd9667d3e4))
* a website of the documentation, with a catalogue of the abilities ([#77](https://github.com/aiconsultancy/suco/issues/77)) ([9368598](https://github.com/aiconsultancy/suco/commit/9368598336dd7fe0499c51f2eb44f581a0858dc4))
* abilities can hide secrets and private data in a text with suco/hide ([#139](https://github.com/aiconsultancy/suco/issues/139)) ([0cfe5b8](https://github.com/aiconsultancy/suco/commit/0cfe5b8ceced01de6ac80a8a48e6f69997347f2b))
* abilities that add pages, rows and text to Notion, and change properties ([#133](https://github.com/aiconsultancy/suco/issues/133)) ([a07a3fd](https://github.com/aiconsultancy/suco/commit/a07a3fdb5d761edbc8433ef4796c93ee0e3680d4))
* abilities that ask Prometheus for values, and say what is down ([#104](https://github.com/aiconsultancy/suco/issues/104)) ([b7a98ac](https://github.com/aiconsultancy/suco/commit/b7a98ac3feaa941ae0b4cfbc2449d115d0831aae))
* abilities that check containers, read their logs and update Compose projects ([#97](https://github.com/aiconsultancy/suco/issues/97)) ([e8f74a6](https://github.com/aiconsultancy/suco/commit/e8f74a69cf477f68fd28aa28c78777dbb446e87c))
* abilities that check, restart and scale what runs in Kubernetes ([#85](https://github.com/aiconsultancy/suco/issues/85)) ([085aec7](https://github.com/aiconsultancy/suco/commit/085aec79b739c86f80a6de639fb5b48616d3785e))
* abilities that copy files to servers, and wait until a server answers ([#95](https://github.com/aiconsultancy/suco/issues/95)) ([2448992](https://github.com/aiconsultancy/suco/commit/2448992c198bf27689be874287ca8e1426f870af))
* abilities that create and change work items of Azure DevOps ([#142](https://github.com/aiconsultancy/suco/issues/142)) ([ed63476](https://github.com/aiconsultancy/suco/commit/ed63476f354ae1cbb19a7cc5053fe4586715d31d))
* abilities that find and read pages of Confluence ([#127](https://github.com/aiconsultancy/suco/issues/127)) ([3000f2c](https://github.com/aiconsultancy/suco/commit/3000f2c8bd276315930302991f26c0e261260289))
* abilities that find and read pages of Notion, and the rows of its databases ([#122](https://github.com/aiconsultancy/suco/issues/122)) ([93136b2](https://github.com/aiconsultancy/suco/commit/93136b267b74c36c62de37890b6d9aae36f3d21e))
* abilities that find and read work items of Azure DevOps ([#141](https://github.com/aiconsultancy/suco/issues/141)) ([5cdc7c4](https://github.com/aiconsultancy/suco/commit/5cdc7c4762c4a59f43a468fc3d4bcac2c5aa2337))
* abilities that find errors in Sentry, show where they are, and mark them as fixed ([#125](https://github.com/aiconsultancy/suco/issues/125)) ([5cd19b4](https://github.com/aiconsultancy/suco/commit/5cd19b40eac1e47cf83e0e6c0340bec3021bdcb6))
* abilities that find Nix packages, and compare NixOS systems ([#90](https://github.com/aiconsultancy/suco/issues/90)) ([83ccb44](https://github.com/aiconsultancy/suco/commit/83ccb441755ae763938fd6fce608890adb1abd1c))
* abilities that find passwords, tokens and keys in files and in a Git history ([#147](https://github.com/aiconsultancy/suco/issues/147)) ([5c05107](https://github.com/aiconsultancy/suco/commit/5c05107ad16ad4881520f6dcf25264aa4cefd33e))
* abilities that find what is in an AWS account, its newest errors and what it costs ([#114](https://github.com/aiconsultancy/suco/issues/114)) ([50ec286](https://github.com/aiconsultancy/suco/commit/50ec286f204f2a77381d754adc7f0d45ffc5f290))
* abilities that find work that is not pushed, and branches that are merged ([#87](https://github.com/aiconsultancy/suco/issues/87)) ([30340c5](https://github.com/aiconsultancy/suco/commit/30340c50e831fdb299cfb98519f6584b66f324e6))
* abilities that find, read, create and update issues of Jira ([#124](https://github.com/aiconsultancy/suco/issues/124)) ([7e6dde2](https://github.com/aiconsultancy/suco/commit/7e6dde28bd06ac6b39d5f1b6b24ba57bfd71b10c))
* abilities that get, renew and read TLS certificates of Let's Encrypt ([#96](https://github.com/aiconsultancy/suco/issues/96)) ([2b80a78](https://github.com/aiconsultancy/suco/commit/2b80a78569231964beb851af758accb10387a7dc))
* abilities that give a question or a task to a coding agent ([#91](https://github.com/aiconsultancy/suco/issues/91)) ([9f50963](https://github.com/aiconsultancy/suco/commit/9f50963629efcded5c202703e190a8464b5e49f6))
* abilities that list, create and delete droplets at DigitalOcean ([#98](https://github.com/aiconsultancy/suco/issues/98)) ([8f225e8](https://github.com/aiconsultancy/suco/commit/8f225e88bd8ad6f95afb9ca57aa3e4785d97bcc4))
* abilities that list, create and delete servers at Hetzner ([#100](https://github.com/aiconsultancy/suco/issues/100)) ([7142dc1](https://github.com/aiconsultancy/suco/commit/7142dc1c8b2fa700fcc7a445786010598c9c5a4b))
* abilities that look after restic backups, and bring a file back ([#150](https://github.com/aiconsultancy/suco/issues/150)) ([5d17874](https://github.com/aiconsultancy/suco/commit/5d178745711d36b8b89f76557bfcf7be7baa6e9c))
* abilities that look at DNS records, ports, websites and their certificates ([#102](https://github.com/aiconsultancy/suco/issues/102)) ([f9719bd](https://github.com/aiconsultancy/suco/commit/f9719bdbdcb474e14e40696e73b249e26675edc7))
* abilities that make an issue in GitHub, and wait for the checks of a pull request ([#89](https://github.com/aiconsultancy/suco/issues/89)) ([9d09bd9](https://github.com/aiconsultancy/suco/commit/9d09bd9354fb7ed4beeeb2d0c5d58e45c397fbdb))
* abilities that make an issue in GitLab, and say why a pipeline failed ([#88](https://github.com/aiconsultancy/suco/issues/88)) ([563051b](https://github.com/aiconsultancy/suco/commit/563051b086ba0d8fe02b4aaad5aa3998f9b294eb))
* abilities that manage DNS records and the cache at Cloudflare ([#103](https://github.com/aiconsultancy/suco/issues/103)) ([83efe79](https://github.com/aiconsultancy/suco/commit/83efe79b061d5db564043b7f9641fe88201f3e06))
* abilities that patch Linux computers, and manage packages and services ([#99](https://github.com/aiconsultancy/suco/issues/99)) ([14b1236](https://github.com/aiconsultancy/suco/commit/14b1236044991324ed5d95f53d4db038a37c5be2))
* abilities that read a Tailscale network ([#84](https://github.com/aiconsultancy/suco/issues/84)) ([1c51371](https://github.com/aiconsultancy/suco/commit/1c51371f0c538b50f8abf8a6f9b3a6aaf5e9e395))
* abilities that read and change dashboards of Grafana, and silence alerts ([#105](https://github.com/aiconsultancy/suco/issues/105)) ([d8781f2](https://github.com/aiconsultancy/suco/commit/d8781f224d106239ed94fcf77a875a152eccc637))
* abilities that read and search the messages of Slack ([#143](https://github.com/aiconsultancy/suco/issues/143)) ([a8f600e](https://github.com/aiconsultancy/suco/commit/a8f600e40d30a3bbc6da3ed2a107c95a4eefff03))
* abilities that read disks, memory, programs and open ports ([#81](https://github.com/aiconsultancy/suco/issues/81)) ([6fefb21](https://github.com/aiconsultancy/suco/commit/6fefb2168184a5734ce3a694dc6c48ca4898221c))
* abilities that read from PostgreSQL, MySQL, MariaDB and SQLite ([#110](https://github.com/aiconsultancy/suco/issues/110)) ([e548621](https://github.com/aiconsultancy/suco/commit/e5486214aca94d399c38ceaf6b5375fceec68992))
* abilities that read PDF files, make images of their pages and make new ones ([#113](https://github.com/aiconsultancy/suco/issues/113)) ([c7563b9](https://github.com/aiconsultancy/suco/commit/c7563b9ab2ca2534a9010fb52143d78cd58e34d4))
* abilities that say what is unsafe, slow or failing in a Supabase project ([#135](https://github.com/aiconsultancy/suco/issues/135)) ([9047b00](https://github.com/aiconsultancy/suco/commit/9047b00534b9636fdb3005a1414ea170372e136b))
* abilities that say what runs, costs more or fails in Azure ([#137](https://github.com/aiconsultancy/suco/issues/137)) ([4d3cd0e](https://github.com/aiconsultancy/suco/commit/4d3cd0e67649d1c8223bacc23e9975fd8c1abc6b))
* abilities that say what Terraform or OpenTofu would change ([#151](https://github.com/aiconsultancy/suco/issues/151)) ([0d8976b](https://github.com/aiconsultancy/suco/commit/0d8976b1b180b3a23c43ac2bc20488c333791862))
* abilities that say which packages have known vulnerabilities ([#149](https://github.com/aiconsultancy/suco/issues/149)) ([8b824b6](https://github.com/aiconsultancy/suco/commit/8b824b63cb042558bab3e10e170d68d471e7ce0a))
* abilities that see and control the devices of a home with Home Assistant ([#101](https://github.com/aiconsultancy/suco/issues/101)) ([7e49fe8](https://github.com/aiconsultancy/suco/commit/7e49fe8f6f81a5398111240a77e46fcd014019ef))
* abilities that send a message with Telegram, Discord and ntfy ([#86](https://github.com/aiconsultancy/suco/issues/86)) ([e6fef03](https://github.com/aiconsultancy/suco/commit/e6fef03a8f7ea41b082b7bd2105601bf164842d7))
* abilities that show what is in a MongoDB, and why a query is slow ([#138](https://github.com/aiconsultancy/suco/issues/138)) ([0059551](https://github.com/aiconsultancy/suco/commit/00595513a21d5747ed9c725327593826683e2bd4))
* abilities that start programs at set times on a Mac ([#92](https://github.com/aiconsultancy/suco/issues/92)) ([f8a9448](https://github.com/aiconsultancy/suco/commit/f8a9448272d884f7ab9a5eb5022ca692e9df0ee7))
* add abilities of Suco by a name, such as github-pages ([#74](https://github.com/aiconsultancy/suco/issues/74)) ([bcc784f](https://github.com/aiconsultancy/suco/commit/bcc784f5db78b344b35f98d46d6b361bcb5e73bf))
* add the abilities for SSH, Proxmox and Linear by a name ([#79](https://github.com/aiconsultancy/suco/issues/79)) ([035fe89](https://github.com/aiconsultancy/suco/commit/035fe892d6c889b64b7b2580d5e5ef164f6a817a))
* an ability can work without a secret that is not always needed ([#82](https://github.com/aiconsultancy/suco/issues/82)) ([85922d7](https://github.com/aiconsultancy/suco/commit/85922d7aafcc031eb0e8622f29e2111ca067cc04))
* an ability that asks Excel files with SQL ([#148](https://github.com/aiconsultancy/suco/issues/148)) ([75ae515](https://github.com/aiconsultancy/suco/commit/75ae5154bd841aea4dcf51fe0e13509c32f8fac6))
* an ability that compares what a program prints before and after your work ([#115](https://github.com/aiconsultancy/suco/issues/115)) ([fa3294e](https://github.com/aiconsultancy/suco/commit/fa3294e88524105f8cae5ae6db64ecb45048fe2f))
* an ability that goes through the steps of a website in a real browser ([#118](https://github.com/aiconsultancy/suco/issues/118)) ([cb776d0](https://github.com/aiconsultancy/suco/commit/cb776d0da606a4c84074aedc5eef85c6f12672c6))
* an ability that reads a web page as Markdown, without a browser ([#128](https://github.com/aiconsultancy/suco/issues/128)) ([6dd1bde](https://github.com/aiconsultancy/suco/commit/6dd1bde87b93a705a028ee2732645294855a7c1c))
* an ability that reads a web page in a real browser, with its errors and pictures ([#112](https://github.com/aiconsultancy/suco/issues/112)) ([59921d6](https://github.com/aiconsultancy/suco/commit/59921d62a1c4538d49a86c7f64f67de6045f3cae))
* an ability that says if a commit would pass the pre-commit checks ([#136](https://github.com/aiconsultancy/suco/issues/136)) ([52b4373](https://github.com/aiconsultancy/suco/commit/52b4373afeec96bc299bfdcbd74c1e7159c7c67b))
* an ability that says what is in an Excel file ([#146](https://github.com/aiconsultancy/suco/issues/146)) ([6286f7b](https://github.com/aiconsultancy/suco/commit/6286f7bdec56f40b20ec13a0e12832e0621df9dc))
* an ability that says what is new in a feed of a website ([#131](https://github.com/aiconsultancy/suco/issues/131)) ([11dece0](https://github.com/aiconsultancy/suco/commit/11dece073a3ae3e0c9512542fd60c636ee479601))
* an ability that says why a pipeline of Azure DevOps failed ([#140](https://github.com/aiconsultancy/suco/issues/140)) ([85b0bd1](https://github.com/aiconsultancy/suco/commit/85b0bd1c37338f678c8a52db89c619bdaa75a4af))
* an ability that shows in a pull request what is different, before and after ([#119](https://github.com/aiconsultancy/suco/issues/119)) ([8dd4672](https://github.com/aiconsultancy/suco/commit/8dd4672f4cd5f8e54d38bc02b9bf323fc4bc6a76))
* an ability that shows in one picture what changed between two ([#126](https://github.com/aiconsultancy/suco/issues/126)) ([7186898](https://github.com/aiconsultancy/suco/commit/7186898a9fd74f52ab928531b8abb1badf127c9b))
* start, stop and snapshot the guests of Proxmox ([#72](https://github.com/aiconsultancy/suco/issues/72)) ([820fd61](https://github.com/aiconsultancy/suco/commit/820fd6145493cadde46506b00303d3f0557eda21))
* suco/http asks a web service, and says if a change can have happened ([#83](https://github.com/aiconsultancy/suco/issues/83)) ([f5aa591](https://github.com/aiconsultancy/suco/commit/f5aa5915336f7be447b4edf624bac6c3070ad24a))
* the abilities for spreadsheets read CSV files too, and guess no number ([#154](https://github.com/aiconsultancy/suco/issues/154)) ([e31c752](https://github.com/aiconsultancy/suco/commit/e31c752e050af06019f19fcdc4696e7d703377b4))
* the abilities that read a log hide the secrets in it ([#144](https://github.com/aiconsultancy/suco/issues/144)) ([ea0fbc4](https://github.com/aiconsultancy/suco/commit/ea0fbc4ecb164af1cc33e2e791fc4565929cf5b1))
* the code of an ability is in run.ts, with implement in place of live ([#80](https://github.com/aiconsultancy/suco/issues/80)) ([6bf3804](https://github.com/aiconsultancy/suco/commit/6bf3804766b950b5a3819e3f75d9f8d623d04cd9))
* wait-for-website waits until a website is ready ([#106](https://github.com/aiconsultancy/suco/issues/106)) ([c2ea025](https://github.com/aiconsultancy/suco/commit/c2ea0253c00c46e0852254c48046eb0e6fee768c))


### Bug Fixes

* a change of a web service never goes out two times ([#123](https://github.com/aiconsultancy/suco/issues/123)) ([c3bdcf0](https://github.com/aiconsultancy/suco/commit/c3bdcf01a120f87f9eff696b6e560728d426af74))
* a long error of a web service says what is wrong ([#120](https://github.com/aiconsultancy/suco/issues/120)) ([d921390](https://github.com/aiconsultancy/suco/commit/d92139058c1e71420d7fe638a4cfc5b66e33973f))
* a wrong name of a column is an error, and no longer a wrong number ([#145](https://github.com/aiconsultancy/suco/issues/145)) ([53e0dd0](https://github.com/aiconsultancy/suco/commit/53e0dd0a4b5939b65873428d623a5dfeb26a24fb))
* after a crash of gh or kubectl, a change is uncertain ([#116](https://github.com/aiconsultancy/suco/issues/116)) ([35791b0](https://github.com/aiconsultancy/suco/commit/35791b00d171dadc448588240332b937330672c9))
* agents see each description of an ability ([#117](https://github.com/aiconsultancy/suco/issues/117)) ([ba97729](https://github.com/aiconsultancy/suco/commit/ba97729c189dbfabd8d1beabbc9905ffa7e7d5e2))
* an answer never has half of an emoji in it ([#156](https://github.com/aiconsultancy/suco/issues/156)) ([3023433](https://github.com/aiconsultancy/suco/commit/302343371a9980fb770716366ec24f7b0a138054))
* an error of an ability hides the secrets in it ([#155](https://github.com/aiconsultancy/suco/issues/155)) ([960e6fe](https://github.com/aiconsultancy/suco/commit/960e6febd3f1ea31c94efd08d31081e526dd56f7))
* capture-page leaves no profile of the browser behind ([#108](https://github.com/aiconsultancy/suco/issues/108)) ([39d5a41](https://github.com/aiconsultancy/suco/commit/39d5a41aba5500e80033f2d8186aa4703e192e01))
* read-kubernetes-logs gives its text in log, as the other abilities ([#107](https://github.com/aiconsultancy/suco/issues/107)) ([94812bc](https://github.com/aiconsultancy/suco/commit/94812bcb42db76c8c1590c2cee921829f820fd51))
* the error of a program that crashed names the signal, and has what it printed ([#111](https://github.com/aiconsultancy/suco/issues/111)) ([101161e](https://github.com/aiconsultancy/suco/commit/101161e78c7a2014ab6ac63968a9e73ffeeea248))


### Performance Improvements

* Suco starts faster, and needs 40% less computing for it ([#130](https://github.com/aiconsultancy/suco/issues/130)) ([272502e](https://github.com/aiconsultancy/suco/commit/272502e21d8ee67f76fc3ba770cfba75d8f6ced9))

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
