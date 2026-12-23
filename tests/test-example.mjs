#!/usr/bin/env node
/**
 * Quick PCL Demo - Testing if PCL works
 */

import * as PCL from '../dist/index.js';

console.log('═══════════════════════════════════════════════════════════════');
console.log('PCL - Persona Control Language - Quick Test');
console.log(
  '═══════════════════════════════════════════════════════════════\n'
);

let allPassed = true;

// Test 1: Tokenization
console.log('📝 Test 1: Tokenization');
const code1 = 'persona SEC { intent: "Security analysis" }';
const tokens = PCL.tokenize(code1);
console.log(`   Input: ${code1}`);
console.log(`   Result: ${tokens.ok ? '✓ SUCCESS' : '✗ FAILED'}`);
if (tokens.ok) {
  console.log(`   Tokens: ${tokens.value.length} tokens generated`);
} else {
  allPassed = false;
}
console.log();

// Test 2: Basic Parsing
console.log('🔍 Test 2: Parsing a Persona');
const code2 = `
persona SEC {
  intent: "Identify security vulnerabilities"
  skills {
    "OWASP Top 10"
    "Threat modeling"
  }
}
`;
// `PCL.parse` answers `ok: true` even when the source has errors — they sit
// in `value.errors` instead of flipping `ok` — so `ast.ok` alone is never
// enough; `value.errors` must be checked too.
const ast = PCL.parse(code2);
const ast2Ok = ast.ok && ast.value.errors.length === 0;
console.log(`   Result: ${ast2Ok ? '✓ SUCCESS' : '✗ FAILED'}`);
if (ast2Ok) {
  const persona = ast.value.program.statements[0];
  console.log(`   Persona ID: ${persona.id.name}`);
  console.log(`   AST Kind: ${persona.kind}`);
} else {
  allPassed = false;
}
console.log();

// Test 3: Team Parsing
console.log('👥 Test 3: Parsing a Team');
const code3 = `
team SecurityReview {
  members: [SEC, AUDIT, ARCHI]
  primary: SEC
  quorum: 2/3
}
`;
const teamAst = PCL.parse(code3);
const teamOk = teamAst.ok && teamAst.value.errors.length === 0;
console.log(`   Result: ${teamOk ? '✓ SUCCESS' : '✗ FAILED'}`);
if (teamOk) {
  const team = teamAst.value.program.statements[0];
  console.log(`   Team Name: ${team.id.name}`);
  console.log(`   AST Kind: ${team.kind}`);
} else {
  allPassed = false;
}
console.log();

// Test 4: Workflow Parsing
console.log('⚙️  Test 4: Parsing a Workflow');
const code4 = `
workflow CodeReview {
  steps: ARCHI -> SEC -> CRITIC
  timeout: 60s
  retry: 3
}
`;
const workflowAst = PCL.parse(code4);
const workflowOk = workflowAst.ok && workflowAst.value.errors.length === 0;
console.log(`   Result: ${workflowOk ? '✓ SUCCESS' : '✗ FAILED'}`);
if (workflowOk) {
  const workflow = workflowAst.value.program.statements[0];
  console.log(`   Workflow Name: ${workflow.id.name}`);
  console.log(`   AST Kind: ${workflow.kind}`);
} else {
  allPassed = false;
}
console.log();

// Test 5: Error Handling — the expected outcome is a refusal, so this test
// fails when the parser accepts the invalid source instead.
//
// `PCL.parse` reports a malformed source through `value.errors`, not
// through `ok`: it answers `ok: true` regardless, so checking `.ok` here
// always read "parsed (unexpected)" as success and let a parser regression
// that started silently accepting invalid syntax go unnoticed.
console.log('⚠️  Test 5: Error Handling');
const invalidCode = 'persona INVALID @ syntax error';
const errorResult = PCL.parse(invalidCode);
const errorsFound = errorResult.ok ? errorResult.value.errors : errorResult.error;
const wasRefused = errorsFound.length > 0;
console.log(
  `   Result: ${wasRefused ? '✓ Error detected (expected)' : '✗ Parsed (unexpected)'}`
);
if (wasRefused) {
  console.log(`   Errors found: ${errorsFound.length}`);
  console.log(`   First error: ${errorsFound[0].message}`);
} else {
  allPassed = false;
}
console.log();

// Summary
console.log('═══════════════════════════════════════════════════════════════');
console.log(
  allPassed
    ? 'Summary: PCL Core Features Working ✓'
    : 'Summary: PCL Core Features — one or more checks FAILED ✗'
);
console.log('  • Lexer: Tokenization works');
console.log('  • Parser: Persona, Team, Workflow parsing works');
console.log('  • Error Handling: Error detection and reporting works');
console.log(
  '  • Note: Some TypeScript build warnings exist but do not affect runtime'
);
console.log('═══════════════════════════════════════════════════════════════');

// Every check above printed its own pass/fail and never affected the exit
// code: a regression in any of the five would still exit 0.
process.exit(allPassed ? 0 : 1);
