/* Tiny test runner shared by the test files: test(name, fn) then run(). */
const results = [];
function test(name, fn) { results.push({ name, fn }); }
async function run() {
  let failed = 0;
  for (const t of results) {
    try { await t.fn(); console.log('  ok   ' + t.name); }
    catch (e) { failed++; console.log('  FAIL ' + t.name + '\n       ' + (e && e.stack || e).toString().split('\n').slice(0, 4).join('\n       ')); }
  }
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
module.exports = { test, run };
