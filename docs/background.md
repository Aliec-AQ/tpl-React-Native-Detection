# Background notes

What happens to a library's code on its way from npm into an APK, and the data behind the design of this tool.

## 1. What Metro does to the code

Metro minifies release bundles with Terser. This is not real obfuscation and not plain minification either: it sits in between. With the default settings:

| Aspect                    | Default behavior                                            |
| ------------------------- | ----------------------------------------------------------- |
| Whitespace and formatting | removed                                                     |
| Local variable names      | shortened                                                   |
| Parameter names           | shortened                                                   |
| Function names            | shortened                                                   |
| Unreachable code          | removed when detected                                       |
| Constant expressions      | simplified where possible                                   |
| Simple functions          | may be inlined                                              |
| Object property names     | generally preserved                                         |
| String literals           | preserved                                                   |
| Control flow              | may be simplified, but not systematically flattened         |
| String encryption         | not performed                                               |

**What this means for detection:** the names of variables and functions are unreliable, but property names, string literals and globals survive. The fingerprint is built on these (see [How it works](../README.md#how-it-works)).

## 2. How often do apps change the minifier settings?

We analyzed 51,407 repositories.

- **Metro configuration present:** 17,578 repositories (34%). Metro uses its default configuration when no file exists, so we assume the other 66% also build with the default minifier settings.
- **Settings explicitly customized:** very rare.

| Measure                                                  | Count    | % of repositories | % of config files |
| -------------------------------------------------------- | -------: | ----------------: | ----------------: |
| Config mentions `minifierConfig`                         |       69 |             0.13% |             0.36% |
| ...of which mention `compress`                           |       47 |                 - |                 - |
| ...of which mention `mangle`                             |       35 |                 - |                 - |
| Mangle more than the default configuration               |       31 |             0.06% |             0.16% |
| Use an external minifier                                 |      380 |             0.74% |                 - |
| Use an external obfuscator                               |        7 |             0.01% |                 - |

The most common minifier changes:

| Setting             | Projects |
| ------------------- | -------: |
| `drop_console`      |       36 |
| `mangle` declared   |       33 |
| `keep_fnames: false`|       28 |
| `toplevel: true`    |       13 |
| `drop_debugger`     |        8 |

The most common external minifiers are `esbuild`, `uglify-js` and separate installs of `terser` (the same minifier Metro uses by default).

**What this means for detection:** practically every app is built with default Terser behavior, so fingerprints only need to survive that. Apps with extra mangling or an external obfuscator exist but are a fraction of a percent.

## 3. Hermes compiling and decompiling

React Native compiles the minified JavaScript bundle to Hermes bytecode, which the Hermes engine executes. The pipeline of a release build:

```
JavaScript code -> [Metro bundler] -> JavaScript bundle -> [Hermes compiler] -> Hermes bytecode -> APK
```

Bytecode can be decompiled back to JavaScript, but never to the original code. The result differs in form and has lost names. For example, the same `spread` function from axios:

```js
// as decompiled from the library on its own
fn19.spread = (arg0) => { let closure_0 = arg0; return (arg0) => closure_0.apply(null, arg0); };

// as decompiled from an APK
function spread$1(arg0) { let closure_0 = arg0; return function wrap(arg0) { return closure_0.apply(null, arg0); }; }
```

This is why fingerprints are built from the names each function uses (see [How it works](../README.md#how-it-works)) and not from the decompiled text.

> **Note:** which Hermes compiler an app uses depends on its React Native version. React Native 0.89 (the version this tool builds libraries with) uses, in this order: the compiler set in the project (`hermesCommand`), one built from the Hermes sources if the project builds them, and otherwise the prebuilt compiler from the `hermes-compiler` npm package. This tool compiles libraries with its own `hermesc` (see [Install](../README.md#install-on-linuxmacoswindows)).

## 4. Compiling a single library

To get a fingerprint we put one npm package through the same pipeline as an app:

```
npm package -> [download] -> JavaScript code
            -> [custom entry file that imports the package] -> Metro bundle
            -> [Hermes compiler] -> Hermes bytecode
            -> [Hermes decompiler] -> decompiled JavaScript
```

The decompiled output is noisy, which is why the modules that belong to the library are selected exactly through Metro's module map, and not by guessing.

> **Finding:** Terser's `dead_code` option does not remove unused functions. It only removes unreachable code. For example, `axios` has a `spread` function that the app never calls, and it is still present in the Hermes bytecode.
>
> **Why it helps:** the whole library ends up in the bundle even when the app uses a small part of it, so a fingerprint of the full library can match.
