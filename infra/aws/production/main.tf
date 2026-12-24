terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.28" }
  }
  # Partial configuration: `terraform init -backend-config=<environment>.s3.tfbackend`.
  backend "s3" {}
}

provider "aws" {
  region              = "ap-south-1"
  allowed_account_ids = ["838547582458"]
  default_tags { tags = { product = "roamie", environment = "production", managed-by = "terraform" } }
}
variable "image" {
  default = null
  type    = string
  validation {
    condition     = var.image == null || can(regex("^838547582458[.]dkr[.]ecr[.]ap-south-1[.]amazonaws[.]com/roamie-production-api@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Pin the production Mumbai ECR digest."
  }
}
resource "aws_ecr_repository" "api" {
  name                 = "roamie-production-api"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
  lifecycle { prevent_destroy = true }
}

locals {
  paths = {
    vpc     = "/platform/network/vpc-id"
    db      = "/platform/postgres/endpoint"
    admin   = "/platform/postgres/admin-secret-arn"
    sg      = "/platform/postgres/clients/roamie/security-group-id"
    subnets = "/platform/network/clients/roamie/private-subnet-ids"
    apple   = "/roamie/production/auth/cognito/apple-enabled"
    pool    = "/roamie/production/auth/cognito/user-pool-id"
    origin  = "/roamie/production/auth/cognito/hosted-origin"
    ios     = "/roamie/production/auth/cognito/clients/ios"
    android = "/roamie/production/auth/cognito/clients/android"
  }
  settings = { for k, p in data.aws_ssm_parameter.config : k => p.value }
  groups   = [local.settings.sg, aws_security_group.https.id]
  subnets  = split(",", local.settings.subnets)
  base = {
    ROAMIE_STAGE = "production", AUTH_ENABLED = "true", AI_ENABLED = "true", RUN_WORKERS = "false"
    PGHOST       = local.settings.db, PGPORT = "5432", PGDATABASE = "roamie_production", PGSSLROOTCERT = "/app/rds-ca.pem", PGPOOL_MAX_CONNECTIONS = "2"
  }
  db_path = "/roamie/production/db"
  param   = "arn:aws:ssm:ap-south-1:838547582458:parameter${local.db_path}"
  # One-off jobs are released separately. Changing this digest registers new
  # task revisions and requires explicit migration review.
  database_job_images = {
    migrate = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:532efaa577583c8da7893ad2f4d4f3f9496b0949fb421b27337f49877854c0f4"
    init-db = "838547582458.dkr.ecr.ap-south-1.amazonaws.com/roamie-production-api@sha256:0c8f5c11fd38a887cb941c9fe4c714304b6cdc8ae3282be1a5bd133e2e4fbc3b"
  }
  jobs = {
    init-db = { SHARED_DB_ADMIN_SECRET_ARN = local.settings.admin }
    migrate = { SSM_PARAMETERS = jsonencode({ PGPASSWORD = "${local.db_path}/migration-password" }) }
  }
}
data "aws_ssm_parameter" "config" {
  for_each        = local.paths
  name            = each.value
  with_decryption = false
}
resource "aws_security_group" "https" {
  name        = "roamie-production-https"
  vpc_id      = local.settings.vpc
  description = "Outbound TLS for Cognito, Platform and AWS APIs"
  egress {
    protocol    = "tcp"
    from_port   = 443
    to_port     = 443
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_cloudwatch_log_group" "logs" {
  for_each          = toset(["admin", "api", "migrate", "init-db", "http"])
  name              = "/roamie/production/${each.key}"
  retention_in_days = 7
}
resource "aws_lambda_function" "api" {
  lifecycle {
    precondition {
      condition     = var.image != null
      error_message = "The runtime requires the verified production digest."
    }
  }
  function_name                  = "roamie-production-api"
  package_type                   = "Image"
  image_uri                      = var.image
  role                           = aws_iam_role.role["api"].arn
  timeout                        = 29
  memory_size                    = 512
  reserved_concurrent_executions = 2
  depends_on                     = [aws_iam_role_policy.permissions]
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.logs["api"].name
  }
  vpc_config {
    subnet_ids         = local.subnets
    security_group_ids = local.groups
  }
  environment {
    variables = merge(local.base, {
      PGUSER                 = "roamie_app", SSM_PARAMETERS = jsonencode({ PGPASSWORD = "${local.db_path}/runtime-password", PLACES_API_KEY = "/roamie/production/places/api-key", APPLE_TEAM_ID = "/roamie/production/auth/apple/team-id", APPLE_KEY_ID = "/roamie/production/auth/apple/key-id", APPLE_PRIVATE_KEY = "/roamie/production/auth/apple/private-key" })
      AI_GATEWAY_ORIGIN      = "https://agentgateway.tesserix.app"
      PHRASEBOOK_RECALL_MS   = "100"
      ROAMIE_GLOSSARY        = "enabled"
      ROAMIE_PHOTO_OCR       = var.ocr_image == null ? "disabled" : "enabled"
      POSTCARD_BUCKET        = aws_s3_bucket.cards.bucket
      AUTH_PROVIDER          = "cognito", COGNITO_USER_POOL_ID = local.settings.pool, COGNITO_HOSTED_ORIGIN = local.settings.origin
      COGNITO_IOS_CLIENT_ID  = local.settings.ios, COGNITO_ANDROID_CLIENT_ID = local.settings.android
      COGNITO_GOOGLE_ENABLED = "true", COGNITO_APPLE_ENABLED = local.settings.apple
      COGNITO_GOOGLE_PREVIEW = tostring(local.settings.apple == "false")
    })
  }
}
resource "aws_ecs_cluster" "jobs" { name = "roamie-production-jobs" }
resource "aws_ecs_task_definition" "job" {
  lifecycle {
    precondition {
      condition     = var.image != null
      error_message = "The runtime requires the verified production digest."
    }
  }
  for_each                 = local.jobs
  family                   = "roamie-production-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = aws_iam_role.role["execution"].arn
  task_role_arn            = aws_iam_role.role[each.key].arn
  container_definitions = jsonencode([{
    name        = each.key, image = local.database_job_images[each.key], command = [each.key], essential = true,
    environment = [for k, v in merge(local.base, { PGUSER = "roamie_migration", AWS_REGION = "ap-south-1" }, each.value) : { name = k, value = v }],
    logConfiguration = { logDriver = "awslogs", options = {
      awslogs-group = aws_cloudwatch_log_group.logs[each.key].name, awslogs-region = "ap-south-1", awslogs-stream-prefix = "task"
    } }
  }])
}
output "job_network" {
  sensitive = true
  value     = { awsvpcConfiguration = { subnets = local.subnets, securityGroups = local.groups, assignPublicIp = "DISABLED" } }
}
