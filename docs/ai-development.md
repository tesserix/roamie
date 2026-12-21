# Roamie AI development rollout

The first release prepares a private Bedrock experiment in AWS account
`737498657979`, region `ap-south-1`, VPC `development-shared`, cluster
`roamie-development-ClusterCluster-cdnsmxwn`. The application keeps
`AI_ENABLED=false`. No customer data or real travel documents belong in the pilot.

## Ownership and cost

| Repository | Responsibility |
| --- | --- |
| [roamie](https://github.com/tesserix/roamie) | SST, ECS, gateway configuration, Rust bridge, travel MCP |
| [ai-agents](https://github.com/tesserix/ai-agents) | Existing Python manager and seven specialists, evaluations, pinned contracts |
| [aws-foundation](https://github.com/tesserix/aws-foundation/tree/main/shared/development/runtime-control) | Public shutdown workflow, controller, runtime IAM targets and OIDC trust |
| [agentic-registry](https://github.com/tesserix/agentic-registry) | Review and export approved routes before customer activation |

Keep one source for each image. SST creates immutable scan-on-push ECR repositories
`roamie-development-manager`, `roamie-development-agents` and
`roamie-development-travel-mcp`. They start empty. The gateway uses the public
Agentgateway 1.8.1 multi-architecture digest directly. No additional load balancer,
database, NAT or Kubernetes cluster is required for this experiment.

The pilot starts at zero tasks. One ARM64 task at 0.25 vCPU and 512 MiB costs
about $0.00726/hour or $5.30 per 730 hours at the reviewed Mumbai rates.
The four-service estimate of $26.50/month assumes one task per service and a
double-sized specialist worker. Measure memory and CPU before accepting those sizes.
The 11 pm stop saves compute only during hours the services remain off. ECR storage,
logs, shared infrastructure, transfer and provider charges are separate.

## Deployment sequence

1. Cut over the scheduler during daylight. Follow the [public foundation
   runbook](https://github.com/tesserix/aws-foundation/tree/main/shared/development/runtime-control).
   Confirm the new manual status run succeeds before retiring the product workflow.
   The Terraform plan should change only Roamie's OIDC trust and add the exact
   AgentGateway ARN. Other products retain their own controls.
2. Use **AWS development** on main with phase **application**, the verified API
   image digest, development hosted zone and database action **none**. Preview
   with apply disabled. Check for unrelated changes, especially the existing
   Media sizing and Lambda concurrency. An application deployment can wake
   existing workloads. Perform it during an intentional development session.
   Do not apply a partial foundation or database phase over the application.
3. After the reviewed application deployment, confirm **AgentGateway** is ACTIVE
   with zero desired tasks, no autoscaling target and private Cloud Map DNS
   `agentgateway.roamie-development.internal`. Confirm the three ECR repositories.
   Keep the gateway probe security group off ordinary application workloads.
4. Only then set `ROAMIE_DEV_AGENT_GATEWAY=true` in aws-foundation. Run **Roamie development
   start / stop** with **status**. A previous two-service checkpoint is accepted
   once during enrollment. Keep the variable enabled after enrollment. Removing it
   with a three-service checkpoint fails validation. Restore the variable and retry
   if that happens. An incomplete or foreign checkpoint must never be discarded.
5. **Start** restores a parked checkpoint. If the checkpoint already says running,
   start is a no-op. The next normal stop/start cycle enrolls the gateway.
   **Stop** saves recovery state, throttles the API and parks enrolled ECS services.
   Verify **status** after each transition. A failed operation retains its checkpoint.
   Resolve the cause and retry the same action. Never edit SSM to force a start.
6. From a dedicated synthetic client with the probe group in the private VPC,
   check port 4000 at `/v1/models`, reject an unknown model, then test a tiny
   non-streaming `/v1/chat/completions` request for `roamie-fast`. Verify actual
   Bedrock usage, account entitlement and task-role restrictions. The APAC Nova
   Micro profile can process data outside India. Only synthetic text is allowed.
   The pilot uses private HTTP with security-group isolation and no end-user auth.
   Do not attach the probe group to the API, mobile clients or a public load balancer.

## Overnight operation

The [public foundation workflow](https://github.com/tesserix/aws-foundation/actions/workflows/roamie-dev-sleep.yml) schedules a stop at 23:00 Australia/Melbourne daily and retries at 23:30.
This is 12:00 UTC in AEDT and 13:00 UTC in AEST. Runs can queue or be dropped.
The controller rejects scheduled stops outside 23:00 through 06:59 local time,
including after discovery. A manual start before the retry may be stopped again.
There is no automatic morning start. Check that `ROAMIE_DEV_AUTO_SHUTDOWN` is not
`false` and scheduled Actions are enabled on the default branch.
The public scheduler does not fetch Roamie code. Repository concurrency groups
do not serialize deployments across repositories. Avoid deployments around shutdown,
and verify status after any overnight deployment.
Shared RDS, NAT, DNS, load balancers and other products are outside the stop scope.

## Remaining gates before the first travel journey

1. Validate ECS task role to Google Workload Identity Federation and automatic
   refresh across expiry. Permit only the approved Google identity and model.
   Test structured JSON, media and speech separately. Do not add service account
   keys. Never retry an authorization failure against another provider.
2. Generate authenticated TLS routes for models, manager-only A2A and pinned
   MCP tools. Use separate workload identities, verified subject attribution,
   encrypted MCP sessions, per-operation budgets and redacted usage telemetry.
   Add negative tests for cross-user access and forged headers.
3. Build `roamie-manager-runtime` and `roamie-runtime` from ai-agents and
   `services/travel-mcp/Dockerfile` from Roamie. Verify ARM64 dependencies,
   scan, pin digests and provision distinct private task roles. Add each service
   to IAM and checkpoint tests before enrollment. The pilot grants none of
   these services model access yet.
4. Add exact private AWS origins to the Rust allowlists. Separate internal MCP
   callback capacity from the two-slot API. Propagate a single deadline shorter
   than Rust's 85-second limit through the manager and workers. Exercise two
   simultaneous requests, cancellations, throttling and provider outages.
5. Prove a signed food recommendation using real nearby evidence, dietary rules,
   dual review, revision checks and metered cost. Verify no invented places,
   cross-account data or direct provider fallback. Measure p95 latency, cost per
   successful request, CPU and peak memory. Keep the customer flag off until
   these checks pass and repeat a full shutdown and recovery.

## Local checks

Run from the Roamie root.

```sh
(cd infra/aws && npm ci && npm test)
# After installing the SST platform dependencies
(cd infra/aws && npx tsc --noEmit)
docker run --rm cr.agentgateway.dev/agentgateway@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695 --validate-only -c "$(cat infra/aws/gateway.json)"
```

In aws-foundation, run `terraform init -backend=false`, `terraform validate`
and `terraform test` from an isolated checkout of the runtime-control directory.
