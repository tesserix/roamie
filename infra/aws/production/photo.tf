variable "ocr_image" {
  description = "Set only after hosted verification of the photo-ocr image digest."
  type        = string
  default     = null
  validation {
    condition     = var.ocr_image == null || can(regex("^838547582458[.]dkr[.]ecr[.]ap-south-1[.]amazonaws[.]com/roamie-production-api@sha256:[0-9a-f]{64}$", var.ocr_image))
    error_message = "Pin the private Mumbai OCR image by digest."
  }
}

resource "aws_s3_bucket" "photo" {
  count  = var.ocr_image == null ? 0 : 1
  bucket = "roamie-production-photo-results-838547582458"
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket_public_access_block" "photo" {
  count = var.ocr_image == null ? 0 : 1
  bucket                  = aws_s3_bucket.photo[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_server_side_encryption_configuration" "photo" {
  count = var.ocr_image == null ? 0 : 1
  bucket = aws_s3_bucket.photo[0].id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}
resource "aws_s3_bucket_lifecycle_configuration" "photo" {
  count = var.ocr_image == null ? 0 : 1
  bucket = aws_s3_bucket.photo[0].id
  rule {
    id     = "expire-v1"
    status = "Enabled"
    filter { prefix = "v1/" }
    expiration { days = 1 }
  }
}
resource "aws_s3_bucket_policy" "photo" {
  count = var.ocr_image == null ? 0 : 1
  bucket = aws_s3_bucket.photo[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny", Principal = "*", Action = "s3:*"
      Resource  = [aws_s3_bucket.photo[0].arn, "${aws_s3_bucket.photo[0].arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

resource "aws_cloudwatch_log_group" "photo" {
  count             = var.ocr_image == null ? 0 : 1
  name              = "/roamie/production/photo-ocr"
  retention_in_days = 7
}
resource "aws_iam_role" "photo" {
  count = var.ocr_image == null ? 0 : 1
  name  = "roamie-production-photo-ocr"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" }
  }] })
}
resource "aws_iam_role_policy" "photo" {
  count = var.ocr_image == null ? 0 : 1
  role  = aws_iam_role.photo[0].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.photo[0].arn}:*" },
    { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject"], Resource = "${aws_s3_bucket.photo[0].arn}/v1/*" }
  ] })
}
resource "aws_lambda_function" "photo" {
  count                          = var.ocr_image == null ? 0 : 1
  function_name                  = "roamie-production-photo-ocr"
  package_type                   = "Image"
  image_uri                      = var.ocr_image
  role                           = aws_iam_role.photo[0].arn
  architectures                  = ["x86_64"]
  memory_size                    = 2048
  timeout                        = 12
  reserved_concurrent_executions = 2
  depends_on                     = [aws_iam_role_policy.photo, aws_s3_bucket_public_access_block.photo, aws_s3_bucket_lifecycle_configuration.photo]
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.photo[0].name
  }
  environment {
    variables = { OCR_RESULT_BUCKET = aws_s3_bucket.photo[0].bucket }
  }
  lifecycle {
    precondition {
      condition     = var.ocr_image != var.image && var.ocr_image != var.embedding_image
      error_message = "The OCR worker requires its own image."
    }
  }
}

# The environment-protected publisher can run synthetic checks only on this worker.
resource "aws_lambda_permission" "photo_smoke" {
  count         = var.ocr_image == null ? 0 : 1
  statement_id  = "RoamieHostedPhotoSmoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.photo[0].function_name
  principal     = "arn:aws:iam::838547582458:role/roamie-production-deploy"
}

resource "aws_cloudwatch_metric_alarm" "photo" {
  for_each = var.ocr_image == null ? {} : {
    Errors    = { statistic = "Sum", threshold = 1 }
    Throttles = { statistic = "Sum", threshold = 1 }
    Duration  = { statistic = "Maximum", threshold = 9000 }
  }
  alarm_name          = "roamie-production-photo-ocr-${each.key}"
  namespace           = "AWS/Lambda"
  metric_name         = each.key
  statistic           = each.value.statistic
  dimensions          = { FunctionName = aws_lambda_function.photo[0].function_name }
  threshold           = each.value.threshold
  comparison_operator = "GreaterThanOrEqualToThreshold"
  period              = 60
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
}
