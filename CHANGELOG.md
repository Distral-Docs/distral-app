# Changelog

All notable changes to Distral Docs are recorded here. Entries are written by
[release-please](https://github.com/googleapis/release-please) from
[Conventional Commits](https://www.conventionalcommits.org/) on `main`; see
[docs/releasing.md](docs/releasing.md).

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
