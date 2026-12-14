# Metro Configuration Report

## Table of Contents
- [Scope](#scope)
- [Projects with a Metro configuration](#projects-with-a-metro-configuration)
- [What the projects update](#what-the-projects-update)
  - [`minifierConfig`](#minifierconfig)
  - [`compress`](#compress)
  - [`mangle`](#mangle)
- [Examples of observed configuration intent](#examples-of-observed-configuration-intent)
- [Projects using each option](#projects-using-each-option)
- [Security and obfuscation recap](#security-and-obfuscation-recap)
- [External minifiers and obfuscators](#external-minifiers-and-obfuscators)
- [TL:DR](#tldr)

## Scope

This report summarizes the Metro configuration analysis for:

- 28,262 JavaScript repositories
- 23,145 TypeScript repositories
- 51,407 repositories in total

The analysis searched Metro configuration files for the minifier-related terms `minifierConfig`, `compress`, and `mangle`.

## Projects with a Metro configuration

| Dataset | Total projects | Projects with a Metro config | Projects without a config | Errors |
|---|---:|---:|---:|---:|
| JavaScript | 28,262 | 6,971 | 21,103 | 188 |
| TypeScript | 23,145 | 10,607 | 12,210 | 328 |
| **Combined** | **51,407** | **17,578** | **33,313** | **516** |

The analysis found **7,568** Metro configuration files in JavaScript repositories and 11,392 in TypeScript repositories, for **18,960** files overall. So **34%** of the analyzed repositories contain a Metro configuration file.

## What the projects update

### `minifierConfig`

Projects customize or extend the Metro/Terser minifier configuration. Observed changes include:

- Preserving or removing function names with `keep_fnames`
- Preserving or removing class names with `keep_classnames`
- Enabling or disabling name mangling
- Configuring output formatting
- Removing comments with `comments: false`
- Disabling beautification with `beautify: false`
- Restricting source-map contents
- Setting ECMAScript compatibility with `ecma`

Some projects extend the default configuration, for example:

```js
...config.transformer?.minifierConfig
```

### `compress`

Projects change code-compression and dead-code-removal behavior. Observed options include:

- `drop_console`: remove console statements
- `drop_debugger`: remove debugger statements
- `pure_funcs`: mark functions such as console methods as removable
- `evaluate`: evaluate constant expressions
- `inline`: inline functions
- `reduce_vars`: optimize variable usage
- `reduce_funcs`: enable or disable function reduction
- `unused`: remove unused code
- `dead_code`: remove unreachable code
- `passes`: run compression multiple times
- `toplevel`: optimize top-level code (drop unused top-level functions and variables)
- `global_defs`: replace definitions such as `__DEV__`
- `collapse_vars`: collapse single-use variables
- `sequences`: combine consecutive statements

### `mangle`

Projects change how variable, function, class, and sometimes property names are shortened or obfuscated. Observed options include:

- `toplevel`: mangle top-level names
- `keep_fnames`: preserve function names
- `keep_classnames`: preserve class names
- `properties`: control property-name mangling
- `reserved`: specify names that must not be mangled
- `module`: enable module-aware mangling
- `mangle: false`: disable mangling

## Examples of observed configuration intent

The extracted configurations show several recurring goals:

1. **Reduce bundle size** by compressing code, removing unused code, and shortening names.
2. **Remove production diagnostics** with `drop_console` and `drop_debugger`.
3. **Preserve runtime compatibility** by keeping function or class names required by reflection, TypeORM, logging, or source maps.
4. **Improve output compactness** by removing comments and disabling beautification.
5. **Control development and production differences** by applying options conditionally, such as enabling console removal only in production.

## Projects using each option

The following counts are based on distinct repository names. A project can use multiple options, so the rows must not be added together. The scan identifies an option when its property name appears in an extracted Metro configuration file; it does not interpret the option value.

| Option | JavaScript projects | TypeScript projects | Combined projects |
|---|---:|---:|---:|
| `minifierConfig` | 5 | 22 | 27 |
| `compress` | 5 | 36 | 41 |
| `mangle` | 9 | 24 | 33 |
| `keep_classnames` | 2 | 11 | 13 |
| `keep_fnames` | 7 | 21 | 28 |
| `reserved` | 1 | 0 | 1 |
| `ecma` | 1 | 6 | 7 |
| `drop_console` | 3 | 33 | 36 |
| `drop_debugger` | 1 | 7 | 8 |
| `pure_funcs` | 1 | 2 | 3 |
| `evaluate` | 0 | 4 | 4 |
| `inline` | 0 | 4 | 4 |
| `reduce_vars` | 0 | 4 | 4 |
| `reduce_funcs` | 1 | 8 | 9 |
| `unused` | 0 | 2 | 2 |
| `toplevel` | 1 | 12 | 13 |
| `global_defs` | 0 | 1 | 1 |
| `collapse_vars` | 0 | 1 | 1 |
| `sequences` | 0 | 1 | 1 |
| `dead_code` | 0 | 3 | 3 |
| `arguments` | 0 | 2 | 2 |
| `passes` | 0 | 5 | 5 |
| `unsafe` | 0 | 2 | 2 |
| `unsafe_comps` | 0 | 2 | 2 |
| `unsafe_math` | 0 | 3 | 3 |
| `unsafe_methods` | 0 | 2 | 2 |
| `comments` | 0 | 7 | 7 |
| `beautify` | 0 | 2 | 2 |
| `ascii_only` | 2 | 10 | 12 |
| `quote_style` | 1 | 8 | 9 |
| `wrap_iife` | 1 | 9 | 10 |
| `sourceMap` | 1 | 9 | 10 |
| `includeSources` | 1 | 9 | 10 |
| `properties` | 0 | 1 | 1 |
| `module` | 1 | 8 | 9 |
| `warnings` | 0 | 3 | 3 |

## Security and obfuscation recap

For this recap, **security hardening** means at least one enabled setting that removes production diagnostics or restricts generated output: `drop_console: true`, `drop_debugger: true`, `pure_funcs`, `global_defs`, or `comments: false`. **Attempted obfuscation** means at least one enabled name-shortening setting: `mangle: true`, an object-valued `mangle` configuration, `toplevel: true`, or explicit `keep_fnames: false`/`keep_classnames: false`.

| Dataset | Projects with hardening | Projects with attempted obfuscation | Projects using both |
|---|---:|---:|---:|
| JavaScript | 2 | 8 | 1 |
| TypeScript | 26 | 23 | 10 |
| **Combined** | **28** | **31** | **11** |

These categories are deduplicated by repository name. They are not additive: a project may appear in both categories. Configurations such as `mangle: false` are counted as mangling-related in the option inventory above, but are excluded from the attempted-obfuscation total here.

The most common individual hardening indicators are `drop_console` in 36 projects and `drop_debugger` in 8 projects. The most common attempted obfuscation indicators are `mangle` declarations in 33 projects, `keep_fnames: false` in 28 projects (already set as false in the default configuration), and `toplevel: true` in 13 projects; these individual counts overlap.

## External minifiers and obfuscators

The package scan found external build tools and minifier integrations in 136 JavaScript repositories and 244 TypeScript repositories. The main minifier-related packages were:

| Package | JavaScript projects | TypeScript projects | Combined projects |
|---|---:|---:|---:|
| `esbuild` | 12 | 109 | 121 |
| `rollup-plugin-terser` | 6 | 27 | 33 |
| `rollup-plugin-uglify` | 20 | 6 | 26 |
| `lightningcss` | 3 | 22 | 25 |
| `uglify-js` | 13 | 10 | 23 |
| `terser-webpack-plugin` | 16 | 6 | 22 |
| `terser` | 3 | 14 | 17 |
| `metro-minify-terser` | 4 | 13 | 17 |
| `@rollup/plugin-terser` | 3 | 12 | 15 |

The explicit obfuscation packages were:

| Package | JavaScript projects | TypeScript projects | Combined projects |
|---|---:|---:|---:|
| `javascript-obfuscator` | 4 | 2 | 6 |
| `react-native-obfuscating-transformer` | 1 | 0 | 1 |

These counts represent repositories containing the package in the extracted dependency data. They are separate from the Metro configuration counts above, and a repository may contain more than one package.

## TL:DR


- 34% of the analyzed repositories (17,578 out of 51,407) contain a Metro configuration file. Because Metro uses the default configuration when no configuration file is present, we can assume the remaining 66% of repositories are still using Metro with the default minifier settings.

- 69 configuration files found, contain the explicit `minifierConfig` term, 47 contain `compress`, and 35 contain `mangle`. So **0.13%** of the analyzed repositories or **0.36%** of the config files contain a Metro configuration that explicitly updates minifier settings.

- The most common minifier-related configuration changes are:

  - `drop_console` in 36 projects
  - `drop_debugger` in 8 projects
  - `mangle` declarations in 33 projects
  - `keep_fnames: false` in 28 projects
  - `toplevel: true` in 13 projects

- 31 projects uses more mangling-related settings than the default configuration, so **0.06%** of the analyzed repositories or **0.16%** of the config files attempt to mangle their code more than the default configuration.

- 380 projects had an external minifier so **0.73%** of the analyzed repositories. With the most common external minifiers being `esbuild`, `uglyfy-js`, and an external implementation of `terser`(the default Metro minifier).
- 7 projects had an external obfuscator so **0.01%** of the analyzed repositories.