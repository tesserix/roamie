locals {
  permissions = {
    api = [
      { Action = ["lambda:InvokeFunction"], Resource = concat([local.embedding_arn], var.ocr_image == null ? [] : ["arn:aws:lambda:ap-south-1:838547582458:function:roamie-production-photo-ocr"]) },
      { Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = ["arn:aws:s3:::${aws_s3_bucket.cards.bucket}/postcards/*"] },
      { Action = ["s3:ListBucket"], Resource = [aws_s3_bucket.cards.arn], Condition = { StringLike = { "s3:prefix" = "postcards/*" } } },
      { Action = ["cognito-idp:ListUsers", "cognito-idp:AdminDeleteUser"], Resource = ["arn:aws:cognito-idp:ap-south-1:838547582458:userpool/${local.settings.pool}"] },
      { Action = ["sts:AssumeRole"], Resource = ["arn:aws:iam::916521377677:role/roamie-production-gateway-reader"] },
      { Action = ["ssm:GetParameter"], Resource = ["${local.param}/runtime-password", "arn:aws:ssm:ap-south-1:838547582458:parameter/roamie/production/places/api-key", "arn:aws:ssm:ap-south-1:838547582458:parameter/roamie/production/auth/apple/*"] },
      { Action = ["ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets", "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"], Resource = ["*"] },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = ["${aws_cloudwatch_log_group.logs["api"].arn}:*"] }
    ]
    admin = [
      { Action = ["ssm:GetParameter"], Resource = ["${local.param}/console-password"] },
      { Action = ["ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets", "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"], Resource = ["*"] },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = ["${aws_cloudwatch_log_group.logs["admin"].arn}:*"] }
    ]
    execution = [
      { Action = ["ecr:GetAuthorizationToken"], Resource = ["*"] },
      { Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"], Resource = [aws_ecr_repository.api.arn] },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = [for job in keys(local.jobs) : "${aws_cloudwatch_log_group.logs[job].arn}:*"] }
    ]
    init-db = [
      { Action = ["ssm:GetParameter", "ssm:PutParameter"], Resource = ["${local.param}/migration-password", "${local.param}/runtime-password", "${local.param}/console-password"] },
      { Action = ["secretsmanager:GetSecretValue"], Resource = [local.settings.admin] }
    ]
    migrate = [{ Action = ["ssm:GetParameter"], Resource = ["${local.param}/migration-password"] }]
  }
}
resource "aws_iam_role" "role" {
  for_each = toset(["admin", "api", "execution", "init-db", "migrate"])
  name     = "roamie-production-${each.key}"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = contains(["admin", "api"], each.key) ? "lambda.amazonaws.com" : "ecs-tasks.amazonaws.com" }
  }] })
}
resource "aws_iam_role_policy" "permissions" {
  for_each = aws_iam_role.role
  role     = each.value.id
  policy   = jsonencode({ Version = "2012-10-17", Statement = [for s in local.permissions[each.key] : merge(s, { Effect = "Allow" })] })
}
