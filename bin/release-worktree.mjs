import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EXPECTED_BRANCH = 'main';
const EXPECTED_DIRECTORY = 'Theatrum-Ex-Machina';
const EXPECTED_ORIGIN = 'https://github.com/sebiimaks/Theatrum-Ex-Machina.git';

function readGit(args, optional = false) {
  try {
    return execFileSync('git', args, {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (optional && error?.status === 1) {
      return '';
    }
    const detail = error?.stderr?.toString().trim() || error?.message || String(error);
    throw new Error(`Unable to run git ${args.join(' ')}: ${detail}`);
  }
}

function realPath(filePath) {
  return fs.realpathSync(path.resolve(filePath));
}

export function checkReleaseWorktree({ git = readGit, directory = process.cwd(), expectedHead } = {}) {
  const failures = [];
  const repositoryRoot = realPath(git(['rev-parse', '--show-toplevel']));
  const currentDirectory = realPath(directory);
  const branch = git(['branch', '--show-current']);
  const head = git(['rev-parse', 'HEAD']);
  const origin = git(['remote', 'get-url', '--all', 'origin']);
  const pushOrigin = git(['remote', 'get-url', '--push', '--all', 'origin']);
  // Without this extension, Git treats --worktree as --local in every checkout.
  const perWorktree = git(['config', '--local', '--bool', '--get-all', 'extensions.worktreeConfig'], true);
  const releaseWorktree = git(['config', '--worktree', '--get-all', 'vha.releaseWorktree'], true);
  const status = git(['status', '--porcelain=v1', '--untracked-files=all']);

  if (currentDirectory !== repositoryRoot) {
    failures.push('Run the release command from the repository root.');
  }
  if (path.basename(repositoryRoot) !== EXPECTED_DIRECTORY) {
    failures.push(`Expected the canonical production directory '${EXPECTED_DIRECTORY}', found '${path.basename(repositoryRoot)}'.`);
  }
  if (branch !== EXPECTED_BRANCH) {
    failures.push(`Expected branch '${EXPECTED_BRANCH}', found '${branch || 'detached HEAD'}'.`);
  }
  if (!head) {
    failures.push('The worktree does not have an attached commit.');
  } else if (expectedHead !== undefined && head !== expectedHead) {
    failures.push('The release commit changed during preparation. Restart packaging from a clean checkout.');
  }
  if (origin !== EXPECTED_ORIGIN || pushOrigin !== EXPECTED_ORIGIN) {
    failures.push(`Origin must fetch and push exclusively to '${EXPECTED_ORIGIN}'.`);
  }
  if (perWorktree !== 'true' || releaseWorktree !== 'true') {
    failures.push('This worktree is not designated for production releases (vha.releaseWorktree=true).');
  }
  if (status) {
    failures.push('The production worktree is not clean. Commit or intentionally exclude every change before packaging.');
  }
  return { failures, repositoryRoot, branch, head, origin };
}
