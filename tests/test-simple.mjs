import { parse } from '../dist/index.js';

console.log('Testing simple persona...\n');

const simpleSource = `persona SEC {
  intent: "Security"
}`;

console.log('Source:', simpleSource);
console.log('\nParsing...');

const result = parse(simpleSource);

console.log('Result:', result.ok ? '✓ SUCCESS' : '✗ FAILED');

if (result.ok) {
  console.log('Statements:', result.value.program.statements.length);
  console.log('First statement:', result.value.program.statements[0].kind);
} else {
  console.log('Errors:', result.error.length);
  result.error.forEach(err => console.log('  -', err.message));
}

// Printing "✗ FAILED" was the only sign of failure: the process always
// exited 0, so a CI step that ran this script could not detect a parser
// regression.
process.exit(result.ok ? 0 : 1);
