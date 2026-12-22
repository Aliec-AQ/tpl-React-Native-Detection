# tpl-React-Native-Detection

Finds which third-party npm libraries (and which versions) a React Native Android app ships, from its
Hermes bytecode alone.

Seminar project linked to [X-TPL](https://x-tpl.github.io/).
Supervision: [Thomas Sutter](https://github.com/7homasSutter). Author: [Amaury Quilliec](https://github.com/Aliec-AQ).

## Why

A React Native app ships all its JavaScript as one Hermes bytecode bundle. The APK has no list of the npm
packages inside, so APK scanners can't tell which libraries (or vulnerable versions, or licenses) an app
contains. Comparing raw code does not work either: the same library compiles differently in every app.

## Quick start (Docker)

The easiest way to run it: the only thing to install is [Docker](https://docs.docker.com/get-started/get-docker/).
In this folder:

```bash
docker compose run --rm tpl     # opens a Linux shell in this folder (the first time, it builds the image)
```

Then, in that shell:

```bash
npm install                     # first time only
tpl-rn doctor                   # checks the setup
tpl-rn add axios 1.9.0          # build a library (the first add also sets up React Native, a few minutes)
tpl-rn index                    # build the index from the added libraries
tpl-rn detect /apks/app.apk     # find the libraries in an app
```

- Put your apps in `apks/`: the shell sees them in `/apks`. For another folder, set `TPL_APKS` before opening the
  shell (PowerShell: `$env:TPL_APKS="C:/my/apks"`, bash: `export TPL_APKS=/my/apks`).
- `detect` only finds libraries that are in the index. With an existing index, put it in `output/_index/` and skip
  `add` and `index`.
- The folder is mounted, not copied: code changes apply at once and results stay in `output/`.
- On a Linux host, first `chmod +x scripts/hermes-compiler/hermesc scripts/hermes-decomp/hermes-decomp`.
- `index` and `tune` on thousands of libraries need a 12 GB heap: give Docker more memory than that.
- Don't run `add` in Docker and directly on Windows at the same time, and redo a stage (`add --from`) on the system
  that built the library.

To run it without Docker, see [Requirements and install](#requirements-and-install).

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
  Jaccard over the names that differ between versions. A small library with a weak score is still reported when
  a library already found contains or imports its code ("dependency rescue", `depScore`; `groups.mjs`).
- **Matcher `rare`** (`src/steps/matching/rare.mjs`, the default): runs `assign`, then adds libraries whose
  unique names sit close together in the app (Metro numbers a package's files next to each other), which
  finds libraries the app's compiler rewrote.

The interfaces between the steps are in `src/contract/contract.mjs`. A new fingerprinter or matcher is one
file plus one `register` line in `src/steps/fingerprint/index.mjs` or `src/steps/matching/index.mjs`.
Earlier fingerprinters and matchers (winnow, minhash, anchors, graph, idf, lsh) are archived with their results in
the project's `workspace/` folder, which is not part of this repository.

## Best configuration and results

`tpl.config.json`: fingerprint `names` `{ w: 3, minNames: 4, small: 10 }` + matcher `rare` `{ rescue: 0.5 }`
(these are also the code defaults, with `depScore` 0.3).

Micro F1 at library level, measured on 13-14 December 2026, **before** dependency rescue was added; not measured
again since:

| Data | Micro F1 | Precision | Recall | Macro F1 | Version accuracy |
| ---- | -------- | --------- | ------ | -------- | ---------------- |
| Held-out, 29 APKs never used for tuning | **81.0 %** | 82.4 % | 79.7 % | 81.3 % | 59.3 % (243/410) |
| Whole dataset, 1,623 APKs | 60.5 % | 51.5 % | 73.3 % | 60.3 % | 53.9 % |
| Whole dataset, dependency-aware* | 77.8 % | 83.0 % | 73.3 % | | |

\* A found library that is a (transitive) npm dependency of a library the app lists is not counted as a false
positive: it is really in the bundle, but `package.json` only lists direct dependencies.

Dependency rescue (21 December 2026), on the 46 tuning APKs, with a ground truth that also lists dependencies two
levels deep (`expand-truth`). These APKs were used for tuning, so the scores are optimistic, and they can't be
compared with the table above (other apps, other ground truth):

| Setting | Micro F1 | Precision | Recall | Macro F1 | Version accuracy |
| ------- | -------- | --------- | ------ | -------- | ---------------- |
| Without dependency rescue | 69.7 % | 87.9 % | 57.8 % | 66.7 % | 61.1 % |
| With it (`depScore` 0.3, the default) | **72.4 %** | 86.0 % | 62.5 % | 69.4 % | 62.2 % |

## Requirements and install

Only to run it without Docker (otherwise see [Quick start](#quick-start-docker)).

- Node.js 20 or newer (22.11 or newer for `add`: React Native needs it), `npm` on the `PATH`
- `npm install` (for `@babel/parser`)
- Hermes tools: `hermesc` (compiler, for `add`) and `hermes-decomp` (decompiler, for `add` and `detect`), per OS
  as below. `tools.hermesc` / `tools.hermesDecomp` in the config take one path, or paths keyed by OS
  (`win32`, `linux`, `darwin`; an `os-arch` key such as `linux-arm64` wins over the OS key).

### Install on Linux/macOS/Windows

| | hermes-decomp | hermesc |
|---|---|---|
| Windows | included: `scripts/hermes-decomp/hermes-decomp.exe` | included: `scripts/hermes-compiler/hermesc.exe` |
| Linux x86_64 | included: `scripts/hermes-decomp/hermes-decomp` (needs glibc 2.39 or newer) | included: `scripts/hermes-compiler/hermesc` |
| Linux arm64 | download to `scripts/hermes-decomp/linux/hermes-decomp` | no build |
| macOS Apple Silicon | download to `scripts/hermes-decomp/macos/hermes-decomp` | from `environment/` |
| macOS Intel | no build: build it from source and set `tools.hermesDecomp.darwin` | from `environment/` |

The included tools are the same versions on Windows and Linux: hermes-decomp 0.2.4 and hermesc for HBC 98 (Hermes
bytecode version 98). On Linux, make them executable:
`chmod +x scripts/hermes-compiler/hermesc scripts/hermes-decomp/hermes-decomp`.

To download hermes-decomp, take the archive for your OS from the
[Symbiotic hermes-decomp releases](https://github.com/SymbioticSec/hermes-decomp/releases), in the **same version
(v0.2.4)**: `hermes-decomp-v0.2.4-linux-arm64.tar.gz` or `-macos-arm64.tar.gz`. Check it against `SHA256SUMS` from
the same release, unpack it so the binary ends up at the path above, and make it executable. On macOS:

```bash
shasum -a 256 -c --ignore-missing SHA256SUMS
mkdir -p scripts/hermes-decomp/macos && tar -xzf hermes-decomp-v0.2.4-macos-arm64.tar.gz -C scripts/hermes-decomp/macos
chmod +x scripts/hermes-decomp/macos/hermes-decomp   # move the binary there if the archive has a subfolder
```

On macOS, hermesc comes from the `hermes-compiler` npm package that the first `add` installs in `environment/`
(`chmod +x` it if npm left it non-executable), or set `tools.hermesc.darwin` to another build.

**Results depend on the compiler.** The included hermesc emits HBC 98; the one in `environment/` (hermes-compiler
260318099.0.9) emits HBC 99 and so produces different library bytecode. When you switch between them, rebuild the
libraries (`add --from hbc`) and the index, and re-check the scores with `tune` before comparing with the numbers
above. Switching between Windows and Linux x86_64 with the included tools needs no rebuild.

## Commands

In the Docker shell the command is `tpl-rn`; without Docker, write `node cli.mjs` instead.

```bash
tpl-rn doctor                   # check that this machine has everything
tpl-rn add axios 1.8.0          # build one library version
tpl-rn add --bulk libraries.json  # many at once
tpl-rn index                    # build the reverse index
tpl-rn detect app-release.apk   # find the libraries in an app; also writes an HTML report
tpl-rn detect apks/             # every .apk/.hbc in a folder, summary table at the end
tpl-rn tune                     # score parameters against the ground truth
tpl-rn expand-truth truth.json  # add the libraries' own dependencies to a ground truth
tpl-rn --help                   # all flags and config keys
```

`tune` needs a ground-truth file, `{ "app.apk": ["lib", "lib@1.2.3"] }`: set its path in `tune.truth`.

Every stage is cached; `--from <stage>` redoes a stage and the ones after it. Ctrl+C deletes the stage that
was running, so running the same command again carries on. Settings live in `tpl.config.json` (or
`--config <file>`). `index` and `tune` need a Node heap of about 12 GB on thousands of libraries. The Docker shell sets
it; without Docker, set `NODE_OPTIONS=--max-old-space-size=12288` yourself (`doctor` shows the line for your OS).

The evaluation scripts, the ground-truth files and the tests are not part of this repository.

## Project structure

```
cli.mjs               entry point of the tpl-rn command
tpl.config.json       settings
Dockerfile            the Docker shell (with compose.yaml)
docs/                 background notes, known limitations, Metro config report
scripts/
  hermes-compiler/    hermesc: JavaScript -> Hermes bytecode (Windows and Linux)
  hermes-decomp/      hermes-decomp: Hermes bytecode -> JavaScript (Windows and Linux)
src/
  cli/                options, config, help, and one file or folder per command (commands/)
  pipeline/           the order of the steps: library.mjs for add, app.mjs for detect
  steps/              the steps themselves
    install/          download a library from npm
    bundle/           bundle it with Metro
    hermes/           compile, decompile, split into modules, read the APK
    select/           keep the modules that belong to the library
    normalize/        turn decompiled code into comparable tokens
    fingerprint/      tokens -> fingerprint (names.mjs)
    matching/         index and matchers (assign.mjs, rare.mjs)
  contract/           the data formats the steps share
  truth/              ground-truth tools for expand-truth
  utils/              shared helpers, terminal output, HTML report
```

Created when you use the tool, and not in git:

```
apks/                 your apps (/apks in the Docker shell)
environment/          the React Native project that add bundles with
packages/             libraries downloaded from npm
output/               one folder per library, plus:
  _fingerprints/      library fingerprints
  _index/             the index that detect searches
  _apks/              results and HTML report of each app
  _tune/              tune results
```

## More

- [Background notes](docs/background.md): what Metro and Hermes do to library code
- [Known issues and limitations](docs/limitations.md): what the tool can't do, and how far to trust the scores
- [Metro config report](docs/metro_config_report.md): how often apps change Metro's minifier settings
