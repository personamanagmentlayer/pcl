/**
 * The calculation behind `fn analyze` in ../showcase.pcl — ESM, in-process.
 *
 * The .pcl file carries the signature and nothing else (ADR-026). PCL checks the
 * arguments against it before this runs and the result against it after, so a
 * wrong shape is refused rather than repaired: `riskScore` below must be an
 * Int, and returning "7" would fail the invocation.
 */
interface AnalyzeArguments {
  readonly target: string;
  readonly deep?: boolean;
}

interface Verdict {
  readonly approved: boolean;
  readonly findings: readonly string[];
  readonly riskScore: number;
  readonly severity: 'low' | 'medium' | 'high';
}

export default async function analyze(
  args: AnalyzeArguments
): Promise<Verdict> {
  const findings: string[] = [];
  if (!args.target.startsWith('https://')) {
    findings.push(`${args.target} is not served over TLS`);
  }
  if (args.deep === true && args.target.includes('?token=')) {
    findings.push('a credential travels in the query string');
  }
  const riskScore = Math.min(10, findings.length * 4);
  return {
    approved: findings.length === 0,
    findings,
    riskScore,
    severity: riskScore >= 8 ? 'high' : riskScore >= 4 ? 'medium' : 'low',
  };
}
