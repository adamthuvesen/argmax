#!/usr/bin/env node
// Runs the iPhone app's XCTest suite on a simulator. The pre-push gate and CI call this
// same script, so a test cannot pass in one lane and go unrun in the other.
//
//   npm run test:ios
//   npm run test:ios -- --only ParityTableTests
//
// The suite runs on its own simulator, "Argmax Test Lane", so a run cannot
// replace an app someone is looking at on another one. UI tests and
// NativePerformanceTests stay out: see docs/ios-performance.md.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PROJECT_DIR = resolve(ROOT, "ios/Argmax");
const CACHE_DIR = resolve(ROOT, "node_modules/.cache/ios-tests");
const DERIVED_DATA = resolve(CACHE_DIR, "DerivedData");
const LOG_PATH = resolve(CACHE_DIR, "last-run.log");
const PRODUCTS = resolve(DERIVED_DATA, "Build/Products");
const SIMULATOR_NAME = "Argmax Test Lane";
const BUNDLE_ID = "com.argmax.remote";
const TEST_TARGET = "ArgmaxTests";
const SKIPPED_CLASS = "NativePerformanceTests";
// Xcode's `simctl` is a shim that runs `xcodebuild -runFirstLaunch` when the
// system's CoreSimulator is older than Xcode expects. That installer waits for
// an administrator, so the shim hangs. The binary it wraps answers either way.
const CORE_SIMCTL =
  "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl";

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : null;
if (onlyIndex >= 0 && !only) fail("--only needs a test class, or Class/testMethod");

if (process.platform !== "darwin") fail("the iOS suite needs macOS and Xcode");

function capture(command, commandArgs, options = {}) {
  const run = spawnSync(command, commandArgs, { encoding: "utf8", ...options });
  if (run.error) fail(`${command}: ${run.error.message}`);
  return run;
}

function simctl(...commandArgs) {
  const [command, prefix] = existsSync(CORE_SIMCTL) ? [CORE_SIMCTL, []] : ["xcrun", ["simctl"]];
  const run = capture(command, [...prefix, ...commandArgs], { timeout: 180_000 });
  if (run.status !== 0)
    fail(`simctl ${commandArgs.join(" ")}: ${run.stderr.trim() || `exit ${run.status}`}`);
  return run.stdout;
}

function testSimulator() {
  const { devices } = JSON.parse(simctl("list", "-j", "devices", "available"));
  for (const list of Object.values(devices)) {
    const existing = list.find((device) => device.name === SIMULATOR_NAME);
    if (existing) return existing;
  }
  // Not a fixed model: a runtime supports only some device types, and the
  // list changes with every Xcode.
  const runtimes = JSON.parse(simctl("list", "-j", "runtimes")).runtimes.filter(
    (runtime) => runtime.platform === "iOS" && runtime.isAvailable,
  );
  const runtime = runtimes.at(-1);
  if (!runtime)
    fail("no iOS simulator runtime is installed. Install one in Xcode > Settings > Components");
  const iPhones = runtime.supportedDeviceTypes.filter((type) => /iPhone/.test(type.name));
  const deviceType = iPhones.find((type) => /Pro$/.test(type.name)) ?? iPhones[0];
  if (!deviceType) fail(`${runtime.name} supports no iPhone device type`);
  const udid = simctl("create", SIMULATOR_NAME, deviceType.identifier, runtime.identifier).trim();
  return { udid, name: SIMULATOR_NAME, state: "Shutdown" };
}

// Writes straight to the log rather than through a pipe, so the exit code is
// the tool's own.
function runLogged(command, commandArgs, options = {}) {
  const log = openSync(LOG_PATH, "a");
  const run = spawnSync(command, commandArgs, { stdio: ["ignore", log, log], ...options });
  closeSync(log);
  if (run.error) fail(`${command}: ${run.error.message}`);
  return run.status ?? 1;
}

function reportFailure(message) {
  const lines = readFileSync(LOG_PATH, "utf8").trimEnd().split("\n");
  console.error(lines.slice(-60).join("\n"));
  console.error(`\nerror: ${message}. Full log: ${LOG_PATH}`);
  process.exit(1);
}

function testClasses() {
  // Injection needs explicit classes to exclude the performance suite. A file
  // can define several cases (e.g. ReviewTests.swift) or none.
  const tests = resolve(PROJECT_DIR, "Tests");
  const classes = readdirSync(tests, { recursive: true })
    .filter((file) => file.endsWith(".swift"))
    .flatMap((file) => {
      const source = readFileSync(resolve(tests, file), "utf8");
      return Array.from(
        source.matchAll(/^\s*(?:final\s+)?class\s+(\w+)\s*:\s*XCTestCase\b/gm),
        (match) => match[1],
      );
    })
    .filter((name) => name !== SKIPPED_CLASS);
  if (!classes.length) fail("no XCTest classes discovered");
  return classes;
}

function coreSimulatorIsCurrent() {
  return capture("xcodebuild", ["-checkFirstLaunchStatus"], { timeout: 60_000 }).status === 0;
}

function runThroughXcodebuild(udid) {
  const filter = only
    ? [`-only-testing:${TEST_TARGET}/${only}`]
    : [`-only-testing:${TEST_TARGET}`, `-skip-testing:${TEST_TARGET}/${SKIPPED_CLASS}`];
  const xctestrun = readdirSync(PRODUCTS).find((file) => file.endsWith(".xctestrun"));
  if (!xctestrun) reportFailure("the build wrote no .xctestrun");
  const attempt = () =>
    runLogged("xcodebuild", [
      "test-without-building",
      "-xctestrun",
      resolve(PRODUCTS, xctestrun),
      "-destination",
      `platform=iOS Simulator,id=${udid}`,
      "-parallel-testing-enabled",
      "NO",
      ...filter,
    ]);
  let status = attempt();
  // A launch flake of the simulator, not a test result. Seen on this suite.
  if (status !== 0) {
    const log = readFileSync(LOG_PATH, "utf8");
    if (log.includes("failed preflight checks") && !/^Test Case /m.test(log)) {
      console.warn("Simulator preflight failed before any tests started. Retrying launch once.");
      status = attempt();
    }
  }
  return status;
}

// xcodebuild refuses every simulator while CoreSimulator is out of date, which
// needs an administrator to fix. Loading the test bundle into the app directly
// still gives a machine in that state a real result, so a push from it is not
// stuck or untested. CI never takes this path.
function runThroughInjection(device) {
  console.warn(
    "warning: CoreSimulator is out of date, so xcodebuild sees no simulator. Fix: sudo xcodebuild -runFirstLaunch",
  );
  console.warn("warning: running the suite by injecting the test bundle into the app");
  const bootedHere = device.state !== "Booted";
  if (bootedHere) {
    simctl("boot", device.udid);
    simctl("bootstatus", device.udid, "-b");
  }
  try {
    const app = resolve(PRODUCTS, "Debug-iphonesimulator/Argmax.app");
    simctl("install", device.udid, app);
    const container = simctl("get_app_container", device.udid, BUNDLE_ID, "app").trim();
    const developer = capture("xcode-select", ["-p"]).stdout.trim();
    const platform = `${developer}/Platforms/iPhoneSimulator.platform/Developer`;
    const environment = {
      ...process.env,
      SIMCTL_CHILD_DYLD_INSERT_LIBRARIES: `${platform}/usr/lib/libXCTestBundleInject.dylib`,
      SIMCTL_CHILD_DYLD_FRAMEWORK_PATH: `${platform}/Library/Frameworks:${platform}/Library/PrivateFrameworks`,
      SIMCTL_CHILD_DYLD_LIBRARY_PATH: `${platform}/usr/lib`,
      SIMCTL_CHILD_XCInjectBundleInto: `${container}/Argmax`,
      SIMCTL_CHILD_XCTestBundlePath: `${container}/PlugIns/${TEST_TARGET}.xctest`,
    };
    const selection = (only ? [only] : testClasses())
      .map((name) => `${TEST_TARGET}.${name}`)
      .join(",");
    const [command, prefix] = existsSync(CORE_SIMCTL) ? [CORE_SIMCTL, []] : ["xcrun", ["simctl"]];
    const status = runLogged(
      command,
      [
        ...prefix,
        "launch",
        "--console-pty",
        "--terminate-running-process",
        device.udid,
        BUNDLE_ID,
        "-XCTest",
        selection,
      ],
      { env: environment, timeout: 600_000 },
    );
    if (status !== 0) return status;
    const log = readFileSync(LOG_PATH, "utf8");
    // The launch exits 0 whatever the tests did, and a crash prints no verdict.
    const verdict =
      /Test Suite '[^']+' (passed|failed) at [^\n]*\n\s*Executed \d+ tests?, with \d+ failures?[^\n]*\n[^\n]*$/m;
    if (!verdict.test(log.trimEnd().split("\n").slice(-6).join("\n"))) return 1;
    return /^Test Case .* failed \(/m.test(log) ? 1 : 0;
  } finally {
    if (bootedHere) simctl("shutdown", device.udid);
  }
}

function summarize() {
  const log = readFileSync(LOG_PATH, "utf8");
  const executed = [...log.matchAll(/Executed (\d+) tests?, with (\d+) failures?/g)].at(-1);
  const failures = [...log.matchAll(/^Test Case '-\[\S+ (\S+)\]' failed/gm)].map(
    (match) => match[1],
  );
  // XCTest's own "File.swift:12: error: -[Class test] : message" lines. Without
  // them a CI log named the failing test but not what it was waiting for.
  const assertions = [
    ...new Set([...log.matchAll(/^.*\.swift:\d+: error: .*$/gm)].map((match) => match[0])),
  ];
  const suite = [
    ...log.matchAll(/Executed \d+ tests?, with .*? in [\d.]+ \(([\d.]+)\) seconds/g),
  ].at(-1);
  return {
    tests: executed?.[1] ?? "?",
    failed: executed?.[2] ?? "?",
    failures,
    assertions,
    suiteSeconds: suite?.[1] ?? "?",
  };
}

// Timing only. Diagnostic formats vary by Xcode, so never use these logs to
// decide whether the build or suite passed. Print durations, not app output.
function reportTimings(log, testStarted, finished) {
  const seconds = (ms) => (ms / 1000).toFixed(1);
  const remarks = [
    ...log.matchAll(/^note: Replay cache (hit|miss) \(in target .* from project '([^']+)'/gm),
  ];
  const packages = remarks.filter((match) => match[2] !== "Argmax");
  const hits = (matches) => matches.filter((match) => match[1] === "hit").length;
  const fetches = log.match(/^Fetching from .+$/gm) ?? [];
  const cached = fetches.filter((line) => line.endsWith("(cached)")).length;
  console.log(
    `iOS compiler cache: ${hits(remarks)}/${remarks.length} hits (${hits(packages)}/${packages.length} package hits), ${cached}/${fetches.length} package fetches marked cached`,
  );
  // Task durations overlap. Report task totals separately from elapsed time.
  const tasks = log.match(
    /^(?:SwiftCompile|Ld|CompileAssetCatalogVariant|SwiftDriver) \(.+?\) \| [\d.]+ seconds$/gm,
  );
  if (tasks) console.log("iOS build tasks: " + tasks.join(", "));
  const slices = new Set([...log.matchAll(/^Ld .+ normal (\S+)/gm)].map((match) => match[1]));
  if (slices.size) console.log("iOS linked architectures: " + [...slices].sort().join(", "));
  const suite = log.match(/^Test Suite '.+' started at (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d+)/m);
  const end = log.matchAll(
    /^Test Suite '.+' (?:passed|failed) at (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d+)/gm,
  );
  const last = [...end].at(-1);
  if (!suite || !last) return;
  const first = Date.parse(`${suite[1]}T${suite[2]}`);
  const done = Date.parse(`${last[1]}T${last[2]}`);
  console.log(
    `iOS first suite after ${seconds(first - testStarted)}s, teardown ${seconds(finished - done)}s`,
  );

  const result = log.match(
    /Test session results, code coverage, and logs:\s+([^\n]+\.xcresult)/,
  )?.[1];
  if (!result) return;
  const output = mkdtempSync(resolve(CACHE_DIR, "diagnostics-"));
  try {
    const info = spawnSync(
      "xcrun",
      ["xcresulttool", "export", "diagnostics", "--path", result, "--output-path", output],
      { timeout: 15000, stdio: "ignore" },
    );
    if (info.status !== 0) return;
    const session = readdirSync(output, { recursive: true }).find((file) =>
      file.includes("/Session-ArgmaxTests-"),
    );
    if (!session) return;
    const lines = readFileSync(resolve(output, session), "utf8").split("\n");
    function at(label) {
      const line = lines.find((l) => l.includes(label) && l.includes(" xcodebuild["));
      return Date.parse(`${suite[1]}T${line?.slice(0, 12)}`);
    }
    const install = at("Installing app at path:");
    const installed = at("Installed app at path:");
    const launched = at("Launched app with identifier:");
    if (
      testStarted <= install &&
      install <= installed &&
      installed <= launched &&
      launched <= first
    ) {
      console.log(
        `iOS pre-install ${seconds(install - testStarted)}s, install ${seconds(installed - install)}s, launch ${seconds(launched - installed)}s, app readiness ${seconds(first - launched)}s`,
      );
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

const useCompilerCache = process.env.ARGMAX_IOS_COMPILER_CACHE === "1";
const started = Date.now();
mkdirSync(CACHE_DIR, { recursive: true });
rmSync(LOG_PATH, { force: true });

if (capture("which", ["xcodegen"]).status !== 0)
  fail("xcodegen is not installed. Run: brew install xcodegen");
if (runLogged("xcodegen", [], { cwd: PROJECT_DIR }) !== 0) reportFailure("xcodegen failed");

const device = testSimulator();
// On a fresh hosted runner the dedicated device can start while Xcode
// replays compiler outputs. A cold build competes with boot for CPU.
// test-without-building still owns simulator readiness and launch.
if (
  useCompilerCache &&
  process.env.ARGMAX_IOS_WARM_BUILD === "true" &&
  device.state === "Shutdown" &&
  coreSimulatorIsCurrent()
) {
  const request = Date.now();
  simctl("boot", device.udid);
  console.log("iOS simulator boot requested before build in %dms", Date.now() - request);
}
const buildStarted = Date.now();
const buildStatus = runLogged(
  "xcodebuild",
  [
    "build-for-testing",
    "-project",
    "Argmax.xcodeproj",
    "-scheme",
    "Argmax",
    "-destination",
    "generic/platform=iOS Simulator",
    "-derivedDataPath",
    DERIVED_DATA,
    // A simulator needs no signature, and CI has no team to sign with.
    "CODE_SIGNING_ALLOWED=NO",
    ...(useCompilerCache
      ? [
          "-showBuildTimingSummary",
          "COMPILATION_CACHE_ENABLE_CACHING=YES",
          "COMPILATION_CACHE_ENABLE_DIAGNOSTIC_REMARKS=YES",
          `COMPILATION_CACHE_CAS_PATH=${resolve(CACHE_DIR, "CompilerCache")}`,
        ]
      : []),
  ],
  { cwd: PROJECT_DIR },
);
if (buildStatus !== 0) reportFailure("the test build failed");
const builtAt = Date.now();

const useXcodebuild = coreSimulatorIsCurrent();
const testStarted = Date.now();
const status = useXcodebuild ? runThroughXcodebuild(device.udid) : runThroughInjection(device);
const { tests, failed, failures, assertions, suiteSeconds } = summarize();
const seconds = (milliseconds) => (milliseconds / 1000).toFixed(0);
const finished = Date.now();
if (useCompilerCache) {
  try {
    reportTimings(readFileSync(LOG_PATH, "utf8"), testStarted, finished);
  } catch {
    console.warn("iOS timing diagnostics unavailable");
  }
}
const timing = `build ${seconds(builtAt - started)}s, tests ${seconds(finished - builtAt)}s`;
console.log(
  `iOS phases: setup ${seconds(buildStarted - started)}s, build-for-testing ${seconds(builtAt - buildStarted)}s, ` +
    `simulator check ${seconds(testStarted - builtAt)}s, ${useXcodebuild ? "test-without-building" : "injection"} ${seconds(finished - testStarted)}s (XCTest ${suiteSeconds}s)`,
);
if (status === 0 && (tests === "?" || tests === "0")) reportFailure("no completed XCTest cases");
if (status !== 0 || Number(failed) > 0 || failures.length) {
  for (const name of failures) console.error(`failed: ${name}`);
  for (const line of assertions) console.error(line);
  reportFailure(
    `${failures.length} of ${tests} iOS tests failed, ${failed} assertions (${timing})`,
  );
}
console.log(`iOS tests: ${tests} passed (${timing})`);
