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

  tpl-rn detect <apk>
      Find the libraries in an app: ${DETECT_STAGES.join(" > ")}, then match against the index.
      A bare .hbc file works instead of an APK.

  tpl-rn index
      Build the reverse index of every library in the output folder (detect needs it).

  tpl-rn tune
      Score parameters against the ground truth in the config (tune.truth), using the libraries in the
      output folder and the apps already processed by "detect". Prints micro and macro F1 and the best
      parameters as a config snippet.

Flags (everything else is in the config file):
  --bulk FILE      add: the libraries to build, instead of a package name
  --from STAGE     add, detect: redo this stage and the ones after it
  --config FILE    config file to use (default: tpl.config.json next to cli.mjs)
  -v, --verbose    show the output of npm, Metro, hermesc and hermes-decomp (or set RNFP_VERBOSE=1)
  -h, --help       this text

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
                 level ("library" or "version"), top, diagnose, countUnindexed

Examples:
  tpl-rn add axios 1.8.0
  tpl-rn add --bulk libraries.json
  tpl-rn detect app-release.apk
`);
}
