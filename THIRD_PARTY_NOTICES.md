# Third-party notices

The safari-mcp engine and the Safari Sidekick app are released under the MIT licence (see `LICENSE`). The engine has no npm dependencies.

## Included in the Safari Sidekick app

**Node.js.** The app contains an unmodified official Node.js build, which runs the engine. Node.js is licensed under the MIT licence, and includes third-party components under their own licences. The full text ships inside the app at `Safari Sidekick.app/Contents/Resources/node-LICENSE`, and is also published at https://github.com/nodejs/node/blob/main/LICENSE.

## Used but not included

**Claude Code.** Safari Sidekick does not include Claude Code. When you choose Install in the app, it runs Anthropic's own installer (`https://claude.ai/install.sh`), which downloads Claude Code from Anthropic under Anthropic's terms. Your use of Claude, through a Claude plan or an API key, is governed by Anthropic's terms.

**Anthropic SDK.** The optional `run --api` mode of the command line tool loads `@anthropic-ai/sdk` if you install it yourself. It is not bundled.

## Trademarks

Claude and Anthropic are trademarks of Anthropic, PBC. Safari, macOS and Apple are trademarks of Apple Inc. This is an independent project, not made or endorsed by Anthropic or Apple.
