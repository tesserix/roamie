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

locals {
  name       = "roamie-production-signups"
  root       = "arn:aws:ssm:ap-south-1:838547582458:parameter/roamie/production"
  checkpoint = "${local.root}/slack/last-signup-id"
}
data "aws_ssm_parameter" "network" {
  for_each = {
    vpc      = "/platform/network/vpc-id"
    subnets  = "/platform/network/clients/roamie/private-subnet-ids"
    postgres = "/platform/postgres/clients/roamie/security-group-id"
  }
  name            = each.value
  with_decryption = false
}
data "aws_security_group" "tls" {
  name   = "roamie-production-https"
  vpc_id = data.aws_ssm_parameter.network["vpc"].value
}
resource "aws_cloudwatch_log_group" "notices" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 7
}
resource "aws_iam_role" "worker" {
  name = local.name
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}
resource "aws_iam_role_policy" "worker" {
  role = aws_iam_role.worker.id
  name = "notices"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.notices.arn}:*" },
      { Effect = "Allow", Action = "ssm:GetParameter", Resource = ["${local.root}/db/runtime-password", "${local.root}/slack/signup-webhook", local.checkpoint] },
      { Effect = "Allow", Action = "ssm:PutParameter", Resource = local.checkpoint },
      { Effect = "Allow", Action = ["ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets", "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"], Resource = "*" },
      { Effect = "Deny", Action = "ec2:*", Resource = "*", Condition = { ArnEquals = { "lambda:SourceFunctionArn" = "arn:aws:lambda:ap-south-1:838547582458:function:${local.name}" } } }
    ]
  })
}
resource "aws_lambda_function" "notices" {
  function_name                  = local.name
  role                           = aws_iam_role.worker.arn
  depends_on                     = [aws_iam_role_policy.worker]
  runtime                        = "python3.13"
  handler                        = "signup.handler"
  filename                       = "${path.module}/signup.zip"
  source_code_hash               = filebase64sha256("${path.module}/signup.zip")
  timeout                        = 60
  memory_size                    = 128
  reserved_concurrent_executions = 1
  vpc_config {
    subnet_ids         = split(",", data.aws_ssm_parameter.network["subnets"].value)
    security_group_ids = [data.aws_security_group.tls.id, data.aws_ssm_parameter.network["postgres"].value]
  }
}
resource "aws_cloudwatch_event_rule" "poll" {
  name                = local.name
  schedule_expression = "rate(5 minutes)"
}
resource "aws_lambda_permission" "schedule" {
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.notices.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.poll.arn
}
resource "aws_cloudwatch_event_target" "poll" {
  rule       = aws_cloudwatch_event_rule.poll.name
  arn        = aws_lambda_function.notices.arn
  depends_on = [aws_lambda_permission.schedule]
}
