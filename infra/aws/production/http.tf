variable "validated_certificate_arn" {
  type        = string
  default     = null
  description = "Set only after authenticated acceptance on the generated API endpoint."
  validation {
    condition     = var.validated_certificate_arn == null || can(regex("^arn:aws:acm:ap-south-1:838547582458:certificate/[a-f0-9-]+$", var.validated_certificate_arn))
    error_message = "Use a validated production Mumbai ACM certificate."
  }
}
resource "aws_apigatewayv2_api" "api" {
  name                         = "roamie-production"
  protocol_type                = "HTTP"
  disable_execute_api_endpoint = var.validated_certificate_arn != null
}
resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 30000
}
resource "aws_lambda_permission" "http" {
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*/*"
}
resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.api.id
  name             = "production-mobile"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    audience = [local.settings.ios, local.settings.android]
    issuer   = "https://cognito-idp.ap-south-1.amazonaws.com/${local.settings.pool}"
  }
}
resource "aws_apigatewayv2_route" "api" {
  api_id               = aws_apigatewayv2_api.api.id
  route_key            = "ANY /v1/{proxy+}"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.cognito.id
  authorization_scopes = ["openid"]
  target               = "integrations/${aws_apigatewayv2_integration.api.id}"
}
# API Gateway needs explicit HEAD routes for link checkers, even though Axum handles HEAD on GET routes.
resource "aws_apigatewayv2_route" "store_page" {
  for_each = toset([
    "GET /privacy", "HEAD /privacy", "GET /account-deletion", "HEAD /account-deletion"
  ])
  api_id             = aws_apigatewayv2_api.api.id
  route_key          = each.key
  authorization_type = "NONE"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
}
# Adopt the two routes added during the Play policy repair on 2026-12-26.
variable "existing_store_routes" {
  description = "API and route IDs to adopt. Use an empty map for a fresh gateway."
  type        = map(string)
  default = {
    "HEAD /account-deletion" = "ceatae2q3m/18fqa8k"
    "HEAD /privacy"          = "ceatae2q3m/rozr2sm"
  }
}
import {
  for_each = var.existing_store_routes
  to       = aws_apigatewayv2_route.store_page[each.key]
  id       = each.value
}
resource "aws_apigatewayv2_stage" "api" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true
  default_route_settings {
    throttling_burst_limit = 8
    throttling_rate_limit  = 4
  }
  dynamic "route_settings" {
    for_each = aws_apigatewayv2_route.store_page
    content {
      route_key              = route_settings.value.route_key
      throttling_burst_limit = 2
      throttling_rate_limit  = 1
    }
  }
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.logs["http"].arn
    format          = jsonencode({ id = "$context.requestId", status = "$context.status", route = "$context.routeKey", latency = "$context.responseLatency" })
  }
}
resource "aws_apigatewayv2_domain_name" "api" {
  count       = var.validated_certificate_arn == null ? 0 : 1
  domain_name = "roamie-api.tesserix.app"
  domain_name_configuration {
    certificate_arn = var.validated_certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}
resource "aws_apigatewayv2_api_mapping" "api" {
  count       = length(aws_apigatewayv2_domain_name.api)
  api_id      = aws_apigatewayv2_api.api.id
  domain_name = aws_apigatewayv2_domain_name.api[0].id
  stage       = aws_apigatewayv2_stage.api.id
}
output "acceptance_endpoint" { value = aws_apigatewayv2_api.api.api_endpoint }
output "domain_target" { value = one(aws_apigatewayv2_domain_name.api[*].domain_name_configuration[0].target_domain_name) }

resource "aws_acm_certificate" "api" {
  domain_name       = "roamie-api.tesserix.app"
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}
