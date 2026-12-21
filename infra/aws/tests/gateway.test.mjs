import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
test('gateway pilot is restricted to the Mumbai Nova Micro inference profile', () => {
  const config = JSON.parse(read('../gateway.json'));
  assert.deepEqual(config.llm.models, [{
    name: 'roamie-fast', provider: 'bedrock',
    params: { awsRegion: 'ap-south-1', model: 'apac.amazon.nova-micro-v1:0' },
    auth: { aws: {} },
  }]);
});

import ts from 'typescript';
import { runInNewContext } from 'node:vm';

// Capture the actual resource arguments without provider credentials or a live SST backend.
test('application creates a parked, private ARM gateway with no app or database access', () => {
  const resources = {};
  class Resource {
    constructor(name, args, options) {
      Object.assign(this, { name, args, options, id: name, arn: 'arn:' + name });
      resources[name] = this;
    }
  }
  const aws = {
    iam: { Role: Resource, RolePolicy: Resource }, cloudwatch: { LogGroup: Resource },
    ec2: { SecurityGroup: Resource }, servicediscovery: { Service: Resource },
    ecs: { TaskDefinition: Resource, Service: Resource }, ecr: { Repository: Resource },
  };
  const exports = {};
  const { outputText } = ts.transpileModule(read('../gateway.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, { aws, exports, $util: { jsonStringify: JSON.stringify, interpolate: String.raw },
    require: name => {
      assert.equal(name, 'node:fs');
      return { readFileSync: path => read('../' + path) };
    } });
  exports.gatewayPilot('cluster', 'namespace', 'vpc', ['a', 'b']);
  const service = resources.GatewayService;
  assert.equal(service.args.name, 'AgentGateway');
  assert.equal(service.args.desiredCount, 0);
  assert.equal(service.options.ignoreChanges.join(), 'desiredCount');
  assert.equal(service.args.networkConfiguration.assignPublicIp, false);
  assert.equal(service.args.networkConfiguration.securityGroups.join(), 'GatewayPrivate');
  const [rule] = resources.GatewayPrivate.args.ingress;
  assert.equal(resources.GatewayPrivate.args.ingress.length, 1);
  assert.equal(rule.securityGroups.join(), 'GatewayProbe');
  assert.equal(rule.fromPort, 4000);
  assert.equal(rule.toPort, 4000);
  assert.equal(rule.cidrBlocks, undefined);
  const task = resources.GatewayDefinition.args;
  assert.equal(task.runtimePlatform.cpuArchitecture, 'ARM64');
  assert.notEqual(task.taskRoleArn, task.executionRoleArn);
  const [container] = JSON.parse(task.containerDefinitions);
  assert.match(container.image, /^cr\.agentgateway\.dev\/agentgateway@sha256:[a-f0-9]{64}$/);
  assert.equal(container.readonlyRootFilesystem, true);
  assert.deepEqual(container.command, ['-c', read('../gateway.json')]);
  const [profile, models] = JSON.parse(resources.GatewayBedrock.args.policy).Statement;
  assert.equal(profile.Action, 'bedrock:InvokeModel');
  assert.equal(models.Condition.StringEquals['bedrock:InferenceProfileArn'], profile.Resource);
  assert.ok(models.Resource.every(arn => !arn.includes('*') && arn.endsWith('/amazon.nova-micro-v1:0')));
});
