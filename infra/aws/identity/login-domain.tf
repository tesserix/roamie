locals {
  login_domain = "login-roamie.tesserix.app"
}

variable "login_certificate_arn" {
  type    = string
  default = null
  validation {
    condition = var.login_certificate_arn == null || (
      var.environment == "production" &&
      can(regex("^arn:aws:acm:us-east-1:838547582458:certificate/[a-f0-9-]{36}$", var.login_certificate_arn))
    )
    error_message = "Cognito requires a production ACM certificate in us-east-1."
  }
}

variable "publish_login_domain" {
  type     = bool
  default  = false
  nullable = false
  validation {
    condition     = !var.publish_login_domain || var.login_certificate_arn != null
    error_message = "Provision the custom domain before publishing its endpoints."
  }
}

resource "aws_cognito_user_pool_domain" "custom" {
  count                 = var.login_certificate_arn == null ? 0 : 1
  domain                = local.login_domain
  user_pool_id          = aws_cognito_user_pool.users.id
  certificate_arn       = var.login_certificate_arn
  managed_login_version = 1
  depends_on            = [aws_cognito_user_pool_domain.login]
  lifecycle { prevent_destroy = true }
}

output "login_dns_target" {
  value = one(aws_cognito_user_pool_domain.custom[*].cloudfront_distribution)
}
