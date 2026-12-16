'use strict';

// Test-only paths. Never derive the trust boundary from a supplied fixture,
// the working directory, or an overridden HOME in an isolated profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const workspace = path.resolve(os.userInfo().homedir, 'Workspace');
const repository = path.resolve(__dirname, '..');

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep)
    && !path.isAbsolute(relative);
}

function requireRepository(candidate) {
  assert.ok(candidate === repository && inside(workspace, repository)
    && fs.realpathSync(repository) === repository, 'Native fixture requires its own canonical owned root.');
  return repository;
}

function requireTemporaryDirectory() {
  const temporary = path.join(requireRepository(repository), 'tmp');
  fs.mkdirSync(temporary, { recursive: true });
  assert.ok(fs.realpathSync(temporary) === temporary, 'Fixture storage must stay in the checkout.');
  return temporary;
}

function requireElectron(executable, electronPackage) {
  requireRepository(repository);
  // Local checkouts can share an installed Electron distribution in a sibling checkout.
  const distribution = fs.realpathSync(path.join(electronPackage, 'dist'));
  assert.ok(inside(workspace, distribution) && inside(distribution, executable)
    && fs.realpathSync(executable) === executable, 'Use the existing workspace Electron installation.');
}

function requireMediaTool(executable) {
  requireRepository(repository);
  const tools = path.join(repository, 'build', 'media-tools');
  assert.ok(inside(tools, executable) && fs.realpathSync(executable) === executable,
    'Use the media tools built for this checkout.');
}

module.exports = { requireRepository, requireTemporaryDirectory, requireElectron, requireMediaTool };
