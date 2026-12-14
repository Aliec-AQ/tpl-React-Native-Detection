# tpl-React-Native-Detection

Finds which third-party npm libraries (and which versions) a React Native Android app ships, from its
Hermes bytecode alone.

Seminar project linked to [X-TPL](https://x-tpl.github.io/).
Supervision: [Thomas Sutter](https://github.com/7homasSutter). Author: [Amaury Quilliec](https://github.com/Aliec-AQ).

## Why

A React Native app ships all its JavaScript as one Hermes bytecode bundle. The APK has no list of the npm
packages inside, so APK scanners can't tell which libraries (or vulnerable versions, or licenses) an app
contains. Comparing raw code does not work either: the same library compiles differently in every app.

## How it works

Build a reference of library fingerprints once, then look for them in apps.

```
add <package>   install > bundle (Metro) > hbc (hermesc) > decompile > split > select > fingerprint
index           all library fingerprints -> one reverse index (feature -> library, version, function)
detect <apk>    extract > decompile > split > fingerprint > match against the index
```

- **Fingerprint `names`** (`src/steps/fingerprint/names.mjs`): for each function, the names it uses
  (property names, strings, globals) and unordered pairs of nearby names. Compilers rename local
  variables and reorder code, but they cannot rename the properties code reads and writes.
- **Matcher `assign`** (`src/steps/matching/assign.mjs`): rare names weigh more (IDF). A library function
  counts as found only when one app function contains it, one-to-one. The version is picked by a weighted
  Jaccard over the names that differ between versions.
- **Matcher `rare`** (`src/steps/matching/rare.mjs`, the default): runs `assign`, then adds libraries whose
  unique names sit close together in the app (Metro numbers a package's files next to each other), which
  finds libraries the app's compiler rewrote.

The interfaces between the steps are in `src/contract/contract.mjs`. A new fingerprinter or matcher is one
file plus one `register` line in `src/steps/fingerprint/index.mjs` or `src/steps/matching/index.mjs`.
Earlier fingerprinters and matchers (winnow, minhash, anchors, graph, idf, lsh) are archived in
`../workspace/archive/fingerprinters-and-matchers`, with their results.

## Best configuration and results

`tpl.config.json`: fingerprint `names` `{ w: 3, minNames: 4, small: 10 }` + matcher `rare` `{ rescue: 0.5 }`
(these are also the code defaults). `tpl.heldout.json` (same, with the held-out truth) is in `../workspace/archive/evaluation/configs/`.

Micro F1 at library level (precision / recall / macro F1):

| Data | Micro F1 | Precision | Recall | Macro F1 | Version accuracy |
| ---- | -------- | --------- | ------ | -------- | ---------------- |
| Held-out, 29 APKs never used for tuning | **81.0 %** | 82.4 % | 79.7 % | 81.3 % | 59.3 % (243/410) |
| Whole dataset, 1,623 APKs | 60.5 % | 51.5 % | 73.3 % | 60.3 % | 53.9 % |
| Whole dataset, dependency-aware* | 77.8 % | 83.0 % | 73.3 % | | |

\* A found library that is a (transitive) npm dependency of a library the app lists is not counted as a false
positive: it is really in the bundle, but `package.json` only lists direct dependencies.

## Requirements and install

- Node.js 20 or newer, `npm` on the `PATH`
- `npm install` (for `@babel/parser`)
- Hermes tools: `hermesc` (compiler, for `add`) and `hermes-decomp` (decompiler, for `add` and `detect`), per OS
  as below. `tools.hermesc` / `tools.hermesDecomp` in the config take one path, or paths keyed by OS
  (`win32`, `linux`, `darwin`; an `os-arch` key such as `linux-arm64` wins over the OS key).

### Install on Linux/macOS/Windows

| | hermes-decomp (default path) | hermesc |
|---|---|---|
| Windows | `scripts/hermes-decomp/hermes-decomp.exe` | `scripts/hermes-compiler/hermesc.exe` |
| Linux x86_64 / arm64 | `scripts/hermes-decomp/linux/hermes-decomp` | from `environment/` (x86_64 only) |
| macOS Apple Silicon | `scripts/hermes-decomp/macos/hermes-decomp` | from `environment/` |

hermes-decomp: download the archive for your OS from the
[Symbiotic hermes-decomp releases](https://github.com/SymbioticSec/hermes-decomp/releases), the **same version
as the Windows exe (v0.2.4)**: `hermes-decomp-v0.2.4-linux-x86_64.tar.gz`, `-linux-arm64.tar.gz` or
`-macos-arm64.tar.gz`. Check it against `SHA256SUMS` from the same release, unpack it so the binary ends up at the
path above, and make it executable:

```bash
sha256sum -c --ignore-missing SHA256SUMS        # macOS: shasum -a 256 -c --ignore-missing SHA256SUMS
mkdir -p scripts/hermes-decomp/linux && tar -xzf hermes-decomp-v0.2.4-linux-x86_64.tar.gz -C scripts/hermes-decomp/linux
chmod +x scripts/hermes-decomp/linux/hermes-decomp   # move the binary there if the archive has a subfolder
```

Intel Macs: there is no hermes-decomp build; build it from source and set `tools.hermesDecomp.darwin`.

hermesc: on Linux/macOS it is taken automatically from the `hermes-compiler` npm package that the first
`node cli.mjs add` installs in `environment/` (`hermesc/linux64-bin/hermesc` or `hermesc/osx-bin/hermesc`;
`chmod +x` it if npm left it non-executable), or set `tools.hermesc.linux` / `.darwin` to another build.
Linux arm64 has no such build.

**Results depend on the compiler.** A different hermesc than the Windows exe produces different library
bytecode: the Windows exe emits HBC 98, the environment's hermesc (hermes-compiler 260318099.0.9) emits HBC 99.
When you switch compiler (or OS), rebuild the libraries (`add --from hbc`) and the index, and re-check the
scores with `tune` before comparing with the numbers above.

## Commands

```bash
node cli.mjs add axios 1.8.0            # build one library version
node cli.mjs add --bulk libraries.json  # many at once
node cli.mjs index                      # build the reverse index
node cli.mjs detect app-release.apk     # find the libraries in an app
node cli.mjs tune                       # score parameters against tune.truth
node cli.mjs --help                     # all flags and config keys
```

Every stage is cached; `--from <stage>` redoes a stage and the ones after it. Settings live in
`tpl.config.json` (or `--config <file>`).

The evaluation scripts that produced the numbers above (score-all, fp-experiment, the whole-dataset job) and
their truth/config files are in `../workspace/archive/evaluation/` with a README of each file and the exact commands.

Tests: `node --test test/*.test.mjs` (synthetic, no Hermes tools needed).

## More

- [Background notes](docs/background.md): what Metro and Hermes do to library code
- [Metro config report](docs/metro_config_report.md)
