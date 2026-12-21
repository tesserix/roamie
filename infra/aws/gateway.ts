// Development pilot. Only synthetic clients with the dedicated probe SG can connect.
import { readFileSync } from "node:fs";

export function gatewayPilot(cluster: $util.Output<string>, namespace: $util.Output<string>,
  vpcId: string, subnets: string[]) {
  const config = readFileSync("gateway.json", "utf8");
  const image = "cr.agentgateway.dev/agentgateway@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695";
  const pilot = "roamie-development-gateway";
  const trust = JSON.stringify({ Version: "2012-10-17", Statement: [{
    Action: "sts:AssumeRole", Effect: "Allow", Principal: { Service: "ecs-tasks.amazonaws.com" },
    Condition: { StringEquals: { "aws:SourceAccount": "737498657979" },
      ArnLike: { "aws:SourceArn": "arn:aws:ecs:ap-south-1:737498657979:*" } },
  }] });
  const task = new aws.iam.Role("GatewayTask", { assumeRolePolicy: trust });
  const execution = new aws.iam.Role("GatewayExecution", { assumeRolePolicy: trust });
  const logs = new aws.cloudwatch.LogGroup("GatewayLogs", { name: "/ecs/" + pilot, retentionInDays: 1 });
  const logging = new aws.iam.RolePolicy("GatewayLogging", {
    role: execution.name,
    policy: $util.jsonStringify({ Version: "2012-10-17", Statement: [{
      Effect: "Allow", Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
      Resource: $util.interpolate`${logs.arn}:*`,
    }] }),
  });
  const profile = "arn:aws:bedrock:ap-south-1:737498657979:inference-profile/apac.amazon.nova-micro-v1:0";
  const regions = ["ap-south-1", "ap-southeast-1", "ap-southeast-2", "ap-northeast-1", "ap-northeast-2", "ap-northeast-3"];
  const invoke = new aws.iam.RolePolicy("GatewayBedrock", {
    role: task.name,
    policy: JSON.stringify({ Version: "2012-10-17", Statement: [
      { Effect: "Allow", Action: "bedrock:InvokeModel", Resource: profile },
      { Effect: "Allow", Action: "bedrock:InvokeModel",
        Resource: regions.map(region => `arn:aws:bedrock:${region}::foundation-model/amazon.nova-micro-v1:0`),
        Condition: { StringEquals: { "bedrock:InferenceProfileArn": profile } } },
    ] }),
  });
  const probe = new aws.ec2.SecurityGroup("GatewayProbe", { vpcId,
    egress: [{ protocol: "tcp", fromPort: 4000, toPort: 4000, cidrBlocks: ["10.40.0.0/16"] }],
  });
  const network = new aws.ec2.SecurityGroup("GatewayPrivate", { vpcId,
    ingress: [{ protocol: "tcp", fromPort: 4000, toPort: 4000, securityGroups: [probe.id] }],
    egress: [{ protocol: "tcp", fromPort: 443, toPort: 443, cidrBlocks: ["0.0.0.0/0"] }],
  });
  const dns = new aws.servicediscovery.Service("GatewayDns", {
    name: "agentgateway", dnsConfig: { namespaceId: namespace, routingPolicy: "MULTIVALUE",
      dnsRecords: [{ type: "A", ttl: 10 }] },
  });
  const definition = new aws.ecs.TaskDefinition("GatewayDefinition", {
    family: pilot, networkMode: "awsvpc", requiresCompatibilities: ["FARGATE"],
    cpu: "256", memory: "512", runtimePlatform: { cpuArchitecture: "ARM64", operatingSystemFamily: "LINUX" },
    taskRoleArn: task.arn, executionRoleArn: execution.arn,
    containerDefinitions: $util.jsonStringify([{
      name: "gateway", image, command: ["-c", config], user: "10001:10001",
      essential: true, readonlyRootFilesystem: true, portMappings: [{ containerPort: 4000 }],
      logConfiguration: { logDriver: "awslogs", options: {
        "awslogs-group": logs.name, "awslogs-region": "ap-south-1", "awslogs-stream-prefix": "gateway",
      } },
    }]),
  });
  const service = new aws.ecs.Service("GatewayService", {
    name: "AgentGateway", cluster, taskDefinition: definition.arn, launchType: "FARGATE",
    desiredCount: 0, networkConfiguration: { assignPublicIp: false, subnets, securityGroups: [network.id] },
    serviceRegistries: { registryArn: dns.arn },
    deploymentCircuitBreaker: { enable: true, rollback: false },
  }, { dependsOn: [logging, invoke], ignoreChanges: ["desiredCount"] });
  const repositories = ["manager", "agents", "travel-mcp"].map(name =>
    new aws.ecr.Repository("RoamieImage-" + name, {
      name: "roamie-development-" + name, imageTagMutability: "IMMUTABLE",
      imageScanningConfiguration: { scanOnPush: true }, forceDelete: false,
    }).repositoryUrl);
  return { service: service.name, probeGroup: probe.id, repositories };
}
