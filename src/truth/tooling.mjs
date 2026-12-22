// Packages that are build, test or command-line tooling: they sit in a library's npm dependencies but are not
// bundled into a release app. expand-truth neither adds them nor follows their dependencies (unless --with-tooling).
// A list, not a rule: extend it when a .via.json file shows a tool that slipped through.

const TOOLING = [
  // Babel and its presets/plugins (the runtime helpers are bundled, so @babel/runtime stays)
  /^@babel\/(?!runtime$|runtime-corejs\d$)/, /^babel-(plugin|preset|jest|core|loader)/, /^@react-native\/babel-/,
  // Metro (metro-runtime is bundled, so it stays)
  /^metro$/, /^metro-(?!runtime$)/, /^@expo\/metro-config$/, /^@react-native\/metro-config$/,
  // tests, types, linters, compilers
  /^jest/, /^@jest\//, /^@types\//, /^eslint/, /^@eslint\//, /^@typescript-eslint\//, /^typescript$/, /^prettier/,
  /^flow-bin$/, /^hermes-(parser|estree|eslint)/, /^@react-native\/(eslint|typescript)-config$/,
  // React Native and Expo command-line, codegen, native build and dev-server packages
  /^@react-native-community\/cli/, /^@react-native\/(community-cli-plugin|codegen|gradle-plugin|dev-middleware|debugger-frontend|babel-plugin-codegen)$/,
  /^@expo\/(cli|config|config-plugins|config-types|prebuild-config|webpack-config|fingerprint|image-utils|json-file|plist|package-manager|osascript|spawn-async|xcpretty|devcert|env|code-signing-certificates|server|ws-tunnel|sdk-runtime-versions|schema-utils)$/,
  /^expo-modules-autolinking$/, /^babel-preset-expo$/, /^react-devtools-core$/, /^react-refresh$/,
  // webpack and other bundlers
  /^webpack/, /^@webpack-cli\//, /^@pmmmwh\//, /^esbuild/, /^rollup/,
  // CSS build step (NativeWind / Tailwind compile classes at build time)
  /^tailwindcss$/, /^postcss/, /^autoprefixer$/, /^sucrase$/, /^jiti$/, /^lilconfig$/,
  // file watching and globbing
  /^(chokidar|fast-glob|micromatch|anymatch|readdirp|picomatch|fsevents)$/,
  // Node-only command-line helpers
  /^(yargs|yargs-parser|commander|chalk|ora|inquirer|prompts|glob|ws|open|execa|cross-spawn|node-fetch|fs-extra|rimraf|mkdirp)$/
];

export const isTooling = (name) => TOOLING.some((pattern) => pattern.test(name));
