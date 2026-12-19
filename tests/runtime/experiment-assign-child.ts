// Child process of experiment.test.ts: prints the SHA-256 of the arms 10 000
// callers are assigned to, computed in a process of its own.
import { createHash } from 'node:crypto';
import { parse } from '../../src/parser';
import { readExperiment } from '../../src/compose/experiment';
import { assignArm } from '../../src/runtime/experiment';
import type * as AST from '../../src/ast';

const source = process.argv[2]!;
const parsed = parse(source);
if (!parsed.ok) throw new Error('parse');
const decl = parsed.value.program.statements.find(
  (s): s is AST.ExperimentDeclaration => s.kind === 'ExperimentDeclaration'
)!;
const plan = readExperiment(decl).plan!;
const arms = Array.from(
  { length: 10_000 },
  (_, i) => assignArm(plan, `caller-${i}`).arm
);
process.stdout.write(createHash('sha256').update(arms.join(',')).digest('hex'));
