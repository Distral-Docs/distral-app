# Changelog

All notable changes to Distral Docs are recorded here. Entries are written by
[release-please](https://github.com/googleapis/release-please) from
[Conventional Commits](https://www.conventionalcommits.org/) on `main`; see
[docs/releasing.md](docs/releasing.md).

## [0.33.0](https://github.com/Distral-Docs/distral-app/compare/v0.32.0...v0.33.0) (2027-01-02)


### Features

* access tokens on Community reach every space ([#308](https://github.com/Distral-Docs/distral-app/issues/308)) ([5a1a21d](https://github.com/Distral-Docs/distral-app/commit/5a1a21def4108ee9065f25aacf2809d470aadf2bea842a45a2e26a811cb0a932))
* Confluence XML import, attached documents and property queries ([#307](https://github.com/Distral-Docs/distral-app/issues/307)) ([3cea619](https://github.com/Distral-Docs/distral-app/commit/3cea619db98635d0d85a416f02ade6aefd81a6797568aacd1552d3f4cd870fc5))
* **ee:** SCIM users and audit log export ([#305](https://github.com/Distral-Docs/distral-app/issues/305)) ([568cb3d](https://github.com/Distral-Docs/distral-app/commit/568cb3df4b407b47f5c49a4d605b337ccd68ff97156740263908a674f4e0c7ef))
* page access rules and provider groups ([#306](https://github.com/Distral-Docs/distral-app/issues/306)) ([8f3a296](https://github.com/Distral-Docs/distral-app/commit/8f3a296e8a3a55f183118916421fad107f1a88e8dfa719eab7d7cd88dfa2c22a))
* public docs, off by default, with OpenAPI reference ([#304](https://github.com/Distral-Docs/distral-app/issues/304)) ([3fa3a7f](https://github.com/Distral-Docs/distral-app/commit/3fa3a7f990205a267cc3dbe62543b339f5821ce2ac330e5a85fa0f48b0277996))
* snapshots, one-command backup and restore, and a Helm chart ([#303](https://github.com/Distral-Docs/distral-app/issues/303)) ([d684a47](https://github.com/Distral-Docs/distral-app/commit/d684a479d62ede757ad04a2e788794bd71ca32e46d8d34cdf3203cf009205a47))


### Bug fixes

* close docs-zone page-rule leaks and export all SDK example manifests ([#310](https://github.com/Distral-Docs/distral-app/issues/310)) ([9985d01](https://github.com/Distral-Docs/distral-app/commit/9985d01d622b3234f98a70ecf6e1ee27ccd575b477f578585b1e9f1d603c2bd2))

## [0.32.0](https://github.com/Distral-Docs/distral-app/compare/v0.31.0...v0.32.0) (2026-12-30)


### Features

* add people to a self-hosted server with a username and password ([#300](https://github.com/Distral-Docs/distral-app/issues/300)) ([977b6cd](https://github.com/Distral-Docs/distral-app/commit/977b6cd547d061b0ba5fa36b172389568f7793a0c2de7399ef96bf87659ed643))
* invite teammates to a workspace on Distral Cloud ([#294](https://github.com/Distral-Docs/distral-app/issues/294)) ([36f2f7e](https://github.com/Distral-Docs/distral-app/commit/36f2f7e18edd0b77a19cf4fa74683d1de2fe156b588cf49ecc138c9557eb3519))


### Bug fixes

* **import:** keep Notion pages as they were, and lead back to them ([#295](https://github.com/Distral-Docs/distral-app/issues/295)) ([dc48542](https://github.com/Distral-Docs/distral-app/commit/dc4854221ae575dad6a631d61d19f18151c39962b38b9186812d1439d34edcfb))
* plain words in search results, the block menu and Connect AI ([#297](https://github.com/Distral-Docs/distral-app/issues/297)) ([45f81e2](https://github.com/Distral-Docs/distral-app/commit/45f81e216c199f0894f49a7c7e36c259db80dce272d0d78faa3793563665200f))
* show pictures in a workspace that lives under a path ([#291](https://github.com/Distral-Docs/distral-app/issues/291)) ([859b8ed](https://github.com/Distral-Docs/distral-app/commit/859b8edd609d86be41ef5ebbb7b5db28e2747c73b78169b033f13f46abd31ee5))
* tell the sign-in provider when a member is deactivated ([#299](https://github.com/Distral-Docs/distral-app/issues/299)) ([4e74e71](https://github.com/Distral-Docs/distral-app/commit/4e74e71372458e2b326d068c887f0978afbaa050a7420573020b49e5326420e7))
* **web:** give a new wiki its start screen, and pages one row each ([#296](https://github.com/Distral-Docs/distral-app/issues/296)) ([fa6c427](https://github.com/Distral-Docs/distral-app/commit/fa6c427a06044b27c1147046239c37b084e8713bedc5f07a52934d78706f1367))
* **web:** keep live editing alive after the server sleeps or restarts ([#293](https://github.com/Distral-Docs/distral-app/issues/293)) ([9be5111](https://github.com/Distral-Docs/distral-app/commit/9be5111a1f016e4ee3fa7dabc919eecd45ee19cdb404469cefc6941eeda96269))
* **web:** put the caret in the new block before the next key ([#292](https://github.com/Distral-Docs/distral-app/issues/292)) ([e97f46b](https://github.com/Distral-Docs/distral-app/commit/e97f46bbfa7352f7255210c41384c5edd459a73e89a6777c99b7de1c7db11b21))

## [0.31.0](https://github.com/Distral-Docs/distral-app/compare/v0.30.0...v0.31.0) (2026-12-29)


### Features

* ontology-level GitHub/GitLab/Jenkins doc sync and streamlined Connect & Extensions UI ([#287](https://github.com/Distral-Docs/distral-app/issues/287)) ([1992993](https://github.com/Distral-Docs/distral-app/commit/19929932d75bd0eb4a928b945b54970e370ac51b25e601a45217dc8ef9f2daa6))


### Bug fixes

* **web:** ask the server when opening a workspace's own address, and say when an account can't open it ([#286](https://github.com/Distral-Docs/distral-app/issues/286)) ([dd59121](https://github.com/Distral-Docs/distral-app/commit/dd591211018c664b642cb07ee4e20e94ba797b8c45ab142eef2bd2f7a6a4e7ec))

## [0.30.0](https://github.com/Distral-Docs/distral-app/compare/v0.29.0...v0.30.0) (2026-12-28)


### Features

* **web:** show the knot while a Cloud workspace wakes, and explain a sign-in that can’t start ([#284](https://github.com/Distral-Docs/distral-app/issues/284)) ([e18ce29](https://github.com/Distral-Docs/distral-app/commit/e18ce29c1f3922605bc6b1e19b393d005b07848766d32173253e9eb91cdcb838))


### Documentation

* shorten the README and show the app ([#281](https://github.com/Distral-Docs/distral-app/issues/281)) ([59a77d4](https://github.com/Distral-Docs/distral-app/commit/59a77d4d284978405d8d6876943ee2aeef2aee3af3191f0a7dde303096b8f6a4))

## [0.29.0](https://github.com/Distral-Docs/distral-app/compare/v0.28.1...v0.29.0) (2026-12-28)


### Features

* **action:** write full page updates from a code change (mode: rewrite) ([#264](https://github.com/Distral-Docs/distral-app/issues/264)) ([6e2b579](https://github.com/Distral-Docs/distral-app/commit/6e2b579151a029bf6d96d1fc3a3af852a8fc76d1ea20409f549964e18d6ddcfb))
* comment on chosen words, and see new comments as they are written ([#278](https://github.com/Distral-Docs/distral-app/issues/278)) ([a93d82f](https://github.com/Distral-Docs/distral-app/commit/a93d82f1eaa9a4d3c19e9f2d29fdbcd4c0f98bff5cd0a3901176203b9b9cfe28))
* **editor:** titles that wrap, links by name, whole lists and carets in place ([#273](https://github.com/Distral-Docs/distral-app/issues/273)) ([a6a6347](https://github.com/Distral-Docs/distral-app/commit/a6a63472517c99da81e21830edbf284b5361591041a7f6a080fca0a6cde02aa5))
* search forgives spelling mistakes, and is one tap away on a phone ([#277](https://github.com/Distral-Docs/distral-app/issues/277)) ([58407f9](https://github.com/Distral-Docs/distral-app/commit/58407f939c08d0441a8dce97a8a3f492b0ef59908d11307c1584ae94c84eb71a))
* set up written updates from Connect AI and name the model on proposals ([#265](https://github.com/Distral-Docs/distral-app/issues/265)) ([c0eed42](https://github.com/Distral-Docs/distral-app/commit/c0eed42b570c4c3168eb1b1ad3ba46fb03f194dca1991a83ce0b2f4a6dbf6c89))
* **web:** name the pages on the graph and give each relation its own colour ([#276](https://github.com/Distral-Docs/distral-app/issues/276)) ([53ee156](https://github.com/Distral-Docs/distral-app/commit/53ee156fd15718c77f16a67c1b1d87ec2b9b9af3e1f05a5f8fe690fa98084647))
* **web:** pick a member's workspaces from a list, and ask for admin data only as an admin ([#279](https://github.com/Distral-Docs/distral-app/issues/279)) ([edef78f](https://github.com/Distral-Docs/distral-app/commit/edef78ffc870bfaeb1026da226be19b82e8c0a871179cf7b01962eba20efefc8))
* **web:** restore an old version of a page from its history ([#274](https://github.com/Distral-Docs/distral-app/issues/274)) ([7ff6931](https://github.com/Distral-Docs/distral-app/commit/7ff69317df7bd98a2a3a7d07337b1435ae65b6cf71b9416c749b3fa934a3af9a))
* **web:** say things in plain words, and once ([#275](https://github.com/Distral-Docs/distral-app/issues/275)) ([709b286](https://github.com/Distral-Docs/distral-app/commit/709b286670cb5822f8c7eec130f5d036a0bfa9b80ee66939510b77b465805dc1))
* **web:** settle clashing edits side by side, and page back through activity ([#271](https://github.com/Distral-Docs/distral-app/issues/271)) ([883bab9](https://github.com/Distral-Docs/distral-app/commit/883bab91bf66aaf5896636912a3910d0c732ff84d5e4efe68b87445b24ad13ae))
* **web:** show people's names, and keep the author's when someone verifies ([#272](https://github.com/Distral-Docs/distral-app/issues/272)) ([a925269](https://github.com/Distral-Docs/distral-app/commit/a925269bb5e3dc216b0e19496b028104870db0eb91ef85e3279e206dcba49d99))
* **web:** tick boxes while reading, mark dead links, and small reading fixes ([#280](https://github.com/Distral-Docs/distral-app/issues/280)) ([c74a28a](https://github.com/Distral-Docs/distral-app/commit/c74a28af3e54c9253d1fb0a5a91e60d7effc7b7941000994aa1a679f8241901f))


### Bug fixes

* **editor:** Enter in the title, the / menu, and unsaved details ([#266](https://github.com/Distral-Docs/distral-app/issues/266)) ([993a6ad](https://github.com/Distral-Docs/distral-app/commit/993a6ad21295e93abc71ff2030f839ab1c6c06a066b92376ff1240b7272e09a3))
* **live:** keep two people's words whole at the same spot ([#267](https://github.com/Distral-Docs/distral-app/issues/267)) ([85aadd5](https://github.com/Distral-Docs/distral-app/commit/85aadd583fad8c21cb115c2b614fd30dfea6bced0765ebb798d06f383420d1c7))
* **web:** full history, read-only access, and search that keeps up ([#268](https://github.com/Distral-Docs/distral-app/issues/268)) ([3cc5248](https://github.com/Distral-Docs/distral-app/commit/3cc5248eb7b2a7ff51f59e25964d34d6d4e5e0746fce82013d05825359189a06))
* **web:** keep notifications, graph and import controls on a phone's screen ([#269](https://github.com/Distral-Docs/distral-app/issues/269)) ([73fd05d](https://github.com/Distral-Docs/distral-app/commit/73fd05d643a9c96e549748ba978e09cebc95bbf969c29bbfc341f33308a0f047))

## [0.28.1](https://github.com/Distral-Docs/distral-app/compare/v0.28.0...v0.28.1) (2026-12-27)


### Bug fixes

* harden auth, CSRF, SSRF, locks, licensing, SDK, and optimize PWA bundle ([#260](https://github.com/Distral-Docs/distral-app/issues/260)) ([9fc9187](https://github.com/Distral-Docs/distral-app/commit/9fc9187b67c54a383a7bb577fc8936a85161600b106add4175c3db58a24a4732))

## [0.28.0](https://github.com/Distral-Docs/distral-app/compare/v0.27.0...v0.28.0) (2026-12-27)


### Features

* **web:** give every view one calmer, consistent design ([#257](https://github.com/Distral-Docs/distral-app/issues/257)) ([ec0b62f](https://github.com/Distral-Docs/distral-app/commit/ec0b62f98e63e4df3bbe26cfd1f71d6cb9b656e793dda5a6fbcdca6487f80873))

## [0.27.0](https://github.com/Distral-Docs/distral-app/compare/v0.26.0...v0.27.0) (2026-12-27)


### Features

* frictionless GitHub Actions onboarding and Day-1 fallback for auto-sync ([#254](https://github.com/Distral-Docs/distral-app/issues/254)) ([2aa4c2c](https://github.com/Distral-Docs/distral-app/commit/2aa4c2ce9944ab4b404d4a9d39fdf8aff2fffa252dee967a2eae5bac9000a009))

## [0.26.0](https://github.com/Distral-Docs/distral-app/compare/v0.25.0...v0.26.0) (2026-12-27)


### Features

* automate Distral Docs sync with Stop hooks, code_paths mapping, and PR sync action ([#251](https://github.com/Distral-Docs/distral-app/issues/251)) ([ce6aaa4](https://github.com/Distral-Docs/distral-app/commit/ce6aaa41b59a158e423bd505165b87222b4e5d00c931b9dd7dc0a425bfe4b03b))

## [0.25.0](https://github.com/Distral-Docs/distral-app/compare/v0.24.0...v0.25.0) (2026-12-26)


### Features

* report a finished install to distral.app, with an opt-out ([#248](https://github.com/Distral-Docs/distral-app/issues/248)) ([f6f3591](https://github.com/Distral-Docs/distral-app/commit/f6f35912cbf8ca46f6d50da525e895506453c20ebeb564cb1c3f95f1f289871b))


### Bug fixes

* fall back to ghcr.io when registry.distral.app doesn't answer ([#244](https://github.com/Distral-Docs/distral-app/issues/244)) ([3df79fb](https://github.com/Distral-Docs/distral-app/commit/3df79fb0aa9af3f52c14824e616210e74fde9d270953d46824e481a811152181))
* make the install opt-out skip Scarf too, and say what is counted ([#249](https://github.com/Distral-Docs/distral-app/issues/249)) ([080b06b](https://github.com/Distral-Docs/distral-app/commit/080b06b1bacca988900bb6f9faf716dd7c08e39b8c694519eab88d0cd3447719))


### Documentation

* say what installing Distral Docs records ([#245](https://github.com/Distral-Docs/distral-app/issues/245)) ([3d794ec](https://github.com/Distral-Docs/distral-app/commit/3d794ec73984623cd14229403292511ae4182ee9080724a277e63f9fd6603390))

## [0.24.0](https://github.com/Distral-Docs/distral-app/compare/v0.23.0...v0.24.0) (2026-12-26)


### Features

* improve document/editor width readability and add Distral Docs auto-sync rules ([#242](https://github.com/Distral-Docs/distral-app/issues/242)) ([732d45f](https://github.com/Distral-Docs/distral-app/commit/732d45f85168e88f0bc66cc7b68221686d3cd6d44c759abcc4124e702c13cc7c))


### Bug fixes

* **web:** handle waking Cloud workspaces gracefully and avoid premature SW timeout ([#241](https://github.com/Distral-Docs/distral-app/issues/241)) ([6048f3f](https://github.com/Distral-Docs/distral-app/commit/6048f3f2bfc406e6355cd18eeca48987f1ea9f63abf25aea8f7ac852aa8cb118))


### Documentation

* **plugins:** use absolute gateway README link in antigravity plugin ([ae18522](https://github.com/Distral-Docs/distral-app/commit/ae185226a517deee1e656dac59a37690c23bd614a63ac2fe5b83f26dd5261251))

## [0.23.0](https://github.com/Distral-Docs/distral-app/compare/v0.22.0...v0.23.0) (2026-12-26)


### Features

* **web:** overhaul onboarding, navigation hierarchy, 5-state resilience, and undo toast ([#237](https://github.com/Distral-Docs/distral-app/issues/237)) ([8c6ab86](https://github.com/Distral-Docs/distral-app/commit/8c6ab86e210366edb21a6afc4ea0befe28a551ada902cc242d211fff529633de))


### Bug fixes

* **activity:** render MCP reads as Read and hide them behind a toggle ([#236](https://github.com/Distral-Docs/distral-app/issues/236)) ([94a43d8](https://github.com/Distral-Docs/distral-app/commit/94a43d8d4caff02b5433c529e3236970dd62fefb758161837105242b3f4d62fe))
* **ci:** print HTTP status and snippet in prod canary failures ([#226](https://github.com/Distral-Docs/distral-app/issues/226)) ([8ee2fac](https://github.com/Distral-Docs/distral-app/commit/8ee2fac361bbfc9b0d8cc81926f22cdbdeb77ae8043633628cd3ccd458c87332))

## [0.22.0](https://github.com/Distral-Docs/distral-app/compare/v0.21.1...v0.22.0) (2026-12-25)


### Features

* **plugins:** complete Gemini, OpenCode, Meta AI, Grok, Cursor, and Claude icon ([#213](https://github.com/Distral-Docs/distral-app/issues/213)) ([b33590b](https://github.com/Distral-Docs/distral-app/commit/b33590bba3dd05577feebb464b917642cb7acac41cef59c9334a67b1b4f16de9))

## [0.21.1](https://github.com/Distral-Docs/distral-app/compare/v0.21.0...v0.21.1) (2026-12-25)


### Bug fixes

* **web:** keep workspace navigation, panels and feedback continuous a… ([8c26742](https://github.com/Distral-Docs/distral-app/commit/8c26742102174756d0fc8bc152254703253aed3acdc4859ccbc519e60a735031))
* **web:** keep workspace navigation, panels and feedback continuous across sizes ([c84027c](https://github.com/Distral-Docs/distral-app/commit/c84027c9ac36c1306c7fbb227137427b9cd37eabe03a591515f48eed6a2b21fa))

## [0.21.0](https://github.com/Distral-Docs/distral-app/compare/v0.20.0...v0.21.0) (2026-12-25)


### Features

* **gateway:** preserve Cloud wake responses and document managed hos… ([955ff78](https://github.com/Distral-Docs/distral-app/commit/955ff78e879f71d97be851ef5395821bb459798839efc01e4941505f39378bfe))
* **gateway:** preserve Cloud wake responses and document managed hosting ([062fbdd](https://github.com/Distral-Docs/distral-app/commit/062fbdd3742a940c7c186c177ee8e5483fb5c97416c5833247becf20c21f1f1c))

## [0.20.0](https://github.com/Distral-Docs/distral-app/compare/v0.19.0...v0.20.0) (2026-12-25)


### Features

* simulate a tech company whose docs grow out of assistant sessions ([9a5ce5f](https://github.com/Distral-Docs/distral-app/commit/9a5ce5f515edcfb6a5fa22fc2d9a15361601847c382087180d729e98ae31ca1e))


### Bug fixes

* accept every valid Mermaid diagram, harden imports, email and Docker settings ([b6b4f2d](https://github.com/Distral-Docs/distral-app/commit/b6b4f2d93f76972de2e97d8fe99b1c2d3b8740f6c5b125a9a6b381dd8cdb412d))
* close access gaps and repair diagrams, imports and Docker settings ([b48908b](https://github.com/Distral-Docs/distral-app/commit/b48908b300fc7fc577255a4cc1000d8aa56894595cbd4b2f087981e72b35efd9))
* problems found by simulating a company's work, and the simulation itself ([70fd254](https://github.com/Distral-Docs/distral-app/commit/70fd254deb3157f167ae8a32bf0d712532c685845315546f5c6b25130e6b83b0))
* search, page ids, history, suggestions and crash recovery, found by two simulated companies ([2b017a0](https://github.com/Distral-Docs/distral-app/commit/2b017a0482e68872044485c0aa745e83c59137a3932e77041e26e92aab9cc7da))
* **security:** enforce workspace and ownership limits on every path ([94d6005](https://github.com/Distral-Docs/distral-app/commit/94d6005a10ac597545ad09456ee6e9553afebbdcdef09f081c7c28bc98b89797))
* **security:** read a raw capture's workspace from its own line only ([e9be94a](https://github.com/Distral-Docs/distral-app/commit/e9be94a1307d95d737dadcf696f603eae779e2dbbbd48b00fa226b8ab2e801f1))
* **web:** keep code, spacing and nesting intact in the reader and editor ([dccda3b](https://github.com/Distral-Docs/distral-app/commit/dccda3beba1e409618c358d92543c5f1f02521cfe126963a18bfa862ec4a37d2))
* **web:** open links to a heading at that heading ([e6d1852](https://github.com/Distral-Docs/distral-app/commit/e6d1852c817153439d8d18ed8225e3565929ac602601b7b48966f8b356b10d70))
* **web:** open links to a heading at that heading ([6f2ad4c](https://github.com/Distral-Docs/distral-app/commit/6f2ad4c374920e949907dec98dd6e2f09fd536d5fee1ff7f57f8ccc04b3a0986))

## [0.19.0](https://github.com/Distral-Docs/distral-app/compare/v0.18.1...v0.19.0) (2026-12-25)


### Features

* **plugins:** tag releases, validate manifests, add smithery and directory kit ([388495a](https://github.com/Distral-Docs/distral-app/commit/388495ade0c8f17bb82db4aea03558c1925ab179b4531f1d0e97ffa826fd45c0))
* **plugins:** tag releases, validate manifests, add smithery and directory kit ([19b6a9b](https://github.com/Distral-Docs/distral-app/commit/19b6a9b17654798dbedff719b9f280ca617b8332dc5b37f13c45f3ae26d563ce))


### Documentation

* list all 33 MCP tools in the README ([6529218](https://github.com/Distral-Docs/distral-app/commit/6529218d44e3f8bb44b887ba895699cb663d953ad6296e59b16f47542cf6b6a5))
* list all 33 MCP tools in the README ([71119f1](https://github.com/Distral-Docs/distral-app/commit/71119f15b106bc15c23077bc03ea2b16f3e8b97a2e671eb87ed0dfbaabc3f6c8))

## [0.18.1](https://github.com/Distral-Docs/distral-app/compare/v0.18.0...v0.18.1) (2026-12-24)


### Bug fixes

* **live:** serialize atomic room persists and guard concurrent /save ([5ed1e7d](https://github.com/Distral-Docs/distral-app/commit/5ed1e7d5dcf31b23b5fd5b12277e748e87aa5345ff362f6b23e88f1aa6103b30))
* **live:** serialize atomic room persists and guard concurrent /save ([1234237](https://github.com/Distral-Docs/distral-app/commit/12342377eeced72d2b0a7ad4a1a5f64a484da42d20bcfb029294f6267fabe00e))
* **live:** serialize atomic room persists and guard concurrent /save ([4755c34](https://github.com/Distral-Docs/distral-app/commit/4755c34c1aef1193987e030287edbd888e6fad984fa70cd73694105c39edb7b6))

## [0.18.0](https://github.com/Distral-Docs/distral-app/compare/v0.17.0...v0.18.0) (2026-12-24)


### Features

* **mcp:** add toolset profiles and batch read_page ([916f6c7](https://github.com/Distral-Docs/distral-app/commit/916f6c7c7b266578ad16146f387c687a1a7171e5ae408fafec62c4f552132690))
* **mcp:** add toolset profiles and batch read_page ([9c8a758](https://github.com/Distral-Docs/distral-app/commit/9c8a758ffb638ce7c6969116b5f5ec72f2ee155449458f7e0a58abea1eb9e2d2))


### Bug fixes

* **security:** harden SSRF IPv6 checks, live presence ACL, event actors, and SMTP/ZIP limits ([a18c235](https://github.com/Distral-Docs/distral-app/commit/a18c2351ba706cf14d1de8032cda2be4917a8ffbfcf506e5a210800e8740a2a1))
* **security:** harden SSRF IPv6 checks, live presence ACL, event actors, and SMTP/ZIP limits ([f6ce649](https://github.com/Distral-Docs/distral-app/commit/f6ce649327cfa05706dc2dbfadcdd34b1b941dd4d46040dc28d42286d159c6d3))
* **smtp:** verify IP-literal TLS SANs without setting SNI servername ([cff25f3](https://github.com/Distral-Docs/distral-app/commit/cff25f3633226ff2b27283cbaa8fb09275ab9dee9bab3099db4ffbefd09766a8))

## [0.17.0](https://github.com/Distral-Docs/distral-app/compare/v0.16.0...v0.17.0) (2026-12-24)


### Features

* [@mentions](https://github.com/mentions) and in-app notifications for comments ([3795c09](https://github.com/Distral-Docs/distral-app/commit/3795c092fe636ab46104b78449a7293f129d93e231650bb76d0660d1d05dd6bb))
* [@mentions](https://github.com/mentions) and in-app notifications for comments ([0ccef24](https://github.com/Distral-Docs/distral-app/commit/0ccef243cff9d21782e35a436a9061b7cb576757ca0a9ae2f7457e4c0e5f36fd))
* @distral/extension-sdk for building extensions ([2886aa1](https://github.com/Distral-Docs/distral-app/commit/2886aa1393ad48095d7a7c2aee0f21d71acea05dc01ff4a37b74dafd31663ca4))
* @distral/extension-sdk for building extensions ([bd42fed](https://github.com/Distral-Docs/distral-app/commit/bd42fed39dda34a21c71b779b66913b37b7de8616476e6f07500e5f42514292b))
* browse extension directories and add extensions from an address ([df7cbf1](https://github.com/Distral-Docs/distral-app/commit/df7cbf15f2376d4bb97ea1439c0c81eba6a2bfa1f02db7ff5adb3907bac0bd28))
* browse extension directories and add extensions from an address ([d697982](https://github.com/Distral-Docs/distral-app/commit/d6979825e1ffcf1beb1b8acdfa53631382512e7c12f7118fc5f78a7e4b252e2c))
* comment threads with replies, edits and agent comments ([17e94ee](https://github.com/Distral-Docs/distral-app/commit/17e94eeb3e98eef5a55bebd3c6c7781ec8a86e4027c44b241f42abdd8b2344ec))
* comment threads with replies, edits and agent comments ([61c378a](https://github.com/Distral-Docs/distral-app/commit/61c378aeb730a84710e12453e37c90a2bbcd828e13a020cbc51d80a536b33d5e))
* deliver page events to extensions ([2e51312](https://github.com/Distral-Docs/distral-app/commit/2e5131216b6084e11876c8cf97e5df970a09518752af162c701b82f0d9a3d75f))
* deliver page events to extensions ([9ef447d](https://github.com/Distral-Docs/distral-app/commit/9ef447d48a5eddae83de91ababe161d2b30453bcfeb147863405c5e4c6085826))
* editor blocks from extensions ([67687d6](https://github.com/Distral-Docs/distral-app/commit/67687d60ac71344c97a8a85ac53a083e26257c6537600ec4fc91093ecf39bbb7))
* editor blocks from extensions ([9247ef7](https://github.com/Distral-Docs/distral-app/commit/9247ef7f31be02d07043f80082a58f579a866ac37f3503f592b89d85d47855ee))
* **editor:** blank new blocks and lossless Markdown for tables, H4-H6 and fences ([8234fbe](https://github.com/Distral-Docs/distral-app/commit/8234fbef48e1e847a62d03fa61f59a110db307ae19d4669d57f2fb9e5575be3c))
* **editor:** blank new blocks and lossless tables, H4-H6 and code fences ([02c6a06](https://github.com/Distral-Docs/distral-app/commit/02c6a06b16b3015a40ebb078a1dd313f3c499cea53597a0aa1e26541347500ab))
* **editor:** callout and toggle blocks, Turn into, Duplicate and block shortcuts ([c90ab22](https://github.com/Distral-Docs/distral-app/commit/c90ab2209a2048bbff11d5f24fa56f4eab0f990f016dd03f51a2e8623834edb0))
* **editor:** callout and toggle blocks, Turn into, Duplicate and block shortcuts ([bc047fb](https://github.com/Distral-Docs/distral-app/commit/bc047fb6c4b448d4fb16061d57408ce3dc7cc108a02be26b4301d21d111fdb64))
* **editor:** code block indenting, table row and column menus, image sizes ([086ada9](https://github.com/Distral-Docs/distral-app/commit/086ada9d76fe41e16f2ccb839574e2dbf9dfc67478c450b464a02e2282a15afd))
* **editor:** code block indenting, table row and column menus, image sizes ([fca738c](https://github.com/Distral-Docs/distral-app/commit/fca738c6f9f902ec3210e7813c0c7fa8fda79e2f7910dca4116e4a86e1787a7b))
* **editor:** formatted text while typing, with links, page links and shortcuts ([e1c587b](https://github.com/Distral-Docs/distral-app/commit/e1c587b231c9a06067f2cd6c654f0f733b749db7e991e863ac27d89729c2b75a))
* **editor:** formatted text while typing, with links, page links and shortcuts ([ee4d9cf](https://github.com/Distral-Docs/distral-app/commit/ee4d9cf2a82ecd1c6cc0db3b0508019b664f962a07c98e0fdda34ce861f80699))
* **editor:** paste keeps formatting from Google Docs, Notion, Word, Confluence and the web ([a56a3b2](https://github.com/Distral-Docs/distral-app/commit/a56a3b2b654112e0d6e8aee9492d4812d7fd0bec07f7845798fcea3289e8385a))
* **editor:** paste keeps formatting from Google Docs, Notion, Word, Confluence and the web ([beaca4f](https://github.com/Distral-Docs/distral-app/commit/beaca4fe72035281138850857e614954fe489f3ef7e7ca5681e4f616bb42adde))
* **editor:** screen reader and touch pass for the visual editor ([a9e7dab](https://github.com/Distral-Docs/distral-app/commit/a9e7dabff0d62ca6909029bc9e4d2b07aa5091e299aa38a89695d8f8c6a8169c))
* **editor:** screen reader and touch pass for the visual editor ([ed14272](https://github.com/Distral-Docs/distral-app/commit/ed14272a8e089eb1daba1d2a58026a528ec54c3adb67f0a5683a2eea4b04ea17))
* email notifications with per-person settings and a daily digest ([52c0e34](https://github.com/Distral-Docs/distral-app/commit/52c0e34f3dc4ce2ee02c338a579a129ee973ec3a698f646c99406cd3153bc3d1))
* email notifications with per-person settings and a daily digest ([befcfc8](https://github.com/Distral-Docs/distral-app/commit/befcfc8b335373740c7166a4f4a469e8ef5db2455a4bab168f2fc144a69a38ba))
* extension API contract (distral.extension/v1) ([b503248](https://github.com/Distral-Docs/distral-app/commit/b5032489239873d136f71838ed912794fa7c4be16144f945745388da7961df4f))
* extension API contract (distral.extension/v1) ([713116d](https://github.com/Distral-Docs/distral-app/commit/713116d17d3e0e2bd6db6224cb3f5432a3741f1ba553420c5395711e2b6f3ab5))
* extension registry, admin API and Extensions settings ([74e6384](https://github.com/Distral-Docs/distral-app/commit/74e6384c62acd84c9656725e8ff4bab222c583771e8563ff2959b0ab43c20ec6))
* extension registry, admin API and Extensions settings ([7bdcea0](https://github.com/Distral-Docs/distral-app/commit/7bdcea0c33e9d8567ce77a38c842cdc8c15ff9b9091ad63b955a90ff20e0e7ea))
* **import:** Confluence space exports (HTML), with page tree, attachments and authors ([e6ac007](https://github.com/Distral-Docs/distral-app/commit/e6ac007564678539255bb4a9f8807dcc91dd3b33b6c6c5a720cf0f3c17eee281))
* **import:** Confluence space exports with page tree, attachments and authors ([d2349a7](https://github.com/Distral-Docs/distral-app/commit/d2349a727499867871c636e533abe606b4cff111c54e95f79bd1cb3beea88c31))
* importers from extensions ([9597f33](https://github.com/Distral-Docs/distral-app/commit/9597f332a4a81418e2cce7b2915c449fedb9d66e17d0505f5eef92d84e76f5a5))
* importers from extensions ([b035d03](https://github.com/Distral-Docs/distral-app/commit/b035d03bf35d231fbfb95a5e5a1be007b55dd98f9c9883da365821f23da1f511))
* **import:** Google Docs and Word documents, from Takeout, .docx and Google's HTML ([bda0bb7](https://github.com/Distral-Docs/distral-app/commit/bda0bb710f212734bfcfff2ed0ccb69721519339f3afa2dec747f57fe767e90c))
* **import:** Google Docs and Word documents, from Takeout, .docx and Google's HTML ([e38ff58](https://github.com/Distral-Docs/distral-app/commit/e38ff58f593dd6b130cd48179a4702bfcba5605c74e860a4ecadd52f880004f9))
* **import:** import a whole export from the web app, with a dry run and progress ([75bca51](https://github.com/Distral-Docs/distral-app/commit/75bca518ae9dc7e01301bc9e3c039ef548a2e0023cedbad91f70bebe12ed3634))
* **import:** import a whole export from the web app, with a dry run and progress ([8e84ddd](https://github.com/Distral-Docs/distral-app/commit/8e84ddd46da387c6363d4b90f3181b6f3b8b817e3809f3a50e68f93ef16023ae))
* **import:** import core with Markdown and Obsidian folders and a dry-run command ([9b85105](https://github.com/Distral-Docs/distral-app/commit/9b8510548e0ec9b33f3f355ee2a9f2230f2d77aa34c169fd32c32183e66ddfd3))
* **import:** import core with Markdown and Obsidian folders and a dry-run command ([d9f69aa](https://github.com/Distral-Docs/distral-app/commit/d9f69aa0e71371e8d2539bb48b75d1527f932a8ea584eb723a7893f36176aefc))
* **import:** import tools for AI assistants ([c450248](https://github.com/Distral-Docs/distral-app/commit/c4502487eed1b740c70f766062dc4f91a9e29aa16791325088305fc13ccf574a))
* **import:** import tools for AI assistants ([bba152d](https://github.com/Distral-Docs/distral-app/commit/bba152d314cdfcd36c413b5571f7438f499938b71925457e08865be21cf7aa94))
* **import:** Mintlify, GitBook, Docusaurus and MkDocs sites ([6cfa8a6](https://github.com/Distral-Docs/distral-app/commit/6cfa8a6eb28ca33336c3d88a2627570d3dca144caa275dbbb91069fe3377eec5))
* **import:** Mintlify, GitBook, Docusaurus and MkDocs sites ([df099ab](https://github.com/Distral-Docs/distral-app/commit/df099abb8bc15fb85f6a9a84f507e30d7140f9bf1b5fd3945f95ba9479c3ef0f))
* **import:** Notion and Confluence imports with an API token ([b40d5fd](https://github.com/Distral-Docs/distral-app/commit/b40d5fdfdec9bb4fbf46329cb41bace9607de8c7e40f84bcebc2d0287a9e4006))
* **import:** Notion and Confluence imports with an API token ([19eefcf](https://github.com/Distral-Docs/distral-app/commit/19eefcf9dc64483757459cef1e7df734eb9a554bc71f0988b4f052516ec23597))
* **import:** Notion and Confluence token imports on the Import page ([b293765](https://github.com/Distral-Docs/distral-app/commit/b293765972b29bf83e7f175dc1576e877bb34b0c23d3113ed29bb223ab88ef4a))
* **import:** Notion and Confluence token imports on the Import page ([e270070](https://github.com/Distral-Docs/distral-app/commit/e270070172d976453b253ac11afc12c560f4ca277e414aee42c32696e149493e))
* **import:** Notion exports, Markdown & CSV or HTML, with databases ([41a6506](https://github.com/Distral-Docs/distral-app/commit/41a6506e554b23edbef5e472eb77b10a7c32aabe54f94337744f30173f69eabc))
* **import:** Notion exports, Markdown & CSV or HTML, with databases ([90c9f01](https://github.com/Distral-Docs/distral-app/commit/90c9f011c8b802c95880fb66dc35de7df50b679840d87815e633d1256ed08edd))
* **import:** run imports on the server with images, progress and a --server mode ([02a7e99](https://github.com/Distral-Docs/distral-app/commit/02a7e99707c30c9100717ac7454cdefccecd9f064c34ae97717728a7ef7a6eb8))
* **import:** run imports on the server, with images, progress and a --server mode for npm run import ([110dbe9](https://github.com/Distral-Docs/distral-app/commit/110dbe930c04fd04a59ff26e41f4e504e782b50e055425b5e6ed681baa0deb8e))
* **live:** a shared draft saved to Git on Save, with agents' edits merged in ([20573ca](https://github.com/Distral-Docs/distral-app/commit/20573cab156d9c2c1fd04896f4dbfeedcddf9f77f4a8436f72adde6f03591528))
* **live:** edit pages together, with live cursors ([2f61eb4](https://github.com/Distral-Docs/distral-app/commit/2f61eb4438b2d7f65f1273db09483c2c4c779b929ea7fb6100538ff413ff31a5))
* **live:** edit pages together, with live cursors ([a6a3e1f](https://github.com/Distral-Docs/distral-app/commit/a6a3e1ff06b931d701174249716ac9c99365672a6ba36f59e2c02e788cb99d26))
* **live:** hold up under load, track live use, and show cursors in rich text ([01135e6](https://github.com/Distral-Docs/distral-app/commit/01135e631a0b6fedb61513bcb17b4927cd657d86006e9d5786a94c2c7e19af5b))
* **live:** live edits are a shared draft, saved to Git only on Save ([ddd0066](https://github.com/Distral-Docs/distral-app/commit/ddd00669485ad621e535c54da9a5b77b349b7bb73743ff891e3bacf84920014c))
* **live:** retry busy batches, live metrics and cursors in rich text ([a48aa4e](https://github.com/Distral-Docs/distral-app/commit/a48aa4e7a15e6be5477a378e822195915b9c055acb8742022073c05b09452591))
* **live:** save live text on the server and merge other commits into it ([c53a7d0](https://github.com/Distral-Docs/distral-app/commit/c53a7d0f67837a3ff0f45869ca1ec1316e550749f9b841361435215cae4202a3))
* **live:** shared live document per page, synced with Yjs ([a71aa59](https://github.com/Distral-Docs/distral-app/commit/a71aa59923a6ba56d6e09217fea8a5278533dba7224736c4bcfcbb5ba196347a))
* **live:** shared live document per page, synced with Yjs ([6ac68aa](https://github.com/Distral-Docs/distral-app/commit/6ac68aa74b549e102b699ec41390569fc7d02fff48c43ab76c7b79cb658dc841))
* **live:** show who is on a page and tell editors when someone saves it ([95c1592](https://github.com/Distral-Docs/distral-app/commit/95c159259c74b5235bc4f27a5d01de5a0add1cb5469324ba1f37316aeca1649c))
* **live:** show who is on a page and tell editors when someone saves it ([72e42cd](https://github.com/Distral-Docs/distral-app/commit/72e42cd32ed9740eadaf446674922071a7e69d7ff450f8ab4e9f3197e52f7d83))
* MCP tools and prompts from extensions ([70c032a](https://github.com/Distral-Docs/distral-app/commit/70c032ab0f9ad667302fb6ec4eb40e3a33905ca1c45e7c30be33a7e21812cda1))
* MCP tools and prompts from extensions ([db0f657](https://github.com/Distral-Docs/distral-app/commit/db0f657e1a0e560b7daea121b4b1173665e83da18a24b824a75086005c3e441f))
* page watching and a Watching activity feed ([e53e42b](https://github.com/Distral-Docs/distral-app/commit/e53e42b84ec46961db134347cc884d9dcf6140a35b4068760601d3694505b16e))
* page watching and a Watching activity feed ([10b9338](https://github.com/Distral-Docs/distral-app/commit/10b93383bfa6efea64ab9116244d439d284162cd1e8adfdf895e7df8931d3a84))
* **plugins:** teach client skills about v0.16 tools and align tool count to 25 ([0ce7adb](https://github.com/Distral-Docs/distral-app/commit/0ce7adbb1bb9e1a5971a94609a430414e23722b6de59a0b95621adc5e29ea541))
* reviewers and discussion on proposed changes ([6f7cb45](https://github.com/Distral-Docs/distral-app/commit/6f7cb45cec7794f67ac9d5d868c8a2261effab94b2cb0dd9595fdfa137afded3))
* reviewers and discussion on proposed changes ([eddaaee](https://github.com/Distral-Docs/distral-app/commit/eddaaee4e569822da96c91298cb9635c1dc6a4f4a7af467bc4d90f514f1b0c39))
* short-lived callback tokens for extensions ([3d08b57](https://github.com/Distral-Docs/distral-app/commit/3d08b57d2807d0109b151c1ae84491047f66e0825be502bdf62a7dec8dc3a7e5))
* short-lived callback tokens for extensions ([0951e85](https://github.com/Distral-Docs/distral-app/commit/0951e8536d3ef0734ed2cd21247ca73769bc5f9f389ac3e549ebfd9c3532f4cb))
* Slack channels and signed outgoing webhooks ([6871e39](https://github.com/Distral-Docs/distral-app/commit/6871e3940f2f5842b76d3b97caebbd962cdfcbc8d7334c5c7980bd17ea6b200b))
* Slack channels and signed outgoing webhooks for page, comment and proposal events ([ba33a6f](https://github.com/Distral-Docs/distral-app/commit/ba33a6feec70ffbb666973559a015087ca0724039f21ef1ebb4057fb7108e61b))
* WEBHOOKS_PAUSED for restore drills, and wait for an in-flight delivery run ([49b29ce](https://github.com/Distral-Docs/distral-app/commit/49b29ce5c5c30eb1c055ee707aa9acb5a4cadb270aa1c451d8ca3db604262308))


### Bug fixes

* **editor:** escape backslashes in link titles when writing Markdown ([c7af833](https://github.com/Distral-Docs/distral-app/commit/c7af833a250439b1cea1980bab8386614d1e6c481cba1fafff6f96549d1d0673))
* **editor:** strip toggle summary tags until none are left, decode entities once ([047fd67](https://github.com/Distral-Docs/distral-app/commit/047fd6722515222e3fb36184aa858fe10a3e5f3c1593349c447ee7d1d37f35bc))
* **import:** escape backslashes in database table cells ([44a3698](https://github.com/Distral-Docs/distral-app/commit/44a3698e1fe5474ba2ff272d0a8cbb6be489d5f7229c5d28b161335c8579458b))
* **import:** escape backslashes in property table cells ([eebabdc](https://github.com/Distral-Docs/distral-app/commit/eebabdc40e2e2f0bb14bd0d6defb9fa579b780d71830dedf0809120ef562b445))
* **import:** escape backslashes in Word text and pipes inside table cells ([9d3e126](https://github.com/Distral-Docs/distral-app/commit/9d3e126229b55e9ed55094b4c8accf839d5914a47f8b3b39b2075b0daa3e193e))
* **import:** never report a finished fetch as cut off ([999c476](https://github.com/Distral-Docs/distral-app/commit/999c4767fcca8fca3978ceff522e2a130aacd9bc55727dfa3808b56049b4149f))
* **import:** read files through one open handle so they can't change between check and read ([3ad995b](https://github.com/Distral-Docs/distral-app/commit/3ad995bafa38e52be0f4c8928571282c5e4d304772fb571129240de70f0599f7))
* **import:** strip tags from component titles until none are left ([530df00](https://github.com/Distral-Docs/distral-app/commit/530df00f61aeb05834b0275139950cb1a0194c6b5a7589e90edcd1d4c0e316d9))
* **live:** keep every keystroke when two people type at once ([725d9eb](https://github.com/Distral-Docs/distral-app/commit/725d9ebeae7404a5b6f395551e27583bc724ca2c3050400f057417503030db93))
* map supersede to page.linked, as the extension event mapper does ([26d5025](https://github.com/Distral-Docs/distral-app/commit/26d50251a6192765c7b3717ed1c6ba94b70ecbe6ba01518208a586dbc1d3edd1))
* read extension manifests in one call ([1ec58ea](https://github.com/Distral-Docs/distral-app/commit/1ec58ea24810ace3db633f0c74d08fb26793d01a1ece2e3c87e4fff23fc1ee3f))
* read extension manifests through one file descriptor ([800c5ed](https://github.com/Distral-Docs/distral-app/commit/800c5edc7a417102912cc0f46d699562fcabb59fedf79f5f1a508feb19533f3c))


### Documentation

* example extensions and a starter template ([482292f](https://github.com/Distral-Docs/distral-app/commit/482292f1c04f8d56e4246c3ca80304270051170a8a44ef0bfaeeb98eae74da5f))
* example extensions and a starter template ([3b69f36](https://github.com/Distral-Docs/distral-app/commit/3b69f368c6cba7a2aa0dadcc4dde73e420f7835ee335246f611a3680488cd72e))
* live collaboration and proxy notes ([f2e6651](https://github.com/Distral-Docs/distral-app/commit/f2e6651233d7032cdffd50610f66495ecb8a2b887a73a02a81ea45e025c779d0))

## [0.16.0](https://github.com/Distral-Docs/distral-app/compare/v0.15.0...v0.16.0) (2026-12-23)


### Features

* add Mermaid/C4 validation, hash-chained audit receipts, and distral:lock ([92cdb03](https://github.com/Distral-Docs/distral-app/commit/92cdb035a463ac76be85586c22e32a00fbe77c0d6495b8ec0c041f68268a7688))
* add Mermaid/C4 validation, hash-chained audit receipts, and distral:lock ([9b25e3a](https://github.com/Distral-Docs/distral-app/commit/9b25e3a7625c9c7a82a43ace2f0be4809c987553b85bbf889de7471f60e0ef8e))
* **reconciliation:** add Facts & Conflicts UI and evidence:operational scope ([3e324df](https://github.com/Distral-Docs/distral-app/commit/3e324df38f9fe2bc730c52b42acdb307f28934c4d6aaac571227da3ca3396a24))
* **reconciliation:** add Facts & Conflicts UI and evidence:operational scope ([ad311af](https://github.com/Distral-Docs/distral-app/commit/ad311afc88f531071c2e7f45010c6b0798e438d5e42b422d0045eb032ecbd68b))
* **voice:** add capture_brainstorm, extract_actions, and PWA Voice Capture UI (ATR-124) ([c14eec2](https://github.com/Distral-Docs/distral-app/commit/c14eec28162a118c6366a84ac42fecd4098ab53fff8739ac050b388741048380))
* **voice:** add capture_brainstorm, extract_actions, and PWA Voice Capture UI (ATR-124) ([1021900](https://github.com/Distral-Docs/distral-app/commit/10219006e6a848aa57eaabc93e43271014a318693baf3fd75109565cfa4d003b))
* **web:** cleaner cards and a white-tile favicon ([2ee27f5](https://github.com/Distral-Docs/distral-app/commit/2ee27f5a4e800ea572ed5fbe4f6a2b22613d3d62c5a816b51a4c45053f9629a6))
* **web:** cleaner cards and a white-tile favicon ([8376a28](https://github.com/Distral-Docs/distral-app/commit/8376a28308bbd40c8c41e9231cb6bf7a9d89674667d37858759a25442d05fea4))


### Bug fixes

* protect human-verified facts, first-run setup and HTML imports ([cfb4cff](https://github.com/Distral-Docs/distral-app/commit/cfb4cff4ac59d1a3e9bfc800abc27649c0ed4ac0a35b42454cebe70b5787b8a3))

## [0.15.0](https://github.com/Distral-Docs/distral-app/compare/v0.14.0...v0.15.0) (2026-12-23)


### Features

* **reconciliation:** add M002 ingestion, normalization, and evidence blob store ([f90180b](https://github.com/Distral-Docs/distral-app/commit/f90180b2f8d3ddef89a264500c32d2507fff419e5e2529246e65cfca620c61eb))
* **reconciliation:** add M002 ingestion, normalization, and evidence blob store ([08195d9](https://github.com/Distral-Docs/distral-app/commit/08195d99c65fd04c9705532c143743141ba068d6b94364bb9796395e1f87f6d0))
* **reconciliation:** add M003 entity resolution, claim matching, and conflict policies ([076c650](https://github.com/Distral-Docs/distral-app/commit/076c65050f8a85100d3c43cef941b984519b7434eb78abfab0b2a21da5eb01d6))
* **reconciliation:** add M003 entity resolution, claim matching, and conflict policies ([90dd3e6](https://github.com/Distral-Docs/distral-app/commit/90dd3e60d76f7c01f119b77edc1e346f81da6f8a00714bdb64e18d189efadcf5))
* **reconciliation:** add M004 5D evidence evaluation, explainability, governance, and Option A projection ([530b5d1](https://github.com/Distral-Docs/distral-app/commit/530b5d105d82f60b8a0e883e88921a9d5e4057ea01fe84ff89bab4c634701e15))
* **reconciliation:** add M004 5D evidence evaluation, explainability, governance, and Option A projection ([d4ee0fd](https://github.com/Distral-Docs/distral-app/commit/d4ee0fdfa1c72cc6cf18b2d5d865a2d7c4759c53b117932c982f62a570d033ad))
* **reconciliation:** add M005 MCP tools and authenticated reconciliation REST API ([880f5bd](https://github.com/Distral-Docs/distral-app/commit/880f5bdf0c30ff4ad12ca36a9b0ab532dbff279bf3c8fb6839c206bcfebb6b65))
* **reconciliation:** add M005 MCP tools and authenticated reconciliation REST API ([b6c9012](https://github.com/Distral-Docs/distral-app/commit/b6c9012f89d0470223ce66afe1cfa5c5ea6a73f195f5755ecf4cfab95c9e8e1e))
* **reconciliation:** add M006 synthetic benchmark, concurrency, and failure-recovery suite ([d44a5cc](https://github.com/Distral-Docs/distral-app/commit/d44a5cc0a411ccbacb1f2d87ff943eafdd2e0fc28ddba20b89cd7a26329df94c))
* **reconciliation:** add M006 synthetic benchmark, concurrency, and failure-recovery suite ([32b9e98](https://github.com/Distral-Docs/distral-app/commit/32b9e98d0b843b508e4e0e9ca90c1d0d6161ed47ceb7fe01093209445f45570c))


### Bug fixes

* **reconciliation:** escape HTML comment --!&gt; and backslashes in projector ([e0c1bf9](https://github.com/Distral-Docs/distral-app/commit/e0c1bf909af622817e205b27e2514b0653d0c7754d72baaefe7e006f7f390474))
* **reconciliation:** harden M003 disputed promotion, conflict membership, and lock guards ([82874e8](https://github.com/Distral-Docs/distral-app/commit/82874e8b53f3312998423a800918a277f7c095da7e7a523ed0c7afbee0403a0b))
* **reconciliation:** throw VersionConflictError directly in verifyClaim ([c9ebcb6](https://github.com/Distral-Docs/distral-app/commit/c9ebcb6a480fd268e7511294a5ca6d8ec14dc2fd0b780e27b8e416f36bf208e4))
* **reconciliation:** use linear-time trimChar in normalizePredicateName ([0e65c5d](https://github.com/Distral-Docs/distral-app/commit/0e65c5d1c4238fd1cf12c3e8745d8de9277b73f9bfd481a710efdb523b38f69e))
* **reconciliation:** validate ISO datetime query params on reconciliation REST routes ([4e7153f](https://github.com/Distral-Docs/distral-app/commit/4e7153f3110eedcaa498483a87e0a79892feb1bcf0eebbb05347c332268fcc76))

## [0.14.0](https://github.com/Distral-Docs/distral-app/compare/v0.13.0...v0.14.0) (2026-12-22)


### Features

* **mcp:** surface verification_status, add 4-test pilot suite, and voice compact mode ([3f52d70](https://github.com/Distral-Docs/distral-app/commit/3f52d704083046e8f003c9fd70947a05ad29ea4066de0978f8dbff551a81e090))
* **mcp:** surface verification_status, add 4-test pilot suite, and voice compact mode ([0424f6b](https://github.com/Distral-Docs/distral-app/commit/0424f6b4fc8bc87158bdfd52f4bd5d9884a097ef6cdeba7542d7458367ca08a4))
* **reconciliation:** add M001 canonical knowledge model, lineage, and state.db store ([b3b87d6](https://github.com/Distral-Docs/distral-app/commit/b3b87d658db52a7c4e6b8563d3d329b843420160a0b6e0bf3ff3b914ac3c2cb0))

## [0.13.0](https://github.com/Distral-Docs/distral-app/compare/v0.12.0...v0.13.0) (2026-12-21)


### Features

* **plugins:** add plugin and connector packages for 15 AI clients ([acbba70](https://github.com/Distral-Docs/distral-app/commit/acbba703931753939138b1ada5f2da6cea4c4a7e2f1f12efe8003113f72689e6))
* **plugins:** add plugin and connector packages for 15 AI clients ([9fa590d](https://github.com/Distral-Docs/distral-app/commit/9fa590d7745c2c611d6c0e2ccb898eeacdcb113a82c3441bf2e7688d2cc7ffa6))

## [0.12.0](https://github.com/Distral-Docs/distral-app/compare/v0.11.0...v0.12.0) (2026-12-21)


### Features

* **auth:** add browser first-run setup and in-app password management ([88e7fe2](https://github.com/Distral-Docs/distral-app/commit/88e7fe2ba16cfb1fee71f7c109decfea8a135ca658fb263d4da5b54d8d2a9cb2))
* **auth:** add browser first-run setup and in-app password management ([7a01668](https://github.com/Distral-Docs/distral-app/commit/7a016685230902a02e505cd852b387cb49b763caa52eddde54dedfbd506277c1))

## [0.11.0](https://github.com/Distral-Docs/distral-app/compare/v0.10.3...v0.11.0) (2026-12-21)


### Features

* finish Simple mode, add read-only demo preview, and unify plugin sync ([5d623cb](https://github.com/Distral-Docs/distral-app/commit/5d623cb8dc42ec1df58b6192e61adb5bd736192fd9642973fe386cc59bbe0449))
* finish Simple mode, add read-only demo preview, and unify plugin sync ([6837fb3](https://github.com/Distral-Docs/distral-app/commit/6837fb36276de94e22cd3c038041276096a2af000e38671fc79d7f1185ef2c71))


### Bug fixes

* **web:** polish Knowledge Graph auto-fit, demo UX, Simple mode, and mobile tables ([10ce46c](https://github.com/Distral-Docs/distral-app/commit/10ce46cf0fda6b8803f20ecbdb03888a0725eb05248eab557da59e972f24beb5))
* **web:** polish Knowledge Graph auto-fit, demo UX, Simple mode, and mobile tables ([f8ee612](https://github.com/Distral-Docs/distral-app/commit/f8ee6124604c945eb8b7bb802b7e82fd40755795f9f12ded2061a08839bde667))


### Documentation

* add live demo badge, demo row, and Gemini CLI install to README ([dfdb243](https://github.com/Distral-Docs/distral-app/commit/dfdb243fc0905f71f39ffb4fa86175bbb6f8783548fa85ee123a0ebebc774cdd))
* add live demo badge, demo row, and Gemini CLI install to README ([d54e31c](https://github.com/Distral-Docs/distral-app/commit/d54e31c2859fe53e10c8f8b5218a14ab60205ada800e586d41da4790d396002f))

## [0.10.3](https://github.com/Distral-Docs/distral-app/compare/v0.10.2...v0.10.3) (2026-12-21)


### Bug fixes

* **plugin:** drop the icon field from plugin.json ([1e5ef8a](https://github.com/Distral-Docs/distral-app/commit/1e5ef8a5ccb421a7ad949b36a548e73c35545d897dc87cce0df2a043902b29c2))
* **plugin:** drop the icon field from plugin.json ([4cc3025](https://github.com/Distral-Docs/distral-app/commit/4cc3025ccedd11ee7e8a619f7c4eceb0c5ff3ca01d783c68f285fe8cfbd7e2d5))

## [0.10.2](https://github.com/Distral-Docs/distral-app/compare/v0.10.1...v0.10.2) (2026-12-20)


### Bug fixes

* **mcp:** clarify supersede direction, warn on uncaptured sources, document Ollama context length ([9f3e15a](https://github.com/Distral-Docs/distral-app/commit/9f3e15ad3a0e4fb15892951f405094cecc38c02c09664e0f20167be51ec0e314))
* **mcp:** clarify supersede direction, warn on uncaptured sources, document Ollama context length ([89c49f0](https://github.com/Distral-Docs/distral-app/commit/89c49f087014c870e3446ec27116a94771a140e07910b0e95e9f184a7d6fa779))
* **plugin:** remove the bundled icon so directory updates pass the image rule ([8e32ab1](https://github.com/Distral-Docs/distral-app/commit/8e32ab16fee68deacd72cf4a898bc893123d77dd8c0836da3638e93a2540e317))


### Documentation

* **gateway:** check the deployer's identity binding in the deploy guide ([458712e](https://github.com/Distral-Docs/distral-app/commit/458712e49cc67c5bcaf4f6c7c28e8623f8cd3625571c44cdcc9ea1608d8e38b5))

## [0.10.1](https://github.com/Distral-Docs/distral-app/compare/v0.10.0...v0.10.1) (2026-12-20)


### Bug fixes

* clear the remaining code scanning alerts ([053b729](https://github.com/Distral-Docs/distral-app/commit/053b729269fed75a4a14bdb27e0da53d76d6d167d274df506b01dcb8f0253d38))
* **web:** polish Simple mode copy in Connect AI modal ([b05f05b](https://github.com/Distral-Docs/distral-app/commit/b05f05bf7f118602fae8dde2e6123a9845cffbc98f75d04eeb98c16114aa0d1e))
* **web:** polish Simple mode copy in Connect AI modal ([3f30914](https://github.com/Distral-Docs/distral-app/commit/3f3091432e79f2808b1e234cd9ce2e7d41e5654918f2585f9ed7bc3df0798a6a))
* **web:** preserve Mermaid foreignObject labels in DOMPurify and decode Outline headings ([db21e20](https://github.com/Distral-Docs/distral-app/commit/db21e20f0626b6c4612de8410191847cdc8263beabb3d79afebcb8a53608c223))

## [0.10.0](https://github.com/Distral-Docs/distral-app/compare/v0.9.2...v0.10.0) (2026-12-20)


### Features

* **editor:** live preview, formatting toolbar, block keyboard flow, undo, nested lists and drag reorder ([7c64123](https://github.com/Distral-Docs/distral-app/commit/7c64123ec4018276ccb88f23295849dc30a1f2fc4f17af486ad7f98a8ec17990))
* **editor:** live preview, keyboard block flow, undo, nested lists and drag reorder ([547f775](https://github.com/Distral-Docs/distral-app/commit/547f775b1b7c631513277a956c0b50d06ea4a803da645cc5e3fdf9ccf8587bfb))
* read-only share links for single pages ([3fa36a4](https://github.com/Distral-Docs/distral-app/commit/3fa36a4aca125cda907317a74839ed99ff0b862faf847124426ec2f2dee4fb8c))
* read-only share links for single pages ([826c3ba](https://github.com/Distral-Docs/distral-app/commit/826c3ba0be288514fe96f305d12c57d8907336a17b46083294e030f6a18ba6c3))
* **server:** sync roles from the OIDC role claim and keep MCP SSE streams alive ([ff28a19](https://github.com/Distral-Docs/distral-app/commit/ff28a1902d642304f1012c154bcd264e2969ba15077f48af940a0dd014fd4751))
* **server:** sync roles from the OIDC role claim, keep MCP SSE streams alive ([a470c18](https://github.com/Distral-Docs/distral-app/commit/a470c18010d3090a846f2a54a2cbbac9cc013de6e0f634cb26ccdb0d9b09c5ac))
* **web:** Simple and Developer mode ([0d14e27](https://github.com/Distral-Docs/distral-app/commit/0d14e276d45ecfbcd0d68cb22374d4d8d9b9c4e63e0c42092f51cda0c8df1f03))
* **web:** Simple and Developer mode ([9aa2f3b](https://github.com/Distral-Docs/distral-app/commit/9aa2f3bac7251f86d6de7589fa3c7423365e01a89ebc242969b111193de4709f))


### Bug fixes

* **core:** trim the share link's image base without a regex ([45f7814](https://github.com/Distral-Docs/distral-app/commit/45f781460c8792034a39967858eaa5b6497da29475a610b4886f0894f2dc86f7))


### Documentation

* add the terms of service link to the Claude Code plugin ([c57df7d](https://github.com/Distral-Docs/distral-app/commit/c57df7d2273dd68e8ce508ed1b034e3749f095e8996aeea2b2ee695b0340c709))
* add the terms of service link to the Claude Code plugin ([3018ea8](https://github.com/Distral-Docs/distral-app/commit/3018ea8482cb8757b21573903649d50f51b630cc318068975703e50f5688ea35))

## [0.9.2](https://github.com/Distral-Docs/distral-app/compare/v0.9.1...v0.9.2) (2026-12-19)


### Bug fixes

* **import:** convert HTML with a single-pass parser instead of regexes ([6652bf8](https://github.com/Distral-Docs/distral-app/commit/6652bf8c56aaaa8d07dadf47b9e86b934bda9e264c9a0c517808a85c179357f9))
* **import:** convert HTML with a single-pass parser instead of regexes ([a583daf](https://github.com/Distral-Docs/distral-app/commit/a583dafb4c29f34ed0eded1359c196c88ce743677e6859e7e61f14f8759f210b))
* **import:** decode HTML entities once, at the end ([6c7b125](https://github.com/Distral-Docs/distral-app/commit/6c7b1253262ec269e10a74243e0578bd5c1d293e800e95ec299a23eb1fb5b908))
* **import:** keep the HTML converter's block stripping as it was ([7262e09](https://github.com/Distral-Docs/distral-app/commit/7262e09e3c5cef47d5c93f0b4751c99d649f0ee62c688c1667b8c15d55b92356))
* **import:** strip script, style and comment blocks until none are left ([b70673b](https://github.com/Distral-Docs/distral-app/commit/b70673b4b28cda60344c6083bdf049d94e694edd2967a0e6f3fdfdba8b19fe2b))
* **security:** replace backtracking regexes and close file races found by CodeQL ([bdfb214](https://github.com/Distral-Docs/distral-app/commit/bdfb21477dea0f41c1cf65e7a8b83d138b9e3fef873b04c554586733abc222c2))
* **security:** replace backtracking regexes and close file races found by CodeQL ([a865382](https://github.com/Distral-Docs/distral-app/commit/a8653827587c1f08e316c6f28baa9d58932118ddf8e7b05654cda782d3a2f249))

## [0.9.1](https://github.com/Distral-Docs/distral-app/compare/v0.9.0...v0.9.1) (2026-12-19)


### Bug fixes

* let release-please bump the Antigravity and Gemini CLI plugin versions ([3f95582](https://github.com/Distral-Docs/distral-app/commit/3f955821ecbea13fd40d5fdd731b13b71f697454219fde1fe99de91cd90603e4))


### Documentation

* ChatGPT app directory checklist and $schema for the ChatGPT package ([be76743](https://github.com/Distral-Docs/distral-app/commit/be76743ef0f1a996c95267dbb3c05a57ebfdfedec1b74af974d271b6a5b5aa2c))
* ChatGPT app directory checklist and $schema for the ChatGPT package ([bc088be](https://github.com/Distral-Docs/distral-app/commit/bc088beba2e76afa1c72768a53383cdf6188ad9b0991a2877083a7e90635c49c))
* install the Claude Code plugin from Distral-Docs/distral-plugin ([71a9787](https://github.com/Distral-Docs/distral-app/commit/71a9787063975e2148e8145bfd651fce5ea26e2a7a69714db48d806917dd1ef5))
* install the Claude Code plugin from Distral-Docs/distral-plugin ([f3aeec3](https://github.com/Distral-Docs/distral-app/commit/f3aeec3f9cebea5fcebeac229ea93b71e5a1957e8e74c74f9f7049c3b25bf10f))
* mirror the plugin's fixed MCP address and icon path from distral-plugin ([2da492d](https://github.com/Distral-Docs/distral-app/commit/2da492da6dd749d7f191bd62c91ce77c24667fe706cacd62ffbf042e2826f43d))
* mirror the plugin's text changes from distral-plugin ([9ea72ee](https://github.com/Distral-Docs/distral-app/commit/9ea72ee6872510d35184298f7ad696022fd1945d41d5c8c8f405b64b3193c3e5))
* mirror the plugin's text changes from distral-plugin ([e4d92a3](https://github.com/Distral-Docs/distral-app/commit/e4d92a3c22da3e77de1ebb2959e24de11f4e7a3cb38e2728514cf7b09f22bd24))

## [0.9.0](https://github.com/Distral-Docs/distral-app/compare/v0.8.0...v0.9.0) (2026-12-18)


### Features

* add Gemini CLI extension ([b717484](https://github.com/Distral-Docs/distral-app/commit/b71748459ea597ed7a734fe9b09eed15babc465a3ad418339bc76b887b634a1d))
* add Gemini CLI extension ([7a70c78](https://github.com/Distral-Docs/distral-app/commit/7a70c781a11f904bde59b12245d5e7368a2c168cf202593f31d1bdbff9d710d6))
* add Google Antigravity plugin ([4d1b4cc](https://github.com/Distral-Docs/distral-app/commit/4d1b4cc5fe98293dbfcf54808f8b9f4dd62f197c1392ae66151d750117ae3d14))
* add Google Antigravity plugin ([c65a654](https://github.com/Distral-Docs/distral-app/commit/c65a6545131ea8b9ff5c0e499ae55708194914b5e952780c11eae8e45f7701b5))

## [0.8.0](https://github.com/Distral-Docs/distral-app/compare/v0.7.0...v0.8.0) (2026-12-18)


### Features

* **gateway:** logo_uri and optional Google-hosted connector icon for Gemini ([d7951eb](https://github.com/Distral-Docs/distral-app/commit/d7951ebd1635585e957e55d94e059fb4ed27bd756ef8a39139a6c1cb96084ae9))
* **gateway:** logo_uri and optional Google-hosted connector icon for Gemini ([73fda32](https://github.com/Distral-Docs/distral-app/commit/73fda32cc51165110b2c03a80cbb7fad161db8af72ebc5c6ee8f616d15192c0e))


### Documentation

* Cloud workspaces connect at their own address until the gateway's Cloud sign-in is on ([0501a11](https://github.com/Distral-Docs/distral-app/commit/0501a117f0922d7089b5e48f81d9d582edd8f2845435788a4df27a5a742bc5f0))
* point the plugin and reviewer account at Distral Cloud ([8342edd](https://github.com/Distral-Docs/distral-app/commit/8342edd319d762662fc7fe89c8549be3a81499f182ef6bcc4e0b6057c51c3779))
* refresh README for 0.7.0, Distral Connect and Cloud ([9d5399f](https://github.com/Distral-Docs/distral-app/commit/9d5399f1b3829ddadada44575a70499d37ba9def388b4d917db036a86cdf8bd9))
* refresh README for 0.7.0, Distral Connect and Cloud; prepare directory listings ([766f1e6](https://github.com/Distral-Docs/distral-app/commit/766f1e68e86ea2effa915708b8b4ad117d4297f0a2f6403dd7ada2e23ba98d84))

## [0.7.0](https://github.com/Distral-Docs/distral-app/compare/v0.6.1...v0.7.0) (2026-12-17)


### Features

* **auth:** sign out of the OIDC provider too ([b407bd5](https://github.com/Distral-Docs/distral-app/commit/b407bd56fcfa0c7616f41747212246b4f3a729ea87c14a77e33eb17488311593))
* **auth:** sign out of the OIDC provider too ([3bb2926](https://github.com/Distral-Docs/distral-app/commit/3bb29267942fcc4f3eb83081f626f7abe7a929b2293935d5ddfdb46619d20a93))
* **ui:** give the connector sign-in and consent pages the Distral look ([a7e0052](https://github.com/Distral-Docs/distral-app/commit/a7e0052b9b99ce79ea2b0ff9b84590fbf1e066d07d011773811ca799a2e9aa14))
* **ui:** one Distral look for connector sign-in and consent pages ([ca6d05e](https://github.com/Distral-Docs/distral-app/commit/ca6d05eac95d9ada4c6f2eb8bbff7845791eee6b4dfe96ef9f090e9440a3b159))


### Bug fixes

* **brand:** transparent ribbon icons, and connector icons served by mcp.distral.app ([8a63ae2](https://github.com/Distral-Docs/distral-app/commit/8a63ae288de7e786fb75ecc45703843e93c9d08e7b283c7548dd816002eeba44))
* **brand:** transparent ribbon icons, and connector icons served by mcp.distral.app ([45c6296](https://github.com/Distral-Docs/distral-app/commit/45c6296a3e2b336c6fb7ad810fc5a202b48a45a7ac3b6e75748af7b62a5cd253))

## [0.6.1](https://github.com/Distral-Docs/distral-app/compare/v0.6.0...v0.6.1) (2026-12-17)


### Bug fixes

* **web:** stop the service worker answering sign-in pages with the app shell ([16f809b](https://github.com/Distral-Docs/distral-app/commit/16f809b843a88398d0ba7107ff24e892139471e5aaa892c8db3f78f12423b391))
* **web:** stop the service worker answering sign-in pages with the app shell ([772d6a0](https://github.com/Distral-Docs/distral-app/commit/772d6a08aeb3a61bf2f1303504cf6ed6f2f128ea242bbf7f7d4afda60d0a37cd))

## [0.6.0](https://github.com/Distral-Docs/distral-app/compare/v0.5.0...v0.6.0) (2026-12-17)


### Features

* **connectors:** get mcp.distral.app ready for the Claude and ChatGPT directories ([d4cf08a](https://github.com/Distral-Docs/distral-app/commit/d4cf08aadd1a16df36309329ae0ce1b4934db956e5a6ac771b5cb127850c7b0c))
* **connectors:** get mcp.distral.app ready for the Claude and ChatGPT directories ([e0e9f9e](https://github.com/Distral-Docs/distral-app/commit/e0e9f9e68f6b559ca543a3eab5d6840c217a9a2a9dd2c68808d4562c97e00884))
* **gateway:** one Distral Cloud sign-in at cloud.distral.app ([d9e6159](https://github.com/Distral-Docs/distral-app/commit/d9e6159193815f2ef30771cdf370e8ac0fe67b08818bafc2ad7af798ba59c19e))
* **gateway:** one Distral Cloud sign-in at cloud.distral.app ([4ea8e18](https://github.com/Distral-Docs/distral-app/commit/4ea8e1867b8721f1940637289c40c0a1d625dc4ca14857619bc290852b44a6cf))
* run a Distral server under a path prefix (BASE_URL with a path) ([cdae660](https://github.com/Distral-Docs/distral-app/commit/cdae660b62e4d602828c8c8c78a73a98759f355a3d317d493b14b2f801cfdfee))
* run a Distral server under a path prefix for Cloud workspaces ([48fc486](https://github.com/Distral-Docs/distral-app/commit/48fc48637788f13a227cc3aa620695e5d1ef3ad2a72dde346e082a3eaecae247))


### Bug fixes

* give Distral an icon where AI clients look for one ([3725719](https://github.com/Distral-Docs/distral-app/commit/3725719bfdd1cb072beecd403a0af9c77ec3873c5f4557e4a4232c0beebecdf7))
* give Distral an icon where AI clients look for one ([51fc112](https://github.com/Distral-Docs/distral-app/commit/51fc112e63b86e292164ce5493017c72d16e5f4aa05b32f89f694a15cd511829))


### Documentation

* **connectors:** name the hosted service's sub-processors ([4ba09ad](https://github.com/Distral-Docs/distral-app/commit/4ba09adb4a7c87ede6b115a3d9aa927a1641fc772481b18566ee9b57d8e25d06))

## [0.5.0](https://github.com/Distral-Docs/distral-app/compare/v0.4.0...v0.5.0) (2026-12-17)


### Features

* **gateway:** connect self-hosted servers through mcp.distral.app ([ce86cfb](https://github.com/Distral-Docs/distral-app/commit/ce86cfb933fff99ea4b938710e9fb24bc4e98d8a5942af5623e19bb5f6885a6a))
* **gateway:** Docker image and Cloud Run deploy pipeline ([fe6edda](https://github.com/Distral-Docs/distral-app/commit/fe6edda4505051064224f590fa148126cfe054c1e560c7a8a4111638cd505c90))
* **gateway:** Docker image and Cloud Run deploy pipeline ([1e31883](https://github.com/Distral-Docs/distral-app/commit/1e3188334412a1e1bea4233e65f869534e063712efe19d29c543c83b63ad61d3))
* **gateway:** Postgres store so the front door can run on Cloud Run ([6714eb3](https://github.com/Distral-Docs/distral-app/commit/6714eb3bd7d275c693a6b9530c5d097a60b7cc3c98e235de989c3c63021ad51d))
* **gateway:** self-hosted relay with private-network fencing and CONNECT_RELAY switch ([2683b93](https://github.com/Distral-Docs/distral-app/commit/2683b933618bdd13e9e3a1fc5576cf581aafb9602927b86cc13acae1149b7e22))
* **gateway:** use Neon's pooled Postgres as the hosted default ([63ec0a8](https://github.com/Distral-Docs/distral-app/commit/63ec0a8f5c4c04924244f4a3f6a5a3a0946695fd6ef11b205818f1b43ad16783))
* install from the published image instead of building locally ([f18855a](https://github.com/Distral-Docs/distral-app/commit/f18855a5d6ccecaa99971e2f097a99f507ebca7280501da4471ab603cd93356b))
* install from the published image instead of building locally ([0758270](https://github.com/Distral-Docs/distral-app/commit/0758270c21746e76749504edf8f26b32ae35a67f7bd0314c511cac323e070221))


### Bug fixes

* stop install.sh when another server holds the port ([fc194cf](https://github.com/Distral-Docs/distral-app/commit/fc194cf518e5fdd2326a7b3726c558582d0e58cb562f442a4ae839253fac2aea))
* stop install.sh when another server holds the port ([1d0ed74](https://github.com/Distral-Docs/distral-app/commit/1d0ed740dc78dfbe868a0d19cec5295229582e7d1b50d16326261591750bdba7))


### Documentation

* **gateway:** step-by-step Neon setup and zsh-safe commands in the deploy guide ([6ccc822](https://github.com/Distral-Docs/distral-app/commit/6ccc822cc7fc3280ef094ddd432c38bf55c847624b54762799db6af80a895ada))
* use the short distral.app/install command ([ffc5503](https://github.com/Distral-Docs/distral-app/commit/ffc55038780f898460e7d65d9df48144224d10c6e3de99912cb58b9e54837a15))
* use the short distral.app/install command ([9057cdd](https://github.com/Distral-Docs/distral-app/commit/9057cddcbf0afbf2418905a1c9ae6eb8b2c6867d1989de06d146678a9c1ff104))

## [0.4.0](https://github.com/Distral-Docs/distral-app/compare/v0.3.1...v0.4.0) (2026-12-16)


### Features

* **gateway:** mcp.distral.app front door with workspace sign-in and relay ([b486557](https://github.com/Distral-Docs/distral-app/commit/b486557c41a214f251016ba327b514ba98a0b812e92cdb55b1c131f8a9e4a4c9))
* **gateway:** mcp.distral.app front door with workspace sign-in and relay ([7aa972c](https://github.com/Distral-Docs/distral-app/commit/7aa972c82d70a7a0c9c03ab5f1753b9b30503d736edebb7fee58830aea54a8f8))
* **gateway:** show cloud.distral.app workspaces and document the Cloud Run deploy ([b2bc404](https://github.com/Distral-Docs/distral-app/commit/b2bc404a32d269c6b411c3af83eb2810e0e6c25483d7988d35edb411b2a599ec))
* **seo:** keep Distral servers out of search and point listings at distral.app ([9ce32e1](https://github.com/Distral-Docs/distral-app/commit/9ce32e1726f0b1c11aa561786c105fc5bbbc01df5148de0f5c2d0f62e5c7ef9f))


### Bug fixes

* **ci:** use the org's exact case in the MCP Registry namespace ([1d2e66e](https://github.com/Distral-Docs/distral-app/commit/1d2e66eb5b027f3f387c1ee1c9f63b1ad61751845c6e1df873b4bbd40726f097))
* **ci:** use the org's exact case in the MCP Registry namespace ([cfc5a18](https://github.com/Distral-Docs/distral-app/commit/cfc5a18ec4c771dfc7ccb09b5ad32c543cd5e8dbd6aa9fb5eedadca8093c81cd))


### Documentation

* add community health files and restore the Apache-2.0 license text ([1d647e9](https://github.com/Distral-Docs/distral-app/commit/1d647e9cdfb61492a6b18e16a21299ad1821beceacfef473cc6d1e312b4666bf))
* set support@distral.app as the code of conduct contact ([6fbad92](https://github.com/Distral-Docs/distral-app/commit/6fbad9213b90ca9add1aa83478fcf403b3f8577a2c3100943eff21d03c8b72bb))

## [0.3.1](https://github.com/Distral-Docs/distral-app/compare/v0.3.0...v0.3.1) (2026-12-16)


### Documentation

* use support@ and security@distral.app as public contacts ([2fd75cb](https://github.com/Distral-Docs/distral-app/commit/2fd75cb27f971704ef775016a96385fba050fd689c5d120d681cf0a2616e6980))
* use support@ and security@distral.app as public contacts ([d022424](https://github.com/Distral-Docs/distral-app/commit/d0224248817a88617d18aa759dae5706cd1e89285b837ee18e914509058bac10))

## [0.3.0](https://github.com/Distral-Docs/distral-app/compare/v0.2.0...v0.3.0) (2026-12-16)


### Features

* **auth:** admin-created OAuth clients for Gemini Enterprise ([477d47c](https://github.com/Distral-Docs/distral-app/commit/477d47c091377c1813a78040411f4325378b4824e2c839039613bd89633fb1f6))
* **auth:** admin-created OAuth clients for Gemini Enterprise ([f2fde0a](https://github.com/Distral-Docs/distral-app/commit/f2fde0a62f79d13662a17112cb45f134560c1c53ca72250ecb6f5cd613e2c4e2))
* **connectors:** publish Distral to the official MCP Registry ([0a4b758](https://github.com/Distral-Docs/distral-app/commit/0a4b7587db70d5fe25a7335dbb0f1756dd2d25f80dc632b193f03d3c3f3f96fc))
* **connectors:** publish Distral to the official MCP Registry ([aad9c64](https://github.com/Distral-Docs/distral-app/commit/aad9c648ef6eaca411edaea7f6ee674106b2b1c945d98d461fde4b659a8a7845))


### Documentation

* **plugin:** get the Claude Code plugin ready for the Claude directory ([81f152c](https://github.com/Distral-Docs/distral-app/commit/81f152cddc24d8676d5be882ef6c69d301b6e04f3d7241fbcd3136c2a67dde69))
* **plugin:** get the Claude Code plugin ready for the Claude directory ([94e8403](https://github.com/Distral-Docs/distral-app/commit/94e84036074a4f06cf209125acf24fb2799c441659a441c67bb391b4c714158d))

## [0.2.0](https://github.com/Distral-Docs/distral-app/compare/v0.1.0...v0.2.0) (2026-12-16)


### Features

* add Freshness SLAs, Git image uploads, and multi-page/Swiss PDF export ([9abcfdb](https://github.com/Distral-Docs/distral-app/commit/9abcfdbba3069ec59ec7e998de330f28567b8c2848ad28459d898a2e47dce7aa))
* **auth:** sign in to the web app with OIDC ([6219b35](https://github.com/Distral-Docs/distral-app/commit/6219b3552ff6ecb9e77e9c64ed0b9e967cd831216557fb08c8fc8c14618d9e30))
* **auth:** users, roles and per-workspace permissions ([f54f0c6](https://github.com/Distral-Docs/distral-app/commit/f54f0c6ee23d722f32a9e40de966366d811c316a7eb3137442005e25f71bd62c))
* **connectors:** directory readiness kit for Claude and ChatGPT ([c99625b](https://github.com/Distral-Docs/distral-app/commit/c99625bfa0f35e9c9534697245f16708b84ad4803c63e1c183a9caeec0ad53b5))
* **connectors:** directory readiness kit for Claude and ChatGPT listings ([b27340f](https://github.com/Distral-Docs/distral-app/commit/b27340f18adbef451b267f4f1fe1b32c7061cf8254f1629331190715ae31b5d7))
* **connectors:** official Claude Code plugin and marketplace ([e41575e](https://github.com/Distral-Docs/distral-app/commit/e41575e90827e0478c3064dc125dee7101f523beeb11fe28366ea60542725c6d))
* **connectors:** official Claude Code plugin and marketplace ([9f62fe9](https://github.com/Distral-Docs/distral-app/commit/9f62fe98ba93853ced7aa6e8e6127b6a6f9a35f79924f95c0cc8ba465125674e))
* **db:** numbered SQLite migrations with upgrade tests from v0.1.0 ([c27ed63](https://github.com/Distral-Docs/distral-app/commit/c27ed636c5f2894c8021680d4b137d248b43439a70cbf2598546148443c2645a))
* **db:** numbered SQLite migrations with upgrade tests from v0.1.0 ([b3bedda](https://github.com/Distral-Docs/distral-app/commit/b3beddae46fc2c2098d80233cd10f8a876875add61b671325b0b67314edf7fde))
* ee/ folder, commercial license and edition feature flags (ATR-79) ([306c9ae](https://github.com/Distral-Docs/distral-app/commit/306c9ae9b469fc19949c9e89db579fcb8c7d823f92432a954a68786368755a98))
* ee/ folder, commercial license and edition feature flags (ATR-79) ([7befa80](https://github.com/Distral-Docs/distral-app/commit/7befa80bef311246a8ce031d9853fa09a4e7a1acc322d8d7a7b6e6e0983c9539))
* move, rename, delete and restore pages (ATR-73) ([691d8b1](https://github.com/Distral-Docs/distral-app/commit/691d8b1df034fe3dfa0c0de74101590bd355bf8e0a7f1ebe3298245012550ce9))
* only people can verify pages ([ff2a6c3](https://github.com/Distral-Docs/distral-app/commit/ff2a6c39f16bc22a69790afd615fdbd292f11f0661d4c0d6e0a6a7777e2b0df4))
* **server:** JSON logs with request IDs, /ready, Prometheus /metrics and optional OpenTelemetry (ATR-78) ([23260c9](https://github.com/Distral-Docs/distral-app/commit/23260c9c7ed362484f8df5d2c72a83af0d32a428172340522229cce5a03dba93))
* **web:** connect-a-client panel with Cursor install link and setup snippets ([c42b063](https://github.com/Distral-Docs/distral-app/commit/c42b0637b3f6165873fb4c5770032afb7d1893781184b7d925ed238392999706))
* **web:** connect-a-client panel with Cursor install link and setup snippets ([4940118](https://github.com/Distral-Docs/distral-app/commit/4940118c16089cb2bc34bab5db8a584715d5a7dff80a230570c10aa8c172e2ff))
* **web:** use the real Distral ribbon logo everywhere ([d7caebd](https://github.com/Distral-Docs/distral-app/commit/d7caebd8e8b2398df0f546e7535f7d7f411f592bad7a7abb3967b946c4a5ad92))


### Bug fixes

* **auth:** rate-limit web login and make web sessions revocable ([a1f3653](https://github.com/Distral-Docs/distral-app/commit/a1f36537f423bcd8253f3c74dba2f207ba7c6755694a01f9eaad264d7fadb4e9))
* **auth:** rate-limit web login and make web sessions revocable ([4d7f3e0](https://github.com/Distral-Docs/distral-app/commit/4d7f3e037aadc65fb8240c2bbfac7e31c5a7d177422b97d4a1d2f71b8a8832f4))
* **auth:** scope web sessions to their credential and require admin for token management ([29d2416](https://github.com/Distral-Docs/distral-app/commit/29d2416ed4145ee298580cc0ffe34ebb46df301a7a48858f1933923f2d82bc29))
* **auth:** scope web sessions to their credential; admin-only token management ([667c2c0](https://github.com/Distral-Docs/distral-app/commit/667c2c0d7354de591e80c9dbb119b9d68f1848f3adcdf3d292897005b6224353))
* clear verification on edits and compute freshness in one place ([43305ed](https://github.com/Distral-Docs/distral-app/commit/43305ed775c2ba6bef243bb6d9efc94ad6c29bfb771ac1c63d7e7fafb23bbb8a))
* **data:** keep audit log, proposals and comments in state.db so backups and index rebuilds keep them ([7734e05](https://github.com/Distral-Docs/distral-app/commit/7734e053d564f4b7a10795123faecb807129ca7e54f8126e5d40a264786a9e86))
* **data:** move audit log, proposals and comments to state.db; fix backup docs ([ed78831](https://github.com/Distral-Docs/distral-app/commit/ed788316b20f239eafdd5e850e67f252e40c2a182c504553ca9ae4714908e1c0))
* **editor:** keep image titles, escaped alt text and unfilled images through an edit ([98a0bb2](https://github.com/Distral-Docs/distral-app/commit/98a0bb2f85c929e31928fb0eab26566a2ba456543f7b9b2c0a46e3e02c42c486))
* keep uploads out of Git until a page is saved; make exports complete ([e26954b](https://github.com/Distral-Docs/distral-app/commit/e26954b70fa2af44989b3866e0156aba04a6f44cc37d0189744f6a9d9f087ca2))
* **pwa:** filter large chunks with a manifest transform so CI builds pass ([8a48408](https://github.com/Distral-Docs/distral-app/commit/8a48408ad77e5de15e36a6093e1e6be5cd1839d4c8e923620d9968b1552fe18f))
* **pwa:** open offline on any page, keep server pages out of the cache, slim the precache ([d4f7df4](https://github.com/Distral-Docs/distral-app/commit/d4f7df4c288a0f705f25d6af8963d90580cc5d2ca2fb13a1f3980aba553fb8e0))
* reject nameless page files and list in-use workspaces in get_schema ([54f6c9f](https://github.com/Distral-Docs/distral-app/commit/54f6c9fd4d8ac427c2af265e1c2a734956074f16b54238ec38ec6233536cec35))
* **security:** add CSP and security headers, stop leaking internal error text ([42c2586](https://github.com/Distral-Docs/distral-app/commit/42c258695a27df3b5d2797ef451ac350052f0efcf3987cb6135dd725e8358020))
* **security:** add CSP and security headers, stop leaking internal error text ([dafef9b](https://github.com/Distral-Docs/distral-app/commit/dafef9b6576974b27a4b2e5f86b4030928c479a4b79cb8cf884ed77afbfe2097))
* **web:** polish UI rough edges from the Dec 15 audit (ATR-74) ([04dfdf8](https://github.com/Distral-Docs/distral-app/commit/04dfdf8c39222a8c0b1dda8e267f62f5bc9f64e3bf4b5ee62644e2e1b88bfab0))
* **web:** polish UI rough edges from the Dec 15 audit (ATR-74) ([bc8efab](https://github.com/Distral-Docs/distral-app/commit/bc8efab58a2d8755e8ab942866dbe9fa37cded8f2ae64344b15f6627f15bde2f))


### Documentation

* **connectors:** fill in operator name and contact email ([f650218](https://github.com/Distral-Docs/distral-app/commit/f650218769dce5bf6ce6599a2eda52825a6bd2756cd9840f2b56e18dcc6ee666))
* **connectors:** keep the support page for every user ([abc2c0a](https://github.com/Distral-Docs/distral-app/commit/abc2c0a3765c84fcbd5048bc3ffd8f3446f25c51b19c74b621d3cb17f0a9a606))
* **connectors:** label policy pages as covering the hosted service only ([0f80ed5](https://github.com/Distral-Docs/distral-app/commit/0f80ed540b8a45bcc8e2260f6d4aa741f241dbd2b45ffdc5339c9fab813a5a03))

## 0.1.0 (2026-12-14)

First tagged release.
