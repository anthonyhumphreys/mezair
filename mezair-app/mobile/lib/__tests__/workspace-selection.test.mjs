import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsWorkspaceSelection } from '../workspace-selection.ts';

test('going back to the loaded workspace cancels a switch that is still loading', () => {
  assert.equal(needsWorkspaceSelection('a', 'a', 'b'), true);
});

test('the loaded workspace needs no request when nothing else is loading', () => {
  assert.equal(needsWorkspaceSelection('a', 'a', 'a'), false);
  assert.equal(needsWorkspaceSelection('a', 'a', null), false);
});

test('a workspace that is not loaded can always be requested again', () => {
  assert.equal(needsWorkspaceSelection('b', 'a', 'a'), true);
  assert.equal(needsWorkspaceSelection('b', 'a', 'b'), true);
  assert.equal(needsWorkspaceSelection('b', undefined, null), true);
});
