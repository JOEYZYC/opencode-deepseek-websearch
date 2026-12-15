# Changelog

## [1.0.0]

- Establish the stable [1.x public contract](README.md#compatibility-and-stability) under SemVer. The supported SDK range is `@opencode/plugin >=2.0.32 <3`.
- Register Fetch as a direct tool (`deepseek_fetch` on OpenCode 2.5.1). Check Fetch and `read` permissions when upgrading. Search behavior is unchanged.
- Return the full Markdown supplied by DeepSeek. Remove `maxFetchChars` from configuration; leftover values are ignored. When OpenCode saves long output, continue with `read` rather than fetching again.
- Reject Fetch JSON responses larger than 5 MiB after decompression.

## [0.2.0]

- Stop overriding the host's search provider. Set `websearch.provider` to `deepseek` to select it explicitly.
- Add configurable search and Fetch text limits, request timeouts and offline tests.

## [0.1.0]

- Introduce the DeepSeek provider for OpenCode's built-in `websearch` and a separate `deepseek.fetch` tool for Markdown page content.

[1.0.0]: https://github.com/JOEYZYC/opencode-deepseek-websearch/compare/v0.2.0...v1.0.0
[0.2.0]: https://github.com/JOEYZYC/opencode-deepseek-websearch/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/JOEYZYC/opencode-deepseek-websearch/tree/v0.1.0
