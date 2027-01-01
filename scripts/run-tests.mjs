/**
 * Runs ALL test halves and reports both, even when the first fails.
 * The old `a && b` npm script meant the TypeScript half never ran whenever
 * a scripts/*.test.mjs test failed, hiding its results entirely.
 */
import { spawnSync } from "node:child_process";

const halves = [
  ["scripts tests", ["--test", "scripts/**/*.test.mjs"]],
  ["game tests", ["--experimental-strip-types", "--test", "tests/ri/ri-radial-save.test.mjs", "tests/ri/ri-dec28.test.mjs", "tests/ri/ri-dec28-third.test.mjs", "tests/ri/ri-dec28-fourth.test.mjs", "tests/ri/ri-dec28-fifth.test.mjs", "tests/ri/ri-dec28-sixth.test.mjs", "tests/ri/ri-dec29-seventh.test.mjs", "tests/ri/ri-dec29-eighth.test.mjs", "tests/ri/ri-dec29-ninth.test.mjs", "tests/ri/ri-dec29-tenth.test.mjs", "tests/ri/ri-dec29-eleventh.test.mjs", "tests/ri/ri-dec29-twelfth.test.mjs", "tests/ri/ri-dec30-thirteenth.test.mjs", "tests/ri/ri-dec30-fourteenth.test.mjs", "tests/ri/ri-dec30-fifteenth.test.mjs", "tests/ri/ri-dec30-bundled-decoder.test.mjs", "tests/ri/ri-dec30-sixteenth.test.mjs", "tests/ri/ri-dec30-seventeenth.test.mjs", "tests/ri/ri-dec30-eighteenth.test.mjs", "tests/ri/ri-dec30-nineteenth.test.mjs", "tests/ri/ri-dec31-twentieth.test.mjs", "tests/ri/ri-dec31-twentyfirst.test.mjs", "tests/ri/ri-dec31-twentysecond.test.mjs", "tests/ri/ri-dec31-twentythird.test.mjs", "tests/ri/ri-dec31-twentyfourth.test.mjs", "tests/ri/ri-dec31-twentyfifth.test.mjs", "tests/ri/ri-jan01-twentysixth.test.mjs"]],
  [
    "src tests",
    [
      "--experimental-strip-types",
      "--test",
      "src/lib/app-data/app-data.test.ts",
      "src/lib/app-data/readiness-schedule.test.ts",
      "src/lib/auth/gate-identity.test.ts",
      "src/lib/auth/sign-in-gate.test.ts",
    ],
  ],
];

let failed = 0;
for (const [name, args] of halves) {
  console.log(`\n=== ${name} ===`);
  const run = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (run.status !== 0) {
    failed += 1;
    console.error(`=== ${name}: FAILED (exit ${run.status ?? "signal"}) ===`);
  } else {
    console.log(`=== ${name}: passed ===`);
  }
}
process.exit(failed ? 1 : 0);
