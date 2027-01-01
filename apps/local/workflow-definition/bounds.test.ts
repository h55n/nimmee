import assert from 'node:assert/strict';
import test from 'node:test';
import { graph, scope } from './graph.ts';

test('reject workflow scope proxies before inspecting any fields', () => {
  let inspected = false;
  const value = new Proxy({
    workspaceId: 'workspace',
    ownerId: 'owner',
    authorizationRevision: '1',
    policyRevision: '1',
  }, {
    getPrototypeOf(target) {
      inspected = true;
      return Reflect.getPrototypeOf(target);
    },
  });

  assert.throws(() => scope(value), /invalid_workflow_record/);
  assert.equal(inspected, false);
});

test('reject graph array proxies before they can change the validated length', () => {
  const outputs = Array.from({ length: 48 }, (_, index) => ({
    id: 'output_' + index,
    kind: 'output',
    refId: 'ref_' + index,
  }));
  const allNodes = [{ id: 'entry', kind: 'entry' }, ...outputs];
  let lengthReads = 0;
  const nodes = new Proxy(allNodes, {
    get(target, property, receiver) {
      if (property === 'length') return ++lengthReads <= 3 ? 48 : 49;
      return Reflect.get(target, property, receiver);
    },
    ownKeys(target) {
      return Reflect.ownKeys(target).filter(key => key !== '48');
    },
  });

  assert.throws(() => graph({
    nodes,
    edges: [{ from: 'entry', to: 'output_0', label: 'next' }],
  }), /invalid_workflow_size/);
  assert.equal(lengthReads, 0);
});
