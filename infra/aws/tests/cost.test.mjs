import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

test('development media keeps a half-vCPU task with one GiB and two weeks of logs', () => {
  const source = ts.createSourceFile('sst.config.ts', readFileSync(new URL('../sst.config.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  let media;
  function visit(node) {
    if (ts.isNewExpression(node) && node.expression.getText(source) === 'sst.aws.Service'
      && node.arguments?.[0]?.text === 'Media') media = node.arguments[1];
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(media && ts.isObjectLiteralExpression(media));
  const properties = Object.fromEntries(media.properties.map(property => [property.name?.getText(source), property.initializer]));
  assert.equal(properties.cpu.text, '0.5 vCPU');
  assert.equal(properties.memory.text, '1 GB');
  const retention = properties.logging.properties.find(property => property.name.getText(source) === 'retention');
  assert.equal(retention.initializer.text, '2 weeks');
  const scaling = Object.fromEntries(properties.scaling.properties.map(property => [property.name.getText(source), property.initializer.text]));
  assert.deepEqual(scaling, { min: '1', max: '1' });
});
