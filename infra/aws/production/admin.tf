# Read-only product admin API for the Tesserix console, reachable only over IAM.
locals {
  console_caller = "arn:aws:iam::916521377677:role/tesserix-platform-api"
}
resource "aws_lambda_function" "admin" {
  lifecycle {
    precondition {
      condition     = var.image != null
      error_message = "The runtime requires the verified production digest."
    }
  }
  function_name                  = "roamie-production-admin"
  package_type                   = "Image"
  image_uri                      = var.image
  role                           = aws_iam_role.role["admin"].arn
  timeout                        = 29
  memory_size                    = 512
  reserved_concurrent_executions = 1
  depends_on                     = [aws_iam_role_policy.permissions]
  image_config {
    command = ["admin"]
  }
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.logs["admin"].name
  }
  vpc_config {
    subnet_ids         = local.subnets
    security_group_ids = local.groups
  }
  environment {
    variables = merge(local.base, {
      AI_ENABLED     = "false"
      PGUSER         = "roamie_console"
      SSM_PARAMETERS = jsonencode({ PGPASSWORD = "${local.db_path}/console-password" })
    })
  }
}
resource "aws_lambda_function_url" "admin" {
  function_name      = aws_lambda_function.admin.function_name
  authorization_type = "AWS_IAM"
}
resource "aws_lambda_permission" "admin_url" {
  function_name          = aws_lambda_function.admin.function_name
  statement_id           = "platform-api-url"
  action                 = "lambda:InvokeFunctionUrl"
  principal              = local.console_caller
  function_url_auth_type = "AWS_IAM"
}
resource "aws_lambda_permission" "admin_invoke" {
  function_name            = aws_lambda_function.admin.function_name
  statement_id             = "platform-api-url-invoke"
  action                   = "lambda:InvokeFunction"
  principal                = local.console_caller
  invoked_via_function_url = true
}
output "admin_function" {
  value = { arn = aws_lambda_function.admin.arn, url = aws_lambda_function_url.admin.function_url }
}
