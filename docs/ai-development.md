# Roamie as a platform gateway client

The single shared gateway belongs to [aws-foundation](https://github.com/tesserix/aws-foundation)
in platform account `916521377677`, Mumbai `ap-south-1`. Neither development
nor production product stacks should deploy a gateway, own provider credentials
or change its capacity. Multiple replicas behind the same endpoint provide availability.

The intended origin is `https://agentgateway.tesserix.app/`. Model traffic must
stay in Mumbai, using Bedrock in `ap-south-1` and Vertex in `asia-south1`.
Use distinct allowlisted machine identities for each environment. The mobile app
must never receive these credentials. Do not send customer data until the platform
team confirms authenticated acceptance, budgets and telemetry for that client.

## Development

Keep `AI_ENABLED=false` while the bridge is incomplete. The existing Rust private
origin checks must be extended deliberately for verified HTTPS and the platform
identity contract. A working chat endpoint alone does not validate image, speech,
structured responses, decision review, A2A or MCP support.

Before enabling the first journey, validate profile signatures, per-user isolation,
provider timeouts, concurrent MCP callbacks, evidence checks and bounded spend.
No product should call providers directly on gateway failure.

## Shutdown

The 23:00 Melbourne shutdown and 23:30 retry are intended for the public foundation
workflow. Keep the existing local schedule until foundation trust and status checks
pass. Stop only Roamie's development API, Media and ReminderWorker. The platform
gateway, shared network and databases remain available to other clients.
