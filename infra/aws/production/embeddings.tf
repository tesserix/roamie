variable "embedding_image" {
  description = "Immutable digest from the publish-embeddings production workflow."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^838547582458[.]dkr[.]ecr[.]ap-south-1[.]amazonaws[.]com/roamie-production-api@sha256:[0-9a-f]{64}$", var.embedding_image))
    error_message = "Use a verified Mumbai encoder digest, never a mutable tag."
  }
}

locals {
  embedding_function = "roamie-production-embeddings"
  embedding_arn      = "arn:aws:lambda:ap-south-1:838547582458:function:${local.embedding_function}"
}
resource "aws_cloudwatch_log_group" "embeddings" {
  name              = "/roamie/production/embeddings"
  retention_in_days = 7
}
resource "aws_iam_role" "embeddings" {
  name = local.embedding_function
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" }
  }] })
}
resource "aws_iam_role_policy" "embeddings" {
  name = "write-own-logs"
  role = aws_iam_role.embeddings.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect   = "Allow"
    Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    Resource = "${aws_cloudwatch_log_group.embeddings.arn}:*"
  }] })
}
resource "aws_lambda_function" "embeddings" {
  lifecycle {
    precondition {
      condition     = var.embedding_image != var.image && !contains(values(local.database_job_images), var.embedding_image)
      error_message = "The encoder needs its own image, separate from the API and database jobs."
    }
  }
  function_name                  = local.embedding_function
  package_type                   = "Image"
  image_uri                      = var.embedding_image
  role                           = aws_iam_role.embeddings.arn
  architectures                  = ["x86_64"]
  memory_size                    = 3008
  timeout                        = 90
  reserved_concurrent_executions = 2
  depends_on                     = [aws_iam_role_policy.embeddings]
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.embeddings.name
  }
}

# Best-effort only. Customer requests retain the independent 450 ms deadline.
resource "aws_cloudwatch_event_rule" "warm" {
  name                = "roamie-production-embedding-warmup"
  schedule_expression = "rate(5 minutes)"
}
resource "aws_lambda_permission" "warm" {
  statement_id   = "AllowRoamieEmbeddingWarmup"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.embeddings.function_name
  principal      = "events.amazonaws.com"
  source_arn     = aws_cloudwatch_event_rule.warm.arn
  source_account = "838547582458"
}
resource "aws_cloudwatch_event_target" "warm" {
  rule       = aws_cloudwatch_event_rule.warm.name
  target_id  = "fixed-public-station-query"
  arn        = aws_lambda_function.embeddings.arn
  input      = jsonencode({ kind = "query", text = "train station" })
  depends_on = [aws_lambda_permission.warm]
  retry_policy {
    maximum_event_age_in_seconds = 120
    maximum_retry_attempts       = 0
  }
}
