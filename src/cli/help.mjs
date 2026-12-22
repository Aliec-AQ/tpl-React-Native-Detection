import { STAGES, DETECT_STAGES } from "../utils/constants.mjs";

export function help() {
  console.log(`
tpl-rn: third-party library detection for React Native apps (Hermes)

Commands:
  tpl-rn add <package> [version]
      Build a library: ${STAGES.join(" > ")}.
      The version defaults to the latest; a range works too. The result is in
      <output>/<package>/<version>/library/. A library that is already built is skipped.

  tpl-rn add --bulk <packages.json>
      The same for many libraries at once: downloads run in parallel and Metro starts once.
      The file is a JSON array of "name@version" strings (the version is optional), or an object
      mapping names to a version, a range, null (latest) or a list of versions:
        ["axios@1.8.0", "zustand"]
        { "axios": "1.8.0", "zustand": null, "dayjs": ["1.10.0", "1.11.0"] }
      Failures are listed at the end and the others carry on.

  tpl-rn detect <apk | folder> [more...]
      Find the libraries in an app: ${DETECT_STAGES.join(" > ")}, then match against the index.
      A bare .hbc file works instead of an APK. Several apps, or a folder (every .apk and .hbc directly in it),
      run one after another with the index read once; a failed app does not stop the others, and a summary
      table comes at the end.

  tpl-rn index
      Build the reverse index of every library in the output folder (detect needs it).
      index and tune need a Node heap of about 12 GB on a full output folder. The CLI does not change the
      heap: set NODE_OPTIONS=--max-old-space-size=12288 yourself ("tpl-rn doctor" shows the line for your OS).

  tpl-rn tune
      Score parameters against the ground truth in the config (tune.truth), using the libraries in the
      output folder and the apps already processed by "detect". Prints micro and macro F1 and the best
      parameters as a config snippet.

  tpl-rn doctor
      Check this machine: Node, npm, @babel/parser, the React Native environment, hermesc, hermes-decomp,
      the Node heap (index and tune need about 12 GB), the output folder, the index and
      tune.truth. It only reports what is OK or wrong, with a hint for each problem; it changes nothing.

  tpl-rn expand-truth <truth.json>
      Add the transitive dependencies of every library in a ground-truth file, so it lists the whole
      dependency tree and not only the packages in each app's package.json. Reads the npm registry
      (cached in .cache/registry for 7 days). Follows "dependencies" only, not peer or dev dependencies, and
      leaves out build tooling that never ships in an app (Babel, Metro, jest, CLIs; src/truth/tooling.mjs);
      each range resolves to today's highest matching version, which may be newer than the one in the app.
      Writes <name>.expanded.json and <name>.via.json (which library brought each one in, and what could
      not be followed). The input file is never changed.

Flags (everything else is in the config file):
  --bulk FILE      add: the libraries to build, instead of a package name
  --from STAGE     add, detect: redo this stage and the ones after it
  --html FILE      detect, tune: where to write the HTML report (default: report.html in the app's work folder
                   for detect, <output>/_tune/<time>.html for tune)
  --no-html        detect, tune: don't write the HTML report
  -o, --out FILE   expand-truth: where to write the expanded truth (default: <truth>.expanded.json)
  --depth N|all    expand-truth: levels to follow (1: direct dependencies only; default 2; all: the whole tree)
  --drop A,B       expand-truth: remove these libraries from the truth and the tree (e.g. react-dom,react-native-web)
  --no-expand A,B  expand-truth: keep these libraries but do not follow their dependencies
  --refresh        expand-truth: ignore the registry cache
  --with-tooling   expand-truth: keep build tooling too (Babel, Metro, jest, CLIs)
  --config FILE    config file to use (default: tpl.config.json next to cli.mjs)
  -v, --verbose    show the output of npm, Metro, hermesc and hermes-decomp (or set RNFP_VERBOSE=1)
  -h, --help       this text

Ctrl+C stops cleanly: the stage that was running is deleted and the finished ones are kept, so the same command
carries on. Set NO_COLOR=1 for output without colours.

Config file (tpl.config.json). Missing keys keep their defaults; unknown keys are an error.
Relative paths are resolved from the config file's folder.
  output         work folder
  jobs           normalization workers (null: CPUs - 1, at most 4)
  tools          hermesc, hermesDecomp: path to the executable, or paths keyed by OS
                 ({"win32": ..., "linux": ..., "darwin": ..., "linux-arm64": ...}; OS-arch wins over OS).
                 hermesc with no entry for this OS: environment's hermes-compiler package
  build          reactNativeVersion, deps ("stub": only the package itself is unpacked and its imports become
                 empty modules; "install": npm install with dependencies and peers), withDeps (keep the
                 dependencies' modules too; needs "install"), optimize (hermesc -O), resetCache (Metro),
                 archive (gzip each finished library and delete its work files), downloads (parallel installs),
                 parallel (libraries taken through hbc/decompile/split/fingerprint at once),
                 hermesTimeoutMin (cap on hbc + decompile per library, minutes; null = none)
  fingerprint    id ("names"), params (w, minNames, singles, small). Fingerprints are cached per scheme:
                 changing a parameter means running "tpl-rn add ... --from fingerprint" again and "tpl-rn index"
  matcher        id ("rare" = assign + rare-name rescue, the default; or "assign" alone), params
  index          index file to read and write (null: <output>/_index/<scheme>.json)
  ignore         libraries that are in the index only to compete with look-alikes (react-native, ...);
                 they are left out of detect's list and never counted by tune
  tune           truth ({ "app.apk": ["lib", "lib@1.2.3"] }), grid, search ("staged" or "full"),
                 level ("library" or "version"), top, diagnose, countUnindexed,
                 indexScope ("all", or "truth": index only the libraries the truth names, plus ignore)

Examples:
  tpl-rn add axios 1.8.0
  tpl-rn add --bulk libraries.json
  tpl-rn detect app-release.apk --html report.html
  tpl-rn detect apks/
  tpl-rn expand-truth truth.json --drop react-dom,react-native-web
`);
}
