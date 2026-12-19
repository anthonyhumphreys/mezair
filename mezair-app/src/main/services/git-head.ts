import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Only a missing local branch is unborn. Broken refs and Git errors must still surface. */
export async function checkoutHead(repoPath: string): Promise<string | null> {
  const execFileAsync = promisify(execFile);
  const options = { cwd: repoPath, timeout: 5_000, encoding: 'utf8' as const };
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      options,
    );
    return stdout.trim();
  } catch (error) {
    if ((error as { code?: number }).code !== 1) throw error;
    const { stdout } = await execFileAsync('git', ['symbolic-ref', 'HEAD'], options);
    const ref = stdout.trim();
    if (!ref.startsWith('refs/heads/')) throw error;
    try {
      await execFileAsync('git', ['show-ref', '--quiet', '--verify', ref], options);
    } catch (missing) {
      if ((missing as { code?: number }).code === 1) return null;
      throw missing;
    }
    throw error;
  }
}
