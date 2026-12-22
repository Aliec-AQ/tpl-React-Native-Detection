# Known issues and limitations

What the current implementation can't do, and how far the measured scores can be trusted. Counts and scores come from our benchmark logs. Explanations we did not check are marked as hypotheses.

- [Detection](#detection)
- [Pipeline and tools](#pipeline-and-tools)
- [Testing method](#testing-method)
- [Possible next steps](#possible-next-steps)

## Detection

**Only libraries in the index can be found.** A library that was never added is not reported, and there is no "unknown library" result. The same goes for versions: the reported version is the closest one in the index.

**Versions are much less reliable than library names.** On the held-out apps the version was right for 243 of 410 libraries (59.3 %). Neighbouring versions often share almost all their code, so several can tie.

**Some libraries are missed almost everywhere.** With the current settings and the two-level ground truth (see [Limits of the method](#limits-of-the-method)), the libraries missed most often in the 46 tuning apps were:

| Library | Apps where it was missed |
| ------- | -----------------------: |
| `memoize-one` | 46 |
| `promise` | 45 |
| `react-is` | 45 |
| `@react-native/js-polyfills` | 43 |
| `nanoid` | 33 |

Hypotheses: very small libraries have too few names to be recognised, and `js-polyfills` is added by Metro as a polyfill and not as a normal module.

**Some libraries are reported wrongly.** The most common false positives in the same run were `@craftzdog/react-native-buffer` and `whatwg-url` (24 apps each), `@react-native-community/async-storage` (19) and several `@react-native-vector-icons/*` packages (up to 17). Hypothesis: these share code with a close relative, such as a fork or an older name of the same package.

**Detection relies on names.** The fingerprint uses property names, strings and globals. An app that renames properties or encrypts strings would be harder to analyse. We did not test this, but such apps look rare (see [Background notes](background.md#2-how-often-do-apps-change-the-minifier-settings)).

**Only JavaScript is analysed.** Native code (Java, Kotlin, C++) is ignored, so a library is only seen through its JavaScript part.

## Pipeline and tools

**Android apps with Hermes bytecode only.** Apps that ship plain JavaScript are rejected. ZIP64 archives and encrypted bundles are not supported.

**Some apps can't be processed.** Of the 1,776 apps in the dataset, 153 could not be scored:

| Reason | Apps |
| ------ | ---: |
| Plain JavaScript instead of Hermes bytecode | 131 |
| hermes-decomp crashed | 8 |
| No React Native bundle found | 7 |
| Timeout | 4 |
| Other or not recorded | 3 |

**Some libraries can't be built.** 200 library versions failed while building the whole-dataset index. Some of them, such as `@types/*` or Prettier plugins, are development packages with nothing to bundle for an app.

**The decompiler loses some modules.** hermes-decomp sometimes leaves a module out of its output. `add` prints a warning and continues without it, so that part of the library is not in the fingerprint.

**Dependencies are not built with a library.** By default, `add` replaces a library's dependencies with empty modules. They can only be detected if they are added on their own.

**Results depend on the compiler version.** All libraries are compiled with one Hermes compiler (bytecode version 98) and one React Native version, while real apps use many. We did not measure how much this costs.

**Large indexes need a lot of memory.** `index` and `tune` need about 12 GB for our index of around 3,000 library versions, and one `tune` setting takes about 20 to 25 minutes on it.

**Docker was only checked on a small sample.** One app and one library gave the same result in Docker as on Windows. The benchmark was not run again in Docker.

## Testing method

### How we test

Each app has a ground truth: the list of libraries it should contain. We compare it with the reported libraries and compute:

- **Precision:** the share of reported libraries that are correct.
- **Recall:** the share of expected libraries that were found.
- **Micro F1:** precision and recall combined, over all apps together. This is the main score.
- **Macro F1:** the average of each app's own F1, so every app counts the same.
- **Version accuracy:** how often the version is also right, for libraries that were found and whose version is in the index.

| Set | Apps | Used for |
| --- | ---: | -------- |
| Tuning | 46 | choosing the method and its parameters |
| Held-out | 29 | one check on apps that were never used for tuning |
| Whole dataset | 1,623 | the same check at a larger scale, with a larger index; includes the other two sets |

### Limits of the method

**The ground truth comes from `package.json`, not from the app itself.** This causes errors in both directions:

- It lists packages that are not in the Android bundle. `react-native-web` and `react-dom` are the two most "missed" libraries in the whole dataset (547 and 529 apps), but they are made for the web. Hypothesis: most of these are errors in the ground truth, not missed libraries.
- It does not list indirect dependencies. `invariant` counted as a false positive in 1,622 of 1,623 apps, although other libraries bring it in.

**Indirect dependencies change the score a lot.** On the whole dataset, micro F1 is 60.5 %, or 77.8 % when indirect dependencies are not counted as errors. The second number is kinder to the tool: it forgives extra libraries but doesn't check whether every indirect dependency was found.

**The expanded ground truth is an estimate.** `expand-truth` adds dependencies from today's npm registry. The app may have been built with other versions, and some added packages may not be in its bundle.

**Only the tuning ground truth was corrected.** For the 46 tuning apps, we removed libraries whose strings were almost absent from the app and added `expo-constants` where it was clearly present. This check uses strings, as the fingerprint does, so it may favour our method. The held-out and whole-dataset ground truths were not corrected.

**Scores on the tuning apps are optimistic**, because the parameters were chosen on those same apps.

**The held-out set is small, and its score is not current.** With 29 apps, a few apps can move the score noticeably. It was measured before dependency rescue was added, and dependency rescue was only measured on the tuning apps.

**The size of the index changes the score.** Every extra library is another chance for a false positive. With the same settings and tuning apps:

| Ground truth | Index | Micro F1 | Precision | Recall | Macro F1 |
| ------------ | ----- | -------: | --------: | -----: | -------: |
| With dependencies, two levels | all libraries | 72.4 % | 86.0 % | 62.5 % | 69.4 % |
| With dependencies, two levels | only libraries in the ground truth | 77.6 % | 96.5 % | 64.9 % | 75.1 % |
| `package.json` only (corrected) | only libraries in the ground truth | 81.2 % | 83.7 % | 78.9 % | 81.9 % |

Scores can only be compared when the apps, the ground truth and the index are the same.

**Libraries that are not in the index are not counted as missed.** They are left out of the score, so the real recall is lower than the reported one. With the two-level ground truth, 2,431 entries were left out and 2,098 were scored.

**The apps may not represent all React Native apps.** They come from open-source repositories, so commercial apps may give different results.

## Possible next steps

1. Measure the held-out set again with the current version.
2. Build the ground truth from what is really in the bundle, for example from source maps of apps we build ourselves.
3. Look into why `memoize-one`, `promise` and `react-is` are missed in almost every app.
4. Test on commercial apps, and on apps built with an obfuscator.
